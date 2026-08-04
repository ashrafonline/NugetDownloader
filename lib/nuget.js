import { parseXml, childrenNamed, attr, textOf, findFirst } from './xml.js';
import { normalizeVersion } from './version.js';

// Thin client over the nuget.org V3 API. Everything here runs on the server,
// which is the whole point of the service: the machine that needs the packages
// never has to reach api.nuget.org itself.

const SERVICE_INDEX = process.env.NUGET_SERVICE_INDEX || 'https://api.nuget.org/v3/index.json';
const FALLBACK_FLAT_CONTAINER = 'https://api.nuget.org/v3-flatcontainer/';

const USER_AGENT = 'OfflineNuGetBundler/1.0 (+https://github.com/) NuGet-Client-Compatible';

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RETRIES = 3;

export const PACKAGE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
export const VERSION_PATTERN = /^[A-Za-z0-9.+-]{1,64}$/;

let flatContainerPromise = null;

/** Resolve (and cache) the PackageBaseAddress endpoint from the service index. */
export async function getFlatContainer() {
  if (!flatContainerPromise) {
    flatContainerPromise = (async () => {
      try {
        const response = await fetchWithRetry(SERVICE_INDEX, { headers: { accept: 'application/json' } });
        const index = await response.json();
        const resource = (index.resources || []).find(
          (item) => typeof item['@type'] === 'string' && item['@type'].startsWith('PackageBaseAddress/3.0.0')
        );
        if (resource && resource['@id']) {
          return resource['@id'].endsWith('/') ? resource['@id'] : `${resource['@id']}/`;
        }
      } catch {
        // Fall through to the well-known address.
      }
      return FALLBACK_FLAT_CONTAINER;
    })();
  }
  return flatContainerPromise;
}

async function fetchWithRetry(url, options = {}, { retries = MAX_RETRIES, allow404 = false } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: { 'user-agent': USER_AGENT, ...(options.headers || {}) },
        cache: 'no-store',
      });
      if (response.status === 404 && allow404) return response;
      if (response.ok) return response;
      // 4xx other than 404 will not improve on retry.
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw new Error(`${response.status} ${response.statusText}`);
      }
      lastError = new Error(`${response.status} ${response.statusText}`);
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
    if (attempt < retries - 1) {
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
    }
  }
  throw lastError || new Error('Request failed');
}

const versionCache = new Map();

/**
 * Every published version of a package, oldest first.
 * Returns an empty array when the package id does not exist.
 */
export async function getPackageVersions(id) {
  const key = id.toLowerCase();
  if (versionCache.has(key)) return versionCache.get(key);

  const promise = (async () => {
    const base = await getFlatContainer();
    const response = await fetchWithRetry(
      `${base}${encodeURIComponent(key)}/index.json`,
      { headers: { accept: 'application/json' } },
      { allow404: true }
    );
    if (response.status === 404) return [];
    const payload = await response.json();
    return Array.isArray(payload.versions) ? payload.versions : [];
  })();

  versionCache.set(key, promise);
  return promise;
}

const nuspecCache = new Map();

/**
 * Fetch and parse a package's .nuspec.
 * @returns {{
 *   id: string,
 *   version: string,
 *   dependencyGroups: {targetFramework: string, dependencies: {id: string, range: string}[]}[]
 * } | null}
 */
export async function getNuspec(id, version) {
  const key = `${id.toLowerCase()}/${normalizeVersion(version)}`;
  if (nuspecCache.has(key)) return nuspecCache.get(key);

  const promise = (async () => {
    const base = await getFlatContainer();
    const lowerId = encodeURIComponent(id.toLowerCase());
    const lowerVersion = encodeURIComponent(normalizeVersion(version));
    const response = await fetchWithRetry(
      `${base}${lowerId}/${lowerVersion}/${lowerId}.nuspec`,
      { headers: { accept: 'application/xml' } },
      { allow404: true }
    );
    if (response.status === 404) return null;
    return parseNuspec(await response.text());
  })();

  nuspecCache.set(key, promise);
  return promise;
}

export function parseNuspec(xml) {
  const root = parseXml(xml);
  const metadata = findFirst(root, 'metadata');
  if (!metadata) return { id: '', version: '', dependencyGroups: [] };

  const id = textOf(childrenNamed(metadata, 'id')[0]);
  const version = textOf(childrenNamed(metadata, 'version')[0]);

  const dependenciesNode = childrenNamed(metadata, 'dependencies')[0];
  const dependencyGroups = [];

  if (dependenciesNode) {
    const groups = childrenNamed(dependenciesNode, 'group');
    if (groups.length) {
      for (const group of groups) {
        dependencyGroups.push({
          targetFramework: attr(group, 'targetFramework') || '',
          dependencies: childrenNamed(group, 'dependency')
            .map(toDependency)
            .filter(Boolean),
        });
      }
    }
    // Legacy nuspecs list <dependency> flat, with no framework grouping.
    const flat = childrenNamed(dependenciesNode, 'dependency').map(toDependency).filter(Boolean);
    if (flat.length) {
      dependencyGroups.push({ targetFramework: '', dependencies: flat });
    }
  }

  return { id, version, dependencyGroups };
}

function toDependency(node) {
  const id = (attr(node, 'id') || '').trim();
  if (!id || !PACKAGE_ID_PATTERN.test(id)) return null;
  return { id, range: (attr(node, 'version') || '').trim() };
}

/** Direct URL of a .nupkg on the flat container. */
export async function getNupkgUrl(id, version) {
  const base = await getFlatContainer();
  const lowerId = encodeURIComponent(id.toLowerCase());
  const lowerVersion = encodeURIComponent(normalizeVersion(version));
  return `${base}${lowerId}/${lowerVersion}/${lowerId}.${lowerVersion}.nupkg`;
}

/**
 * Download a .nupkg into memory.
 * @returns {Promise<Uint8Array>}
 */
export async function downloadPackage(id, version) {
  const url = await getNupkgUrl(id, version);
  const response = await fetchWithRetry(url, { headers: { accept: 'application/octet-stream' } });
  const buffer = await response.arrayBuffer();
  return new Uint8Array(buffer);
}

/** Guard against anything but a literal package id / version reaching a URL. */
export function isSafeIdentity(id, version) {
  return (
    typeof id === 'string' &&
    typeof version === 'string' &&
    PACKAGE_ID_PATTERN.test(id) &&
    VERSION_PATTERN.test(version)
  );
}
