import { parseXml, findAll, attr, textOf, childrenNamed } from './xml.js';

// Extracts the project identity, target frameworks and top-level package
// references from a .csproj (SDK-style or legacy) — and, as a convenience,
// from a packages.config, since legacy projects keep their references there
// rather than in the project file.

const PACKAGE_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

/**
 * Collect MSBuild properties declared in <PropertyGroup> so that a
 * `Version="$(SerilogVersion)"` reference can be resolved when the property is
 * defined in the same file.
 */
function collectProperties(root) {
  const properties = new Map();
  for (const group of findAll(root, 'PropertyGroup')) {
    for (const property of group.children) {
      const value = textOf(property);
      if (value) properties.set(property.name.toLowerCase(), value);
    }
  }
  return properties;
}

function expandProperties(value, properties) {
  if (!value || !value.includes('$(')) return value;
  return value.replace(/\$\(([^)]+)\)/g, (match, name) => {
    const resolved = properties.get(name.trim().toLowerCase());
    return resolved !== undefined ? resolved : match;
  });
}

function splitMonikers(value) {
  return String(value || '')
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * @param {string} content raw XML
 * @param {string} [fileName] used as a fallback project name
 * @returns {{
 *   projectName: string,
 *   targetFrameworks: string[],
 *   packages: {id: string, version: string|null}[],
 *   projectReferences: string[],
 *   warnings: string[]
 * }}
 */
export function parseProjectFile(content, fileName = '') {
  const warnings = [];
  const root = parseXml(content);
  const properties = collectProperties(root);

  const baseName = fileName.replace(/\\/g, '/').split('/').pop() || '';
  const nameWithoutExtension = baseName.replace(/\.(csproj|vbproj|fsproj|props|targets|config|xml)$/i, '');

  const projectName =
    properties.get('assemblyname') ||
    properties.get('rootnamespace') ||
    properties.get('packageid') ||
    nameWithoutExtension ||
    'Project';

  const targetFrameworks = [];
  for (const key of ['targetframeworks', 'targetframework']) {
    const value = expandProperties(properties.get(key), properties);
    for (const moniker of splitMonikers(value)) {
      if (!targetFrameworks.includes(moniker)) targetFrameworks.push(moniker);
    }
  }
  // Legacy projects express the target as `<TargetFrameworkVersion>v4.7.2`.
  const legacyVersion = properties.get('targetframeworkversion');
  if (!targetFrameworks.length && legacyVersion) {
    targetFrameworks.push(`net${legacyVersion.replace(/^v/i, '').replace(/\./g, '')}`);
  }

  const seen = new Map();
  const addPackage = (rawId, rawVersion) => {
    const id = String(rawId || '').trim();
    if (!id || !PACKAGE_ID_PATTERN.test(id)) return;
    const key = id.toLowerCase();
    const version = rawVersion ? String(rawVersion).trim() : null;
    const existing = seen.get(key);
    if (existing) {
      // A later <PackageReference Update="..."> can supply the version.
      if (!existing.version && version) existing.version = version;
      return;
    }
    seen.set(key, { id, version: version || null });
  };

  const readVersion = (node) => {
    let version = attr(node, 'Version') || attr(node, 'VersionOverride');
    if (!version) {
      const child = childrenNamed(node, 'Version')[0];
      if (child) version = textOf(child);
    }
    if (!version) return null;
    const expanded = expandProperties(version, properties);
    if (expanded.includes('$(')) {
      warnings.push(
        `Could not resolve the MSBuild property in version "${version}" for a package reference — the latest stable version was used instead.`
      );
      return null;
    }
    return expanded;
  };

  // SDK-style and legacy csproj
  for (const node of findAll(root, 'PackageReference')) {
    const id = expandProperties(attr(node, 'Include') || attr(node, 'Update'), properties);
    addPackage(id, readVersion(node));
  }

  // Central Package Management (Directory.Packages.props)
  for (const node of findAll(root, 'PackageVersion')) {
    const id = expandProperties(attr(node, 'Include') || attr(node, 'Update'), properties);
    addPackage(id, readVersion(node));
  }

  // packages.config
  for (const node of findAll(root, 'package')) {
    const id = attr(node, 'id');
    if (id) addPackage(id, attr(node, 'version'));
  }

  const projectReferences = findAll(root, 'ProjectReference')
    .map((node) => attr(node, 'Include'))
    .filter(Boolean);

  const packages = [...seen.values()];

  if (!packages.length) {
    warnings.push(
      'No <PackageReference> entries were found in this file. If the project is a legacy one, upload its packages.config instead.'
    );
  }
  if (!targetFrameworks.length) {
    warnings.push('No target framework was declared in the project file; net8.0 was assumed for dependency resolution.');
  }
  if (projectReferences.length) {
    warnings.push(
      `${projectReferences.length} <ProjectReference> ${
        projectReferences.length === 1 ? 'entry was' : 'entries were'
      } ignored. Upload those projects separately if they bring in their own packages.`
    );
  }

  return {
    projectName,
    targetFrameworks: targetFrameworks.length ? targetFrameworks : ['net8.0'],
    packages,
    projectReferences,
    warnings,
  };
}
