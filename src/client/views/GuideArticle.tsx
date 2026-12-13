import { Fragment, type ReactNode, useState } from 'react';
import { CopyButton } from '../components/Toast';

// Constrained Markdown for the project's own guides. Keep everything else
// as text. In particular, never evaluate HTML, embed images or run examples.
function link(label: string, href: string, slugs: string[]) {
  const internal = href.match(/^(?:\.\/)?([a-z0-9-]+)\.md(?:#.*)?$/);
  if (internal && slugs.includes(internal[1])) {
    return <a href={'#webhooks?guide=' + internal[1]}>{label}</a>;
  }
  if (/^https:\/\//i.test(href)) {
    try {
      const url = new URL(href);
      if (url.protocol === 'https:' && !url.username && !url.password) {
        return <a href={url.href} target="_blank" rel="noopener noreferrer">{label} ↗</a>;
      }
    } catch { /* malformed URL: show the label only */ }
  }
  if (/^(?:\.\.?\/)+[a-z0-9_.\/-]+$/i.test(href)) {
    return <>{label} <code>{href}</code></>;
  }
  return label;
}

function inline(line: string, slugs: string[]): ReactNode {
  const tokens = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^\s)]+\))/g;
  return line.split(tokens).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith('**')) return <strong key={i}>{inline(part.slice(2, -2), slugs)}</strong>;
    const split = part.indexOf('](');
    return <Fragment key={i}>{link(part.slice(1, split), part.slice(split + 2, -1), slugs)}</Fragment>;
  });
}

function cells(line: string) {
  return line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
}

export function GuideArticle({ markdown, slugs = [] }: { markdown: string; slugs?: string[] }) {
  const [expanded, setExpanded] = useState(false);
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  const sections: { id: string; title: string }[] = [];
  const rich = (s: string) => inline(s, slugs);
  for (let i = 0; i < lines.length;) {
    const key = i;
    const line = lines[i++].trim();
    if (!line) continue;
    if (line.startsWith('```')) {
      const code: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith('```')) code.push(lines[i++]);
      i++;
      const text = code.join('\n');
      blocks.push(<div key={key} className="guide-example">
        <div><span>{line.slice(3) || 'Ví dụ'}</span>
          <CopyButton value={text} label="đoạn mã" size="sm" text="Chép" />
        </div>
        <pre className="code-block" tabIndex={0}><code>{text}</code></pre>
      </div>);
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const title = heading[2];
      const Tag = ('h' + heading[1].length) as 'h1' | 'h2' | 'h3' | 'h4';
      const id = 'guide-section-' + key;
      if (Tag === 'h2') sections.push({ id, title });
      blocks.push(<Tag id={id} key={key} tabIndex={-1}>{rich(title)}</Tag>);
      continue;
    }
    if (line.startsWith('|') && /^\|?\s*:?-{3,}/.test(lines[i]?.trim() ?? '')) {
      const fields = cells(line);
      i++;
      const rows: string[][] = [];
      while (lines[i]?.trim().startsWith('|')) rows.push(cells(lines[i++]));
      blocks.push(<div key={key} className="guide-table" tabIndex={0}>
        <table><thead><tr>{fields.map((f, k) => <th key={k} scope="col">{rich(f)}</th>)}</tr></thead>
          <tbody>{rows.map((row, r) => <tr key={r}>{row.map((c, k) => <td key={k}>{rich(c)}</td>)}</tr>)}</tbody>
        </table>
      </div>);
      continue;
    }
    const item = line.match(/^(\d+[.)]|[-*+])\s+(.+)$/);
    if (item) {
      const ordered = /^\d/.test(item[1]);
      const items = [item[2]];
      const pattern = ordered ? /^\d+[.)]\s+(.+)$/ : /^[-*+]\s+(.+)$/;
      while (i < lines.length && pattern.test(lines[i].trim())) items.push(lines[i++].trim().replace(pattern, '$1'));
      const entries = items.map((s, k) => <li key={k}>{rich(s)}</li>);
      blocks.push(ordered ? <ol key={key} start={parseInt(item[1], 10)}>{entries}</ol> : <ul key={key}>{entries}</ul>);
      continue;
    }
    if (line.startsWith('>')) blocks.push(<blockquote key={key}>{rich(line.slice(1).trim())}</blockquote>);
    else if (/^-{3,}$/.test(line)) blocks.push(<hr key={key} />);
    else blocks.push(<p key={key}>{rich(line)}</p>);
  }

  return <div className="guide-layout">
    {sections.length > 0 && <nav aria-label="Mục lục" className="panel guide-contents">
      <strong>Trong hướng dẫn này</strong>
      <button type="button" className="guide-toggle" aria-expanded={expanded} aria-controls="guide-toc"
        onClick={() => setExpanded(v => !v)}>{expanded ? 'Ẩn mục lục' : 'Xem mục lục'} ({sections.length})</button>
      <div id="guide-toc" className={expanded ? 'is-open' : ''}>
      {sections.map(({ id, title }) => <button key={id} type="button" onClick={() => {
        const section = document.getElementById(id);
        section?.focus({ preventScroll: true });
        section?.scrollIntoView({ block: 'start' });
      }}>{title.replace(/[`*]/g, '')}</button>)}
      </div>
    </nav>}
    <article className="panel guide-article">{blocks}</article>
  </div>;
}
