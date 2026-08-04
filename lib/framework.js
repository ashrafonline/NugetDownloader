// Target Framework Moniker parsing and compatibility.
//
// Just enough of NuGet's framework model to choose the right <group> out of a
// .nuspec's <dependencies>. Both short form (`net8.0`, `netstandard2.0`,
// `net472`) and the long form nuspecs sometimes carry (`.NETFramework4.7.2`)
// are understood.

const FAMILY = {
  NET: 'net', // .NET Core / .NET 5+ (netcoreapp lineage)
  STANDARD: 'netstandard',
  FRAMEWORK: 'netframework', // .NET Framework 2.0 - 4.8
  ANY: 'any',
  UNKNOWN: 'unknown',
};

export { FAMILY };

function makeFramework(family, numbers, original) {
  return { family, numbers, original };
}

function compareNumbers(a, b) {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const left = a[i] || 0;
    const right = b[i] || 0;
    if (left !== right) return left - right;
  }
  return 0;
}

/**
 * @returns {{family: string, numbers: number[], original: string}}
 */
export function parseFramework(input) {
  const original = String(input || '').trim();
  if (!original) return makeFramework(FAMILY.ANY, [0], original);

  let text = original.toLowerCase();

  // Long form: ".NETStandard2.0", ".NETFramework,Version=v4.7.2", ".NETCoreApp3.1"
  text = text.replace(/,version=v?/, '');
  text = text.replace(/^\./, '');

  if (text === 'any' || text === 'agnostic' || text === 'dotnet') {
    return makeFramework(FAMILY.ANY, [0], original);
  }

  let match = /^(netstandard)[ ]?([\d.]+)$/.exec(text);
  if (match) {
    return makeFramework(FAMILY.STANDARD, splitVersion(match[2]), original);
  }

  match = /^(netcoreapp)[ ]?([\d.]+)$/.exec(text);
  if (match) {
    return makeFramework(FAMILY.NET, splitVersion(match[2]), original);
  }

  match = /^netframework[ ]?([\d.]+)$/.exec(text);
  if (match) {
    return makeFramework(FAMILY.FRAMEWORK, splitVersion(match[1]), original);
  }

  // `net8.0`, `net8.0-windows`, `net6.0-android` -> .NET 5+
  match = /^net(\d+)\.(\d+)(?:-[a-z0-9.]+)?$/.exec(text);
  if (match) {
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const family = major >= 5 ? FAMILY.NET : FAMILY.FRAMEWORK;
    return makeFramework(family, [major, minor], original);
  }

  // `net48`, `net472`, `net40` -> .NET Framework, digits are the version parts
  match = /^net(\d{2,3})$/.exec(text);
  if (match) {
    return makeFramework(FAMILY.FRAMEWORK, match[1].split('').map(Number), original);
  }

  // `netcore50`, `uap10.0`, `xamarin.ios`, `monoandroid`, `sl5`, `portable-*` ...
  return makeFramework(FAMILY.UNKNOWN, [0], original);
}

function splitVersion(text) {
  return text
    .split('.')
    .filter((part) => part !== '')
    .map(Number);
}

/** Highest .NET Standard version a given framework can consume. */
function maxStandardFor(framework) {
  if (framework.family === FAMILY.NET) {
    // netcoreapp2.0+ and every net5.0+ target support netstandard2.1 except
    // netcoreapp2.x, which caps at 2.0.
    if (compareNumbers(framework.numbers, [3, 0]) >= 0) return [2, 1];
    if (compareNumbers(framework.numbers, [2, 0]) >= 0) return [2, 0];
    return [1, 6];
  }
  if (framework.family === FAMILY.FRAMEWORK) {
    if (compareNumbers(framework.numbers, [4, 6, 1]) >= 0) return [2, 0];
    if (compareNumbers(framework.numbers, [4, 5]) >= 0) return [1, 1];
    return [1, 0];
  }
  if (framework.family === FAMILY.STANDARD) return framework.numbers;
  return null;
}

/**
 * Can a project targeting `project` consume assets built for `candidate`?
 */
export function isCompatible(project, candidate) {
  if (candidate.family === FAMILY.ANY) return true;
  if (candidate.family === FAMILY.UNKNOWN) return false;

  if (candidate.family === FAMILY.STANDARD) {
    const max = maxStandardFor(project);
    return max !== null && compareNumbers(candidate.numbers, max) <= 0;
  }

  if (project.family !== candidate.family) return false;
  return compareNumbers(candidate.numbers, project.numbers) <= 0;
}

/**
 * Score a compatible candidate — higher is a better match. Exact-family
 * matches always beat .NET Standard fallbacks, and within a family the
 * newest compatible version wins.
 */
function score(project, candidate) {
  if (candidate.family === FAMILY.ANY) return 0;
  const version =
    candidate.numbers[0] * 10000 + (candidate.numbers[1] || 0) * 100 + (candidate.numbers[2] || 0);
  if (candidate.family === project.family) return 2_000_000 + version;
  return 1_000_000 + version; // netstandard fallback
}

/**
 * Choose the best matching entry from `groups` for the project framework.
 * Each group must expose a `targetFramework` string (empty means "any").
 * @returns the winning group, or null when nothing is compatible.
 */
export function selectFrameworkGroup(groups, projectFramework) {
  let best = null;
  let bestScore = -1;
  for (const group of groups) {
    const candidate = parseFramework(group.targetFramework);
    if (!isCompatible(projectFramework, candidate)) continue;
    const value = score(projectFramework, candidate);
    if (value > bestScore) {
      bestScore = value;
      best = group;
    }
  }
  return best;
}

/**
 * Of several project TFMs, pick the one to resolve against. Preference order:
 * .NET 5+/Core, then .NET Standard, then .NET Framework — resolving against
 * the most modern target yields the graph most likely to cover the others.
 */
export function pickPrimaryFramework(monikers) {
  const parsed = monikers.map(parseFramework).filter((framework) => framework.family !== FAMILY.UNKNOWN);
  if (!parsed.length) return parseFramework(monikers[0] || 'net8.0');

  const rank = { [FAMILY.NET]: 3, [FAMILY.STANDARD]: 2, [FAMILY.FRAMEWORK]: 1, [FAMILY.ANY]: 0 };
  return parsed.sort((a, b) => {
    const byFamily = (rank[b.family] || 0) - (rank[a.family] || 0);
    if (byFamily !== 0) return byFamily;
    return compareNumbers(b.numbers, a.numbers);
  })[0];
}
