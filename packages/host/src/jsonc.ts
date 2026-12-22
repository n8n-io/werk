/**
 * JSON with comments and trailing commas (JSONC), used for reading external config and terminal profile files.
 * In a file of its own with no imports: the desktop's main process reads terminal profiles with it, and must not load
 * the agent runtime that the rest of the import code brings along.
 */
export function parseJsonc(text: string): unknown {
  let out = '';
  let i = 0;

  while (i < text.length) {
    const c = text[i]!;

    if (c === '"') {
      const start = i++;
      while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      out += text.slice(start, ++i);
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else if (c === ',' && /^\s*[}\]]/.test(text.slice(i + 1))) {
      i++;
    } else {
      out += c;
      i++;
    }
  }

  return JSON.parse(out);
}
