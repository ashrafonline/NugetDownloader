'use client';

import { useState } from 'react';

// A deliberately small Markdown renderer covering exactly the subset the
// restore guide uses: ATX headings, fenced code, thematic breaks, bullet and
// ordered lists, and inline code / bold / links. Keeping it in-house avoids
// pulling a parser and a sanitiser into the bundle for one static document.

function CodeBlock({ language, code }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="code-block">
      <button type="button" className="copy-button" onClick={copy} aria-label="Copy to clipboard">
        {copied ? 'copied' : 'copy'}
      </button>
      <pre>
        <code data-language={language}>{code}</code>
      </pre>
    </div>
  );
}

function renderInline(text, keyPrefix) {
  const nodes = [];
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match;
  let index = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    const key = `${keyPrefix}-i${index}`;
    index += 1;

    if (token.startsWith('`')) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      nodes.push(
        <a key={key} href={link[2]} target="_blank" rel="noreferrer noopener">
          {link[1]}
        </a>
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export default function Markdown({ source }) {
  const lines = source.split('\n');
  const blocks = [];
  let index = 0;
  let key = 0;

  while (index < lines.length) {
    const line = lines[index];

    // Fenced code
    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence) {
      const body = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index])) {
        body.push(lines[index]);
        index += 1;
      }
      index += 1; // closing fence
      blocks.push(<CodeBlock key={`b${key++}`} language={fence[1]} code={body.join('\n')} />);
      continue;
    }

    if (/^---+\s*$/.test(line)) {
      blocks.push(<hr key={`b${key++}`} />);
      index += 1;
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].trim();
      const Tag = `h${Math.min(level, 4)}`;
      blocks.push(
        <Tag key={`b${key++}`} id={slugify(text)}>
          {renderInline(text, `h${key}`)}
        </Tag>
      );
      index += 1;
      continue;
    }

    // Lists (bullet or ordered)
    const bullet = /^[*-]\s+(.*)$/.exec(line);
    const ordered = /^\d+\.\s+(.*)$/.exec(line);
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered);
      const items = [];
      while (index < lines.length) {
        const current = lines[index];
        const nextBullet = isOrdered ? /^\d+\.\s+(.*)$/.exec(current) : /^[*-]\s+(.*)$/.exec(current);
        if (!nextBullet) break;
        items.push(nextBullet[1]);
        index += 1;
      }
      const ListTag = isOrdered ? 'ol' : 'ul';
      blocks.push(
        <ListTag key={`b${key++}`}>
          {items.map((item, i) => (
            <li key={i}>{renderInline(item, `l${key}-${i}`)}</li>
          ))}
        </ListTag>
      );
      continue;
    }

    if (!line.trim()) {
      index += 1;
      continue;
    }

    // Paragraph: consume until a blank line or the start of another block.
    const paragraph = [];
    while (index < lines.length) {
      const current = lines[index];
      if (!current.trim() || /^```/.test(current) || /^#{1,4}\s/.test(current) || /^---+\s*$/.test(current)) break;
      if (/^[*-]\s+/.test(current) || /^\d+\.\s+/.test(current)) break;
      paragraph.push(current.trim());
      index += 1;
    }
    blocks.push(<p key={`b${key++}`}>{renderInline(paragraph.join(' '), `p${key}`)}</p>);
  }

  return <div className="md">{blocks}</div>;
}
