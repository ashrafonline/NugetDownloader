import { parseProjectFile } from '@/lib/csproj';
import { resolveDependencyGraph } from '@/lib/resolve';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Vercel Hobby allows up to 60s. On Pro/Enterprise this can be raised to 300.
export const maxDuration = 60;

const MAX_PROJECT_BYTES = 2 * 1024 * 1024;

/**
 * Accepts a .csproj upload and streams back NDJSON progress events while the
 * dependency graph is walked on the server:
 *
 *   {"type":"project", projectName, targetFrameworks, directPackages}
 *   {"type":"package", id, version, direct, count}      (repeated)
 *   {"type":"done",    framework, packages, missing, warnings}
 *   {"type":"error",   message}
 */
export async function POST(request) {
  let content = '';
  let fileName = '';

  try {
    const contentType = request.headers.get('content-type') || '';
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (file && typeof file === 'object') {
        if (file.size > MAX_PROJECT_BYTES) {
          return errorResponse('The project file is larger than 2 MB — that is not a .csproj.', 413);
        }
        content = await file.text();
        fileName = file.name || '';
      } else {
        content = String(form.get('content') || '');
        fileName = String(form.get('fileName') || '');
      }
    } else {
      const body = await request.json();
      content = String(body.content || '');
      fileName = String(body.fileName || '');
    }
  } catch {
    return errorResponse('The request body could not be read.', 400);
  }

  if (!content.trim()) {
    return errorResponse('No project file content was supplied.', 400);
  }
  if (content.length > MAX_PROJECT_BYTES) {
    return errorResponse('The project file is larger than 2 MB — that is not a .csproj.', 413);
  }
  if (!content.includes('<')) {
    return errorResponse('That does not look like XML. Upload a .csproj, Directory.Packages.props or packages.config file.', 400);
  }

  const project = parseProjectFile(content, fileName);

  if (!project.packages.length) {
    return errorResponse(
      'No package references were found in this file. SDK-style projects use <PackageReference>; legacy projects keep theirs in packages.config.',
      422
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // The client went away; resolution will finish and be discarded.
        }
      };

      send({
        type: 'project',
        projectName: project.projectName,
        targetFrameworks: project.targetFrameworks,
        directPackages: project.packages,
        warnings: project.warnings,
      });

      try {
        const result = await resolveDependencyGraph(
          project.packages,
          project.targetFrameworks,
          send
        );
        send({
          type: 'done',
          projectName: project.projectName,
          targetFrameworks: project.targetFrameworks,
          framework: result.framework,
          packages: result.packages,
          missing: result.missing,
          warnings: [...project.warnings, ...result.warnings],
          truncated: result.truncated,
        });
      } catch (error) {
        send({ type: 'error', message: error?.message || 'Dependency resolution failed.' });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}

function errorResponse(message, status) {
  return new Response(JSON.stringify({ type: 'error', message }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
