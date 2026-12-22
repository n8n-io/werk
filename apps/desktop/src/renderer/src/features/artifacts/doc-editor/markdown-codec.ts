import type {JSONContent} from '@tiptap/react';

interface Mark {
  type: string;
  attrs?: Record<string, unknown>;
}

/** Parse inline Markdown into Tiptap text/hardBreak/image nodes with marks. */
export function parseInlineMarkdown(input: string): JSONContent[] {
  const nodes: JSONContent[] = [];
  let i = 0;

  const pushText = (text: string, marks?: Mark[]) => {
    if (!text) return;
    const prev = nodes[nodes.length - 1];

    if (
      prev &&
      prev.type === 'text' &&
      JSON.stringify(prev.marks ?? []) === JSON.stringify(marks ?? [])
    ) {
      prev.text = (prev.text ?? '') + text;

      return;
    }

    const node: JSONContent = {type: 'text', text};
    if (marks && marks.length > 0) node.marks = marks;
    nodes.push(node);
  };

  // Like CommonMark, emphasis must hug its text: an opening run can't be followed
  // by whitespace and a closing run can't follow it, so `**Bold. **Text` stays plain
  // text here just as it does on GitHub.
  const opensAt = (len: number) => {
    const next = input[i + len];

    return next !== undefined && !/\s/.test(next);
  };

  const closeOf = (delim: string, from: number) => {
    let end = input.indexOf(delim, from);

    while (end !== -1 && /\s/.test(input[end - 1]!)) {
      end = input.indexOf(delim, end + 1);
    }

    return end;
  };

  while (i < input.length) {
    // Escaped character
    if (
      input[i] === '\\' &&
      i + 1 < input.length &&
      /[\\`*_{}[\]()#+.!~|<>-]/.test(input[i + 1]!)
    ) {
      pushText(input[i + 1]!);
      i += 2;
      continue;
    }

    // Hard break (<br> or <br/> or <br />)
    const br = /^<br\s*\/?>/i.exec(input.slice(i));

    if (br) {
      nodes.push({type: 'hardBreak'});
      i += br[0].length;
      continue;
    }

    // Inline HTML marks (<sub>, <sup>, <kbd>)
    if (input[i] === '<') {
      const inlineTag = /^<(sub|sup|kbd)>([\s\S]*?)<\/\1>/i.exec(
        input.slice(i),
      );

      if (inlineTag) {
        const tagMap: Record<string, string> = {
          sub: 'subscript',
          sup: 'superscript',
          kbd: 'kbd',
        };

        const markType = tagMap[(inlineTag[1] ?? '').toLowerCase()] ?? 'kbd';
        const inner = parseInlineMarkdown(inlineTag[2] ?? '');

        for (const child of inner) {
          if (child.type === 'text') {
            pushText(child.text ?? '', [
              ...(child.marks ?? []),
              {type: markType},
            ]);
          } else {
            nodes.push(child);
          }
        }

        i += inlineTag[0].length;
        continue;
      }
    }

    // Hard break via two trailing spaces + newline, or plain newline inside paragraph
    if (input[i] === '\n') {
      nodes.push({type: 'hardBreak'});
      i++;
      continue;
    }

    // Inline code `...`
    if (input[i] === '`') {
      const tickMatch = /^(`+)/.exec(input.slice(i));

      if (tickMatch) {
        const ticks = tickMatch[1]!;
        const end = input.indexOf(ticks, i + ticks.length);

        if (end !== -1) {
          const code = input.slice(i + ticks.length, end);
          pushText(code, [{type: 'code'}]);
          i = end + ticks.length;
          continue;
        }
      }
    }

    // Inline image ![alt](src "title")
    if (input[i] === '!' && input[i + 1] === '[') {
      const img = /^!\[([^\]]*)\]\(([^\s)]+)(?:\s+"([^"]*)")?\)/.exec(
        input.slice(i),
      );

      if (img) {
        nodes.push({
          type: 'image',
          attrs: {
            src: img[2]!,
            alt: img[1] ?? '',
            title: img[3] ?? null,
          },
        });

        i += img[0].length;
        continue;
      }
    }

    // Link [text](href "title")
    if (input[i] === '[') {
      const link = /^\[([^\]]+)\]\(([^\s)]+)(?:\s+"([^"]*)")?\)/.exec(
        input.slice(i),
      );

      if (link) {
        const inner = parseInlineMarkdown(link[1]!);
        const href = link[2]!;

        for (const child of inner) {
          if (child.type === 'text') {
            pushText(child.text ?? '', [
              ...(child.marks ?? []),
              {type: 'link', attrs: {href}},
            ]);
          } else {
            nodes.push(child);
          }
        }

        i += link[0].length;
        continue;
      }
    }

    // Bold + italic ***text***
    if (input.startsWith('***', i) && opensAt(3)) {
      const end = closeOf('***', i + 3);

      if (end !== -1 && end > i + 3) {
        const inner = parseInlineMarkdown(input.slice(i + 3, end));

        for (const child of inner) {
          if (child.type === 'text') {
            pushText(child.text ?? '', [
              ...(child.marks ?? []),
              {type: 'bold'},
              {type: 'italic'},
            ]);
          } else {
            nodes.push(child);
          }
        }

        i = end + 3;
        continue;
      }
    }

    // Bold **text** or __text__
    if (
      (input.startsWith('**', i) || input.startsWith('__', i)) &&
      opensAt(2)
    ) {
      const delim = input.slice(i, i + 2);
      const end = closeOf(delim, i + 2);

      if (end !== -1 && end > i + 2) {
        const inner = parseInlineMarkdown(input.slice(i + 2, end));

        for (const child of inner) {
          if (child.type === 'text') {
            pushText(child.text ?? '', [
              ...(child.marks ?? []),
              {type: 'bold'},
            ]);
          } else {
            nodes.push(child);
          }
        }

        i = end + 2;
        continue;
      }
    }

    // Strikethrough ~~text~~
    if (input.startsWith('~~', i) && opensAt(2)) {
      const end = closeOf('~~', i + 2);

      if (end !== -1 && end > i + 2) {
        const inner = parseInlineMarkdown(input.slice(i + 2, end));

        for (const child of inner) {
          if (child.type === 'text') {
            pushText(child.text ?? '', [
              ...(child.marks ?? []),
              {type: 'strike'},
            ]);
          } else {
            nodes.push(child);
          }
        }

        i = end + 2;
        continue;
      }
    }

    // Italic *text* (not followed by space)
    if (
      input[i] === '*' &&
      input[i + 1] &&
      input[i + 1] !== ' ' &&
      input[i + 1] !== '*'
    ) {
      const end = input.indexOf('*', i + 1);

      if (end !== -1 && end > i + 1 && input[end - 1] !== ' ') {
        const inner = parseInlineMarkdown(input.slice(i + 1, end));

        for (const child of inner) {
          if (child.type === 'text') {
            pushText(child.text ?? '', [
              ...(child.marks ?? []),
              {type: 'italic'},
            ]);
          } else {
            nodes.push(child);
          }
        }

        i = end + 1;
        continue;
      }
    }

    pushText(input[i]!);
    i++;
  }

  return nodes;
}

function paragraphOf(text: string): JSONContent {
  const content = parseInlineMarkdown(text);

  return content.length > 0
    ? {type: 'paragraph', content}
    : {type: 'paragraph'};
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') && !trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);

  return cells.length > 0 && cells.every(c => /^:?-{3,}:?$/.test(c));
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let cur = '';

  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += trimmed[i]!;
    }
  }

  cells.push(cur.trim());

  return cells;
}

function isBlockStart(line: string, nextLine?: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (/^#{1,6}\s/.test(t)) return true;
  if (/^```|^~~~/.test(t)) return true;
  if (/^>\s?/.test(t)) return true;
  if (/^[-*+]\s+/.test(t)) return true;
  if (/^\d+\.\s+/.test(t)) return true;
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) return true;
  if (t.startsWith('<!--')) return true;
  if (
    /^<(p|div|details|summary|h[1-6]|table|figure|picture|center|img)\b/i.test(
      t,
    )
  )
    return true;
  if (/^!\[[^\]]*\]\([^)]+\)$/.test(t)) return true;
  if (t.includes('|') && nextLine && isTableSeparator(nextLine)) return true;

  return false;
}

interface ListEntry {
  indent: number;
  kind: 'bullet' | 'ordered' | 'task';
  checked?: boolean;
  text: string;
}

function parseListLine(line: string): ListEntry | null {
  const indent = line.match(/^(\s*)/)?.[1]?.replace(/\t/g, '  ').length ?? 0;
  const rest = line.slice(line.match(/^\s*/)?.[0]?.length ?? 0);

  const task = /^[-*+]\s+\[([ xX])\]\s*(.*)$/.exec(rest);

  if (task) {
    return {
      indent,
      kind: 'task',
      checked: task[1]!.toLowerCase() === 'x',
      text: task[2] ?? '',
    };
  }

  const bullet = /^[-*+]\s+(.*)$/.exec(rest);

  if (bullet) {
    return {indent, kind: 'bullet', text: bullet[1] ?? ''};
  }

  const ordered = /^\d+\.\s+(.*)$/.exec(rest);

  if (ordered) {
    return {indent, kind: 'ordered', text: ordered[1] ?? ''};
  }

  return null;
}

function buildListNodes(entries: ListEntry[]): JSONContent[] {
  const root: JSONContent[] = [];

  const listTypeFor = (k: ListEntry['kind']) =>
    k === 'task' ? 'taskList' : k === 'ordered' ? 'orderedList' : 'bulletList';

  const makeItem = (e: ListEntry): JSONContent =>
    e.kind === 'task'
      ? {
          type: 'taskItem',
          attrs: {checked: !!e.checked},
          content: [paragraphOf(e.text)],
        }
      : {
          type: 'listItem',
          content: [paragraphOf(e.text)],
        };

  let idx = 0;

  function collect(minIndent: number): JSONContent[] {
    const out: JSONContent[] = [];

    while (idx < entries.length && entries[idx]!.indent >= minIndent) {
      const first = entries[idx]!;
      const levelIndent = first.indent;
      const kind = first.kind;
      const items: JSONContent[] = [];

      while (
        idx < entries.length &&
        entries[idx]!.indent === levelIndent &&
        entries[idx]!.kind === kind
      ) {
        const entry = entries[idx]!;
        idx++;
        const item = makeItem(entry);

        if (idx < entries.length && entries[idx]!.indent > levelIndent) {
          const nested = collect(entries[idx]!.indent);
          item.content = [...(item.content ?? []), ...nested];
        }

        items.push(item);
      }

      out.push({type: listTypeFor(kind), content: items});
    }

    return out;
  }

  root.push(...collect(0));

  return root;
}

/** Parse a Markdown document into Tiptap JSONContent, preserving frontmatter, HTML comments, raw HTML, and GFM tables. */
export function parseMarkdownToDoc(markdown: string): JSONContent {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const content: JSONContent[] = [];
  let i = 0;

  // 1. Optional YAML frontmatter at very start
  if (lines[0]?.trim() === '---') {
    let end = -1;

    for (let j = 1; j < lines.length; j++) {
      if (lines[j]?.trim() === '---') {
        end = j;
        break;
      }
    }

    if (end > 0) {
      const yaml = lines.slice(1, end).join('\n');
      content.push({type: 'frontmatter', attrs: {content: yaml}});
      i = end + 1;
    }
  }

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = /^(`{3,}|~{3,})([\w+-]*)/.exec(trimmed);

    if (fence) {
      const marker = fence[1]![0]!;
      const len = fence[1]!.length;
      const lang = fence[2] || '';
      const codeLines: string[] = [];
      i++;

      while (i < lines.length) {
        const cur = lines[i]!.trim();

        if (
          cur.startsWith(marker.repeat(len)) &&
          cur.replaceAll(marker, '') === ''
        ) {
          i++;
          break;
        }

        codeLines.push(lines[i]!);
        i++;
      }

      const codeText = codeLines.join('\n');
      content.push({
        type: 'codeBlock',
        attrs: {language: lang || null},
        content: codeText ? [{type: 'text', text: codeText}] : [],
      });

      continue;
    }

    // HTML comment (single or multi-line)
    if (trimmed.startsWith('<!--')) {
      const commentLines: string[] = [line];

      while (
        !commentLines[commentLines.length - 1]!.includes('-->') &&
        i + 1 < lines.length
      ) {
        i++;
        commentLines.push(lines[i]!);
      }

      i++;
      const joined = commentLines.join('\n').trim();
      const inner = joined.replace(/^<!--\s?/, '').replace(/\s?-->$/, '');
      content.push({type: 'htmlComment', attrs: {content: inner}});
      continue;
    }

    // Raw HTML block (e.g. <p align="center">...</p>, <details>...</details>)
    const htmlOpen =
      /^<(p|div|details|summary|h[1-6]|table|figure|picture|center|img)\b/i.exec(
        trimmed,
      );

    if (htmlOpen) {
      const tag = htmlOpen[1]!.toLowerCase();
      const rawLines: string[] = [line];
      const selfClosing =
        tag === 'img' ||
        trimmed.endsWith('/>') ||
        new RegExp(`</${tag}>\\s*$`, 'i').test(trimmed);

      if (!selfClosing) {
        while (i + 1 < lines.length) {
          i++;
          rawLines.push(lines[i]!);
          if (new RegExp(`</${tag}>\\s*$`, 'i').test(lines[i]!.trim())) break;
        }
      }

      i++;
      content.push({type: 'rawHtml', attrs: {content: rawLines.join('\n')}});
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      content.push({type: 'horizontalRule'});
      i++;
      continue;
    }

    // Headings
    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed);

    if (heading) {
      const level = heading[1]!.length;
      const inline = parseInlineMarkdown(heading[2]!);
      content.push({
        type: 'heading',
        attrs: {level},
        content: inline.length > 0 ? inline : undefined,
      });

      i++;
      continue;
    }

    // Standalone image block
    const imgBlock = /^!\[([^\]]*)\]\(([^\s)]+)(?:\s+"([^"]*)")?\)$/.exec(
      trimmed,
    );

    if (imgBlock) {
      content.push({
        type: 'image',
        attrs: {
          src: imgBlock[2]!,
          alt: imgBlock[1] ?? '',
          title: imgBlock[3] ?? null,
        },
      });

      i++;
      continue;
    }

    // GFM Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1]!)
    ) {
      const headerCells = splitTableRow(trimmed);
      i += 2; // skip header + separator
      const rows: JSONContent[] = [
        {
          type: 'tableRow',
          content: headerCells.map(cell => ({
            type: 'tableHeader',
            content: [paragraphOf(cell)],
          })),
        },
      ];

      while (
        i < lines.length &&
        lines[i]!.trim().includes('|') &&
        lines[i]!.trim() !== ''
      ) {
        const rowCells = splitTableRow(lines[i]!);
        while (rowCells.length < headerCells.length) rowCells.push('');
        rows.push({
          type: 'tableRow',
          content: rowCells.slice(0, headerCells.length).map(cell => ({
            type: 'tableCell',
            content: [paragraphOf(cell)],
          })),
        });

        i++;
      }

      content.push({type: 'table', content: rows});
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const qLines: string[] = [];

      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
        qLines.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i++;
      }

      const innerDoc = parseMarkdownToDoc(qLines.join('\n'));
      content.push({
        type: 'blockquote',
        content:
          innerDoc.content && innerDoc.content.length > 0
            ? innerDoc.content
            : [{type: 'paragraph'}],
      });

      continue;
    }

    // Lists (bullet, ordered, task, including nested)
    if (parseListLine(line)) {
      const entries: ListEntry[] = [];

      while (i < lines.length) {
        const entry = parseListLine(lines[i]!);

        if (entry) {
          entries.push(entry);
          i++;
          continue;
        }

        // Continuation line indented under previous list item
        if (entries.length > 0 && /^\s{2,}\S/.test(lines[i]!)) {
          entries[entries.length - 1]!.text += ' ' + lines[i]!.trim();
          i++;
          continue;
        }

        break;
      }

      content.push(...buildListNodes(entries));
      continue;
    }

    // Plain paragraph
    const pLines: string[] = [line];
    i++;

    while (i < lines.length && !isBlockStart(lines[i]!, lines[i + 1])) {
      pLines.push(lines[i]!);
      i++;
    }

    // Preserve explicit two-space hard breaks; join soft-wrapped lines with spaces
    const joined = pLines
      .map((l, idx) => {
        if (idx === pLines.length - 1) return l;
        if (/\s{2}$/.test(l)) return l.trimEnd() + '\n';

        return l + ' ';
      })
      .join('');

    content.push(paragraphOf(joined));
  }

  return {
    type: 'doc',
    content: content.length > 0 ? content : [{type: 'paragraph'}],
  };
}

/** Serialize inline Tiptap nodes to Markdown. */
function serializeInline(nodes?: JSONContent[]): string {
  if (!nodes || nodes.length === 0) return '';

  return nodes
    .map(node => {
      if (node.type === 'hardBreak') return '  \n';

      if (node.type === 'image') {
        const alt = String(node.attrs?.alt ?? '');
        const src = String(node.attrs?.src ?? '');
        const title = node.attrs?.title ? ` "${String(node.attrs.title)}"` : '';

        return `![${alt}](${src}${title})`;
      }

      if (node.type !== 'text') return '';

      let out = node.text ?? '';
      const marks = node.marks ?? [];
      const hasCode = marks.some(m => m.type === 'code');

      // Keep surrounding spaces outside the markers: `**Bold. **` isn't bold in
      // CommonMark (GitHub prints the asterisks), but `**Bold.** ` is.
      let lead = '';
      let trail = '';

      if (!hasCode && marks.length > 0) {
        lead = /^\s*/.exec(out)![0];
        if (lead.length === out.length) return out;
        trail = /\s*$/.exec(out)![0];
        out = out.slice(lead.length, out.length - trail.length);
      }

      if (hasCode) {
        const fence = out.includes('`') ? '``' : '`';
        const pad = out.startsWith('`') || out.endsWith('`') ? ' ' : '';
        out = `${fence}${pad}${out}${pad}${fence}`;
      }

      for (const m of marks) {
        if (m.type === 'code') continue;

        if (m.type === 'bold') out = `**${out}**`;
        else if (m.type === 'italic') out = `*${out}*`;
        else if (m.type === 'strike') out = `~~${out}~~`;
        else if (m.type === 'subscript') out = `<sub>${out}</sub>`;
        else if (m.type === 'superscript') out = `<sup>${out}</sup>`;
        else if (m.type === 'kbd') out = `<kbd>${out}</kbd>`;
        else if (m.type === 'link') {
          const href = String(m.attrs?.href ?? '');
          out = `[${out}](${href})`;
        }
      }

      return lead + out + trail;
    })
    .join('');
}

function serializeList(node: JSONContent, indent = 0): string {
  const items = node.content ?? [];
  const pad = '  '.repeat(indent);
  const lines: string[] = [];

  items.forEach((item, index) => {
    const marker =
      node.type === 'orderedList'
        ? `${index + 1}. `
        : node.type === 'taskList'
          ? `- [${item.attrs?.checked ? 'x' : ' '}] `
          : '- ';

    const children = item.content ?? [];
    children.forEach((child, cIdx) => {
      if (child.type === 'paragraph') {
        const text = serializeInline(child.content);
        lines.push(cIdx === 0 ? `${pad}${marker}${text}` : `${pad}  ${text}`);
      } else if (
        child.type === 'bulletList' ||
        child.type === 'orderedList' ||
        child.type === 'taskList'
      ) {
        lines.push(serializeList(child, indent + 1));
      } else {
        const rendered = serializeBlock(child);

        if (rendered) {
          lines.push(
            rendered
              .split('\n')
              .map(l => `${pad}  ${l}`)
              .join('\n'),
          );
        }
      }
    });
  });

  return lines.join('\n');
}

function serializeTable(node: JSONContent): string {
  const rows = node.content ?? [];
  if (rows.length === 0) return '';
  const matrix = rows.map(r =>
    (r.content ?? []).map(cell =>
      (cell.content ?? [])
        .map(p => serializeInline(p.content))
        .join(' ')
        .replace(/\|/g, '\\|'),
    ),
  );

  const colCount = Math.max(...matrix.map(r => r.length), 1);

  const padRow = (r: string[]) => {
    const copy = [...r];
    while (copy.length < colCount) copy.push('');

    return `| ${copy.join(' | ')} |`;
  };

  const header = padRow(matrix[0] ?? []);
  const sep = `| ${Array.from({length: colCount}, () => '---').join(' | ')} |`;
  const body = matrix.slice(1).map(padRow);

  return [header, sep, ...body].join('\n');
}

function serializeBlock(node: JSONContent): string {
  switch (node.type) {
    case 'frontmatter': {
      const yaml = String(node.attrs?.content ?? '');

      return `---\n${yaml}\n---`;
    }

    case 'htmlComment': {
      const text = String(node.attrs?.content ?? '').trim();

      return `<!-- ${text} -->`;
    }

    case 'rawHtml':
      return String(node.attrs?.content ?? '');

    case 'heading': {
      const level = Math.min(4, Math.max(1, Number(node.attrs?.level ?? 1)));

      return `${'#'.repeat(level)} ${serializeInline(node.content)}`;
    }

    case 'paragraph':
      return serializeInline(node.content);
    case 'horizontalRule':
      return '---';

    case 'image': {
      const alt = String(node.attrs?.alt ?? '');
      const src = String(node.attrs?.src ?? '');
      const title = node.attrs?.title ? ` "${String(node.attrs.title)}"` : '';

      return `![${alt}](${src}${title})`;
    }

    case 'codeBlock': {
      const lang = String(node.attrs?.language ?? '');
      const text = (node.content ?? []).map(c => c.text ?? '').join('');
      const fence = text.includes('```') ? '~~~~' : '```';

      return `${fence}${lang}\n${text}\n${fence}`;
    }

    case 'blockquote': {
      const inner = (node.content ?? [])
        .map(serializeBlock)
        .filter(Boolean)
        .join('\n\n');

      return inner
        .split('\n')
        .map(l => (l ? `> ${l}` : '>'))
        .join('\n');
    }

    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return serializeList(node, 0);
    case 'table':
      return serializeTable(node);
    default:
      return serializeInline(node.content);
  }
}

/** Serialize a Tiptap JSONContent document back to clean GFM Markdown. */
export function serializeDocToMarkdown(doc: JSONContent): string {
  const blocks = (doc.content ?? []).map(serializeBlock);

  // Drop trailing empty paragraphs so files don't grow blank lines, while preserving intentional single newline at EOF.
  while (blocks.length > 1 && blocks[blocks.length - 1] === '') {
    blocks.pop();
  }

  const joined = blocks.join('\n\n');

  return joined ? `${joined}\n` : '';
}
