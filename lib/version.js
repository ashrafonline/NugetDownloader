// NuGet version + version-range handling.
//
// NuGet versions are SemVer 2.0 with an optional fourth numeric field
// (1.2.3.4) and case-insensitive prerelease identifiers. Ranges use the
// interval notation documented at
// https://learn.microsoft.com/nuget/concepts/package-versioning#version-ranges

const VERSION_PATTERN = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?\s*$/;

/**
 * @returns {{numbers: number[], prerelease: string[], original: string} | null}
 */
export function parseVersion(input) {
  if (typeof input !== 'string') return null;
  const match = VERSION_PATTERN.exec(input);
  if (!match) return null;
  return {
    numbers: [
      Number(match[1]),
      Number(match[2] || 0),
      Number(match[3] || 0),
      Number(match[4] || 0),
    ],
    prerelease: match[5] ? match[5].split('.') : [],
    original: input.trim(),
  };
}

export function isPrerelease(version) {
  const parsed = typeof version === 'string' ? parseVersion(version) : version;
  return Boolean(parsed && parsed.prerelease.length > 0);
}

function comparePrereleaseIdentifiers(left, right) {
  const leftIsNumber = /^\d+$/.test(left);
  const rightIsNumber = /^\d+$/.test(right);
  if (leftIsNumber && rightIsNumber) return Number(left) - Number(right);
  if (leftIsNumber) return -1; // numeric identifiers sort below alphanumeric
  if (rightIsNumber) return 1;
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Standard comparator: negative when `a` sorts before `b`. */
export function compareVersions(a, b) {
  const left = typeof a === 'string' ? parseVersion(a) : a;
  const right = typeof b === 'string' ? parseVersion(b) : b;
  if (!left && !right) return 0;
  if (!left) return -1;
  if (!right) return 1;

  for (let i = 0; i < 4; i += 1) {
    if (left.numbers[i] !== right.numbers[i]) return left.numbers[i] - right.numbers[i];
  }

  // A release version outranks any prerelease of the same numbers.
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;

  const shared = Math.min(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < shared; i += 1) {
    const result = comparePrereleaseIdentifiers(left.prerelease[i], right.prerelease[i]);
    if (result !== 0) return result;
  }
  return left.prerelease.length - right.prerelease.length;
}

/**
 * Normalise to the form nuget.org uses in flat-container URLs: lower case,
 * leading zeros stripped, a zero fourth field dropped, build metadata removed.
 */
export function normalizeVersion(input) {
  const parsed = parseVersion(input);
  if (!parsed) return String(input || '').trim().toLowerCase();
  const numbers = parsed.numbers.slice(0, parsed.numbers[3] === 0 ? 3 : 4);
  let text = numbers.join('.');
  if (parsed.prerelease.length) text += `-${parsed.prerelease.join('.')}`;
  return text.toLowerCase();
}

/**
 * Parse a NuGet version range.
 * `1.0.0`      -> minimum inclusive, unbounded above
 * `[1.0.0]`    -> exact
 * `[1.0,2.0)`  -> min inclusive, max exclusive
 * `(,2.0]`     -> unbounded below, max inclusive
 * `*` / `1.*`  -> floating; resolved to the highest available version
 */
export function parseRange(input) {
  const floating = { min: null, minInclusive: true, max: null, maxInclusive: false, floating: true };
  if (input === undefined || input === null) return floating;

  const text = String(input).trim();
  if (!text || text === '*') return floating;

  const first = text[0];
  const last = text[text.length - 1];
  const bracketed = (first === '[' || first === '(') && (last === ']' || last === ')');

  if (!bracketed) {
    if (text.includes('*')) return floating;
    const min = parseVersion(text);
    if (!min) return floating;
    return { min, minInclusive: true, max: null, maxInclusive: false, floating: false };
  }

  const inner = text.slice(1, -1);
  const comma = inner.indexOf(',');

  if (comma === -1) {
    // `[1.0.0]` is an exact match; `(1.0.0)` is invalid, treat it as exact too.
    const exact = parseVersion(inner);
    if (!exact) return floating;
    return { min: exact, minInclusive: true, max: exact, maxInclusive: true, floating: false };
  }

  const lower = inner.slice(0, comma).trim();
  const upper = inner.slice(comma + 1).trim();
  return {
    min: lower ? parseVersion(lower) : null,
    minInclusive: first === '[',
    max: upper ? parseVersion(upper) : null,
    maxInclusive: last === ']',
    floating: false,
  };
}

export function satisfies(version, range) {
  const parsed = typeof version === 'string' ? parseVersion(version) : version;
  if (!parsed) return false;
  if (range.min) {
    const cmp = compareVersions(parsed, range.min);
    if (cmp < 0 || (cmp === 0 && !range.minInclusive)) return false;
  }
  if (range.max) {
    const cmp = compareVersions(parsed, range.max);
    if (cmp > 0 || (cmp === 0 && !range.maxInclusive)) return false;
  }
  return true;
}

/**
 * Pick the version NuGet would pick for `range` out of `available`.
 *
 * NuGet resolves a plain `1.0.0` to the *lowest* published version that is at
 * least 1.0.0, not the newest one. Floating ranges take the highest instead.
 * Prereleases only participate when the range itself mentions one (or when
 * nothing stable satisfies the range at all).
 */
export function selectVersion(available, range) {
  const candidates = available
    .map((value) => (typeof value === 'string' ? parseVersion(value) : value))
    .filter((value) => value && satisfies(value, range))
    .sort(compareVersions);

  if (!candidates.length) return null;

  const rangeAllowsPrerelease =
    (range.min && range.min.prerelease.length > 0) ||
    (range.max && range.max.prerelease.length > 0);

  let pool = candidates;
  if (!rangeAllowsPrerelease) {
    const stable = candidates.filter((value) => value.prerelease.length === 0);
    if (stable.length) pool = stable;
  }

  return range.floating ? pool[pool.length - 1] : pool[0];
}

/** Highest version in a list, ignoring prereleases when a stable one exists. */
export function highestVersion(available, { allowPrerelease = false } = {}) {
  const parsed = available
    .map((value) => (typeof value === 'string' ? parseVersion(value) : value))
    .filter(Boolean)
    .sort(compareVersions);
  if (!parsed.length) return null;
  if (!allowPrerelease) {
    const stable = parsed.filter((value) => value.prerelease.length === 0);
    if (stable.length) return stable[stable.length - 1];
  }
  return parsed[parsed.length - 1];
}
