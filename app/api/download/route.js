import { downloadPackage, isSafeIdentity } from '@/lib/nuget';
import { MAX_PACKAGES } from '@/lib/resolve';
import { createZipStream } from '@/lib/zip';
import { GUIDE_MARKDOWN, buildNugetConfig, buildManifest } from '@/lib/guide';
import { normalizeVersion } from '@/lib/version';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Vercel Hobby allows up to 60s. On Pro/Enterprise this can be raised to 300.
export const maxDuration = 60;

const DOWNLOAD_CONCURRENCY = 8;
// How far ahead of the ZIP stream we may read. Bounded by count *and* by bytes:
// a serverless function has a hard memory ceiling and some packages are
// hundreds of megabytes, so a count-only window is not a safe bound.
const PREFETCH_WINDOW = 12;
const PREFETCH_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Takes the resolved package list and streams a ZIP straight to the browser.
 * Every .nupkg is fetched here, on the server, so the client never talks to
 * nuget.org — which is the point when nuget.org is blocked.
 *
 * Accepts either a JSON body or a form POST (field `manifest`), the latter so
 * the browser can perform a native, streamed-to-disk download.
 */
export async function POST(request) {
  let manifest;
  try {
    const contentType = request.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      manifest = await request.json();
    } else {
      const form = await request.formData();
      manifest = JSON.parse(String(form.get('manifest') || '{}'));
    }
  } catch {
    return textError('The request body could not be read.', 400);
  }

  const projectName = sanitizeProjectName(manifest?.projectName);
  const framework = typeof manifest?.framework === 'string' ? manifest.framework.slice(0, 64) : 'unknown';
  const requested = Array.isArray(manifest?.packages) ? manifest.packages : [];

  if (!requested.length) {
    return textError('The package list was empty.', 400);
  }
  if (requested.length > MAX_PACKAGES) {
    return textError(`Too many packages requested (limit ${MAX_PACKAGES}).`, 413);
  }

  // Only literal package ids and versions are ever interpolated into a URL.
  const packages = [];
  const seen = new Set();
  for (const item of requested) {
    const id = String(item?.id || '').trim();
    const version = String(item?.version || '').trim();
    if (!isSafeIdentity(id, version)) {
      return textError(`Rejected an invalid package identity: ${id} ${version}`, 400);
    }
    const key = `${id.toLowerCase()}/${normalizeVersion(version)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    packages.push({
      id,
      version,
      direct: Boolean(item?.direct),
      fileName: `${id}.${normalizeVersion(version)}.nupkg`,
    });
  }

  const failures = [];
  const encoder = new TextEncoder();

  async function* entries() {
    // Text files first so they are the first thing visible after extraction.
    yield { name: 'OFFLINE-RESTORE-GUIDE.md', data: encoder.encode(GUIDE_MARKDOWN) };
    yield { name: 'nuget.config.sample', data: encoder.encode(buildNugetConfig()) };

    for await (const item of downloadInOrder(packages, failures)) {
      yield item;
    }

    // Written last so it can report anything that failed mid-stream.
    yield {
      name: 'packages.txt',
      data: encoder.encode(
        buildManifest({
          projectName,
          framework,
          packages: packages.filter((pkg) => !failures.some((f) => f.fileName === pkg.fileName)),
          missing: failures.map((f) => ({ id: `${f.id} ${f.version}`, reason: f.reason })),
          warnings: Array.isArray(manifest?.warnings) ? manifest.warnings.slice(0, 100) : [],
        })
      ),
    };
  }

  const zipName = `${projectName}-offline-nuget.zip`;

  return new Response(createZipStream(entries()), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${zipName}"; filename*=UTF-8''${encodeURIComponent(zipName)}`,
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}

/**
 * Downloads with a bounded worker pool but yields strictly in request order,
 * so the ZIP stream never stalls behind a slow package while still keeping at
 * most PREFETCH_WINDOW packages resident in memory.
 */
async function* downloadInOrder(packages, failures) {
  const buffer = new Map();
  let nextToYield = 0;
  let nextToStart = 0;
  let bufferedBytes = 0;
  const inFlight = new Set();

  const start = (index) => {
    const pkg = packages[index];
    const task = (async () => {
      try {
        const data = await downloadPackage(pkg.id, pkg.version);
        bufferedBytes += data.length;
        buffer.set(index, { name: pkg.fileName, data });
      } catch (error) {
        failures.push({ ...pkg, reason: error?.message || 'Download failed.' });
        buffer.set(index, null);
      }
    })().finally(() => inFlight.delete(task));
    inFlight.add(task);
  };

  while (nextToYield < packages.length) {
    // `inFlight.size === 0` keeps the pipeline from stalling when a single
    // package is larger than the byte budget on its own.
    while (
      nextToStart < packages.length &&
      inFlight.size < DOWNLOAD_CONCURRENCY &&
      nextToStart - nextToYield < PREFETCH_WINDOW &&
      (bufferedBytes < PREFETCH_MAX_BYTES || inFlight.size === 0)
    ) {
      start(nextToStart);
      nextToStart += 1;
    }

    if (!buffer.has(nextToYield)) {
      await Promise.race(inFlight);
      continue;
    }

    const ready = buffer.get(nextToYield);
    buffer.delete(nextToYield);
    nextToYield += 1;
    if (ready) {
      bufferedBytes -= ready.data.length;
      yield ready;
    }
  }
}

function sanitizeProjectName(value) {
  const name = String(value || 'project')
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  return name || 'project';
}

function textError(message, status) {
  return new Response(message, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}
