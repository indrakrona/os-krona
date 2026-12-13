import type { ReactNode } from 'react';

/**
 * A small, safe Markdown renderer for task descriptions (ClickUp sends them as Markdown).
 * It builds React elements only (never raw HTML): headings, bold, italic, strikethrough, inline code,
 * links, images (shown as links), bullet, numbered and check lists, quotes, code blocks, tables and rules.
 */

const SAFE_URL = /^(https?:|mailto:|tel:)/i;
const safeHref = (u: string) => (SAFE_URL.test(u.trim()) ? u.trim() : undefined);

/** Inline marks within one line. */
export function inline(text: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  // Order matters: code first (nothing inside it is parsed), then images, links, bold, strike, italic, bare URLs.
  const re = /(`[^`]+`)|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|(?<![\w*])\*([^*\n]+)\*(?!\w)|(?<![\w_])_([^_\n]+)_(?![\w])|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'")\]])/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}-${n++}`;
    if (m[1]) out.push(<code key={k}>{m[1].slice(1, -1)}</code>);
    else if (m[3] !== undefined) {
      const href = safeHref(m[3]);
      out.push(href ? <a key={k} href={href} target="_blank" rel="noreferrer noopener">{m[2] || 'Image'}</a> : m[0]);
    } else if (m[5] !== undefined) {
      const href = safeHref(m[5]);
      out.push(href ? <a key={k} href={href} target="_blank" rel="noreferrer noopener">{inline(m[4], k)}</a> : m[4]);
    } else if (m[6] !== undefined || m[7] !== undefined) out.push(<strong key={k}>{inline(m[6] ?? m[7], k)}</strong>);
    else if (m[8] !== undefined) out.push(<s key={k}>{inline(m[8], k)}</s>);
    else if (m[9] !== undefined || m[10] !== undefined) out.push(<em key={k}>{inline(m[9] ?? m[10], k)}</em>);
    else if (m[11]) out.push(<a key={k} href={m[11]} target="_blank" rel="noreferrer noopener">{m[11]}</a>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  // A backslash before a sign means the sign itself.
  return out.map((x) => (typeof x === 'string' ? x.replace(/\\([\\`*_{}[\]()#+\-.!~|>])/g, '$1') : x));
}

type Item = { ordered: boolean; checked: boolean | null; text: string; depth: number };

/** Render a Markdown text as React blocks. */
export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let b = 0;
  const key = () => `b${b++}`;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    // Code block
    if (/^\s*```/.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      blocks.push(<pre key={key()}><code>{body.join('\n')}</code></pre>);
      continue;
    }
    // Heading
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const lvl = Math.min(h[1].length + 2, 6);
      const Tag = `h${lvl}` as 'h3';
      blocks.push(<Tag key={key()}>{inline(h[2].replace(/\s#+\s*$/, ''))}</Tag>);
      i++;
      continue;
    }
    // Rule
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push(<hr key={key()} />);
      i++;
      continue;
    }
    // Quote
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      blocks.push(<blockquote key={key()}><Markdown text={body.join('\n')} /></blockquote>);
      continue;
    }
    // Table: a header row, a |---| row, then rows.
    if (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim()) rows.push(cells(lines[i++]));
      blocks.push(
        <div className="md-table" key={key()}>
          <table>
            <thead>
              <tr>{head.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>{head.map((_, j) => <td key={j}>{inline(r[j] ?? '')}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    // Lists (bullets, numbers, checkboxes), with nesting by indentation.
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const items: Item[] = [];
      while (i < lines.length && (/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const l = lines[i];
        const m = l.match(/^(\s*)([-*+]|\d+[.)])\s+(\[( |x|X)\]\s+)?(.*)$/);
        if (m) items.push({ ordered: /\d/.test(m[2]), checked: m[3] ? m[4].toLowerCase() === 'x' : null, text: m[5], depth: Math.floor(m[1].replace(/\t/g, '  ').length / 2) });
        else items[items.length - 1].text += ' ' + l.trim();
        i++;
      }
      blocks.push(<List key={key()} items={items} />);
      continue;
    }
    // Paragraph: lines up to a blank line or another block.
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(```|#{1,6}\s|>|([-*+]|\d+[.)])\s+)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    blocks.push(
      <p key={key()}>
        {para.map((l, j) => (
          <span key={j}>
            {j > 0 && <br />}
            {inline(l.replace(/\s{2,}$/, ''), `p${b}-${j}`)}
          </span>
        ))}
      </p>,
    );
  }
  return <div className="md">{blocks}</div>;
}

function List({ items, depth = 0 }: { items: Item[]; depth?: number }) {
  const out: ReactNode[] = [];
  let i = 0;
  const top = items.filter((x) => x.depth <= depth);
  const ordered = (top[0] ?? items[0])?.ordered;
  while (i < items.length) {
    const it = items[i];
    const kids: Item[] = [];
    let j = i + 1;
    while (j < items.length && items[j].depth > it.depth) kids.push(items[j++]);
    out.push(
      <li key={i} className={it.checked !== null ? 'md-check' : undefined}>
        {it.checked !== null && <input type="checkbox" checked={it.checked} readOnly tabIndex={-1} aria-label={it.checked ? 'Done' : 'Not done'} />}
        {inline(it.text, `l${depth}-${i}`)}
        {kids.length > 0 && <List items={kids} depth={it.depth + 1} />}
      </li>,
    );
    i = j;
  }
  return ordered ? <ol>{out}</ol> : <ul>{out}</ul>;
}
