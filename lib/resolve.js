import { getPackageVersions, getNuspec } from './nuget.js';
import {
  parseRange,
  selectVersion,
  highestVersion,
  compareVersions,
  satisfies,
  normalizeVersion,
} from './version.js';
import { selectFrameworkGroup, pickPrimaryFramework } from './framework.js';

// Walks the full transitive dependency graph for a set of top-level package
// references, exactly the way `dotnet restore` would, and reports what it finds
// through a progress callback so the UI can show live output.

export const MAX_PACKAGES = 1500;
const RESOLVE_CONCURRENCY = 10;

/**
 * @param {{id: string, version: string|null}[]} rootPackages
 * @param {string[]} targetFrameworks
 * @param {(event: object) => void} [onProgress]
 */
export async function resolveDependencyGraph(rootPackages, targetFrameworks, onProgress = () => {}) {
  const framework = pickPrimaryFramework(targetFrameworks);
  const warnings = [];
  const missing = [];

  // id(lower) -> { id, version, requestedBy:Set, direct:boolean, expandedVersion:string|null }
  const resolved = new Map();
  // Requirements not yet reflected in `resolved`.
  let queue = rootPackages.map((pkg) => ({
    id: pkg.id,
    range: pkg.version,
    direct: true,
    parent: null,
  }));

  const seenRequirements = new Set();
  let truncated = false;

  while (queue.length) {
    if (resolved.size >= MAX_PACKAGES) {
      truncated = true;
      warnings.push(
        `The dependency graph exceeded the ${MAX_PACKAGES}-package safety limit and was truncated. The bundle may be incomplete.`
      );
      break;
    }

    const batch = queue;
    queue = [];

    const nextRequirements = [];
    await runPool(batch, RESOLVE_CONCURRENCY, async (requirement) => {
      const key = `${requirement.id.toLowerCase()}|${requirement.range || '*'}`;
      if (seenRequirements.has(key)) return;
      seenRequirements.add(key);

      let versions;
      try {
        versions = await getPackageVersions(requirement.id);
      } catch (error) {
        missing.push({ id: requirement.id, reason: `Lookup failed: ${error.message}` });
        return;
      }

      if (!versions.length) {
        missing.push({
          id: requirement.id,
          reason: requirement.direct
            ? 'Package not found on nuget.org.'
            : `Package not found on nuget.org (required by ${requirement.parent}).`,
        });
        return;
      }

      const range = parseRange(requirement.range);
      let picked = selectVersion(versions, range);
      if (!picked) {
        picked = highestVersion(versions, { allowPrerelease: true });
        if (!picked) {
          missing.push({ id: requirement.id, reason: 'No published version matched the requested range.' });
          return;
        }
        warnings.push(
          `No published version of ${requirement.id} satisfies "${requirement.range}"; ${picked.original} was used instead.`
        );
      }

      const lowerId = requirement.id.toLowerCase();
      const existing = resolved.get(lowerId);

      if (existing) {
        existing.requestedBy.add(requirement.parent || '(project)');
        if (requirement.direct) existing.direct = true;
        // Keep the highest version anybody asked for — that is the version a
        // real restore would settle on once all constraints are unified.
        if (compareVersions(picked, existing.parsedVersion) <= 0) return;
        if (existing.version && !satisfies(existing.parsedVersion, range)) {
          warnings.push(
            `${requirement.id} was upgraded from ${existing.version} to ${picked.original} to satisfy "${requirement.range}".`
          );
        }
        existing.version = picked.original;
        existing.parsedVersion = picked;
        existing.expanded = false;
      } else {
        resolved.set(lowerId, {
          id: requirement.id,
          version: picked.original,
          parsedVersion: picked,
          direct: Boolean(requirement.direct),
          requestedBy: new Set([requirement.parent || '(project)']),
          expanded: false,
        });
        onProgress({
          type: 'package',
          id: requirement.id,
          version: picked.original,
          direct: Boolean(requirement.direct),
          count: resolved.size,
        });
      }
    });

    // Expand every entry whose dependencies have not been read yet.
    const pending = [...resolved.values()].filter((entry) => !entry.expanded);
    await runPool(pending, RESOLVE_CONCURRENCY, async (entry) => {
      entry.expanded = true;
      let nuspec;
      try {
        nuspec = await getNuspec(entry.id, entry.version);
      } catch (error) {
        warnings.push(`Could not read the .nuspec for ${entry.id} ${entry.version}: ${error.message}`);
        return;
      }
      if (!nuspec) {
        warnings.push(`No .nuspec published for ${entry.id} ${entry.version}; its dependencies were not expanded.`);
        return;
      }

      const group = selectFrameworkGroup(nuspec.dependencyGroups, framework);
      if (!group) return;
      for (const dependency of group.dependencies) {
        nextRequirements.push({
          id: dependency.id,
          range: dependency.range || null,
          direct: false,
          parent: `${entry.id} ${entry.version}`,
        });
      }
    });

    queue = nextRequirements;
  }

  const packages = [...resolved.values()]
    .map((entry) => ({
      id: entry.id,
      version: entry.version,
      normalizedVersion: normalizeVersion(entry.version),
      direct: entry.direct,
      requestedBy: [...entry.requestedBy],
    }))
    .sort((a, b) => a.id.toLowerCase().localeCompare(b.id.toLowerCase()));

  return {
    framework: framework.original || 'net8.0',
    packages,
    missing,
    warnings: [...new Set(warnings)],
    truncated,
  };
}

/** Run `worker` over `items` with a bounded number of in-flight promises. */
export async function runPool(items, concurrency, worker) {
  if (!items.length) return;
  let index = 0;
  const size = Math.min(concurrency, items.length);
  const runners = Array.from({ length: size }, async () => {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await worker(current);
    }
  });
  await Promise.all(runners);
}
