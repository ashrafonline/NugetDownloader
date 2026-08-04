// Minimal, dependency-free XML reader.
// Handles what .csproj / .nuspec / packages.config actually contain:
// elements, attributes, self-closing tags, comments, CDATA, processing
// instructions and DOCTYPE. Namespace prefixes are stripped so that the old
// `xmlns="http://schemas.microsoft.com/developer/msbuild/2003"` style csproj
// reads the same as an SDK-style one.

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeEntities(value) {
  if (value.indexOf('&') === -1) return value;
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const code =
        entity[1] === 'x' || entity[1] === 'X'
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, entity)
      ? NAMED_ENTITIES[entity]
      : match;
  });
}

function localName(name) {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

function parseAttributes(source) {
  const attrs = {};
  const pattern = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    const key = localName(match[1]).toLowerCase();
    attrs[key] = decodeEntities(match[2] !== undefined ? match[2] : match[3]);
  }
  return attrs;
}

/**
 * Parse an XML document into a lightweight tree.
 * @returns {{name: string, attrs: Record<string,string>, children: any[], text: string}}
 *          A synthetic `#root` node whose children are the document elements.
 */
export function parseXml(text) {
  const source = text.replace(/^﻿/, '');
  const length = source.length;
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  let cursor = 0;

  while (cursor < length) {
    const open = source.indexOf('<', cursor);
    if (open === -1) {
      stack[stack.length - 1].text += source.slice(cursor);
      break;
    }
    if (open > cursor) {
      stack[stack.length - 1].text += source.slice(cursor, open);
    }

    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4);
      cursor = end === -1 ? length : end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', open)) {
      const end = source.indexOf(']]>', open + 9);
      stack[stack.length - 1].text += source.slice(open + 9, end === -1 ? length : end);
      cursor = end === -1 ? length : end + 3;
      continue;
    }
    if (source.startsWith('<?', open)) {
      const end = source.indexOf('?>', open + 2);
      cursor = end === -1 ? length : end + 2;
      continue;
    }
    if (source.startsWith('<!', open)) {
      const end = source.indexOf('>', open + 2);
      cursor = end === -1 ? length : end + 1;
      continue;
    }

    // Scan to the closing '>' while ignoring any that sit inside an attribute value.
    let scan = open + 1;
    let quote = null;
    while (scan < length) {
      const char = source[scan];
      if (quote) {
        if (char === quote) quote = null;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '>') {
        break;
      }
      scan += 1;
    }
    const raw = source.slice(open + 1, scan);
    cursor = scan + 1;
    if (!raw) continue;

    if (raw[0] === '/') {
      const closing = localName(raw.slice(1).trim());
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth].name === closing) {
          stack.length = depth;
          break;
        }
      }
      continue;
    }

    const selfClosing = raw.endsWith('/');
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const parsed = /^([^\s/>]+)([\s\S]*)$/.exec(body);
    if (!parsed) continue;

    const node = {
      name: localName(parsed[1]),
      attrs: parseAttributes(parsed[2] || ''),
      children: [],
      text: '',
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }

  return root;
}

/** Direct children matching `name`, compared case-insensitively. */
export function childrenNamed(node, name) {
  const wanted = name.toLowerCase();
  return node.children.filter((child) => child.name.toLowerCase() === wanted);
}

/** Every descendant matching `name`, compared case-insensitively. */
export function findAll(node, name) {
  const wanted = name.toLowerCase();
  const found = [];
  const walk = (current) => {
    for (const child of current.children) {
      if (child.name.toLowerCase() === wanted) found.push(child);
      walk(child);
    }
  };
  walk(node);
  return found;
}

/** First descendant matching `name`, or null. */
export function findFirst(node, name) {
  return findAll(node, name)[0] || null;
}

/** Attribute lookup, case-insensitive on the attribute name. */
export function attr(node, name) {
  if (!node) return undefined;
  return node.attrs[name.toLowerCase()];
}

/** Trimmed text content of a node (its own text only, not descendants'). */
export function textOf(node) {
  return node ? decodeEntities(node.text).trim() : '';
}
