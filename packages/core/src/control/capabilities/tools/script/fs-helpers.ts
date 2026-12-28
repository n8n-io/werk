import {safeSlice} from '../../../../shared/text.ts';

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
  context?: string;
}

export interface ReadOptions {
  lineNumbers?: boolean;
  offset?: number;
  limit?: number;
  optional?: boolean;
}

export interface SearchOptions {
  glob?: string;
  ignoreCase?: boolean;
  literal?: boolean;
  maxResults?: number;
  filesOnly?: boolean;
  contextLines?: number;
  optional?: boolean;
}

export type LineRange =
  | readonly [number, number]
  | {start: number; end: number};

export const MAX_SEARCH_CONTEXT = 10;
export const DEFAULT_CONTEXT_MAX_RESULTS = 30;
const MAX_CONTEXT_LINE_CHARS = 180;

/** Detects missing-path errors across Node fs and ripgrep on macOS, Linux, and Windows. */
export function isMissingPathError(err: unknown): boolean {
  if (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    err.code === 'ENOENT'
  ) {
    return true;
  }

  const msg = err instanceof Error ? err.message : String(err);

  if (
    /\b(?:command not found|env:\s+[^:\n]+:\s*No such file or directory)\b/i.test(
      msg,
    )
  ) {
    return false;
  }

  return /ENOENT|no such file or directory|does not exist|cannot find the (?:file|path)|os error (?:2|3)\b/i.test(
    msg,
  );
}

export function formatRipgrepError(
  stderr: string,
  exitCode: number | null,
  literal?: boolean,
): string {
  const base = stderr.trim() || `ripgrep exited with code ${exitCode}`;

  if (!literal && /regex parse error/i.test(base)) {
    return `${base}\nHint: pass {literal: true} to search for a plain string instead of a regular expression.`;
  }

  return base;
}

function trimContextLine(text: string): string {
  return text.length > MAX_CONTEXT_LINE_CHARS
    ? `${safeSlice(text, 0, MAX_CONTEXT_LINE_CHARS)}…`
    : text;
}

function decodeRgText(field?: {text?: string; bytes?: string}): string {
  if (field?.text !== undefined) return field.text;

  if (field?.bytes !== undefined) {
    return Buffer.from(field.bytes, 'base64').toString('utf8');
  }

  return '';
}

/** Parses `rg --json -C N` output into SearchMatch entries with compact numbered context strings. */
export function parseRipgrepJsonContext(
  stdout: string,
  multi: boolean,
  mountName: string,
  contextLines = MAX_SEARCH_CONTEXT,
): SearchMatch[] {
  interface FileBucket {
    lines: Map<number, string>;
    matches: Array<{line: number; text: string}>;
  }

  const byFile = new Map<string, FileBucket>();
  const fileOrder: string[] = [];

  const bucketFor = (filePath: string): FileBucket => {
    let bucket = byFile.get(filePath);

    if (!bucket) {
      bucket = {lines: new Map(), matches: []};
      byFile.set(filePath, bucket);
      fileOrder.push(filePath);
    }

    return bucket;
  };

  for (const raw of stdout.split('\n')) {
    if (!raw.trim()) continue;
    let msg: {
      type?: string;
      data?: {
        path?: {text?: string; bytes?: string};
        lines?: {text?: string; bytes?: string};
        line_number?: number;
      };
    };

    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      continue;
    }

    if (msg.type !== 'match' && msg.type !== 'context') continue;

    const rel = decodeRgText(msg.data?.path).replace(/^\.[\\/]/, '');
    const filePath = multi && mountName ? `${mountName}/${rel}` : rel;
    const text = decodeRgText(msg.data?.lines).replace(/\r?\n$/, '');
    const line = msg.data?.line_number ?? 0;
    if (line <= 0) continue;

    const bucket = bucketFor(filePath);
    bucket.lines.set(line, text);

    if (msg.type === 'match') {
      bucket.matches.push({line, text});
    }
  }

  const results: SearchMatch[] = [];
  const radius = Math.max(0, Math.floor(contextLines));

  for (const filePath of fileOrder) {
    const bucket = byFile.get(filePath)!;

    for (const m of bucket.matches) {
      const windowLines: string[] = [];

      for (let ln = m.line - radius; ln <= m.line + radius; ln++) {
        const lineText = bucket.lines.get(ln);
        if (lineText === undefined) continue;
        const prefix = ln === m.line ? '>' : '';
        windowLines.push(`${prefix}${ln}|${trimContextLine(lineText)}`);
      }

      results.push({
        path: filePath,
        line: m.line,
        text: m.text,
        context: windowLines.join('\n'),
      });
    }
  }

  return results;
}

export function selectLines(text: string, opts?: ReadOptions): string {
  const lineNumbers = opts?.lineNumbers ?? false;
  const start = Math.max(1, opts?.offset ?? 1);
  if (!lineNumbers && start === 1 && opts?.limit === undefined) return text;

  const all = text.split('\n');
  const end =
    opts?.limit !== undefined
      ? start - 1 + Math.max(0, opts.limit)
      : all.length;

  const lines = all.slice(start - 1, end);

  return lineNumbers
    ? lines.map((line, i) => `${start + i}|${line}`).join('\n')
    : lines.join('\n');
}

export function sliceLineRanges(
  text: string,
  ranges: ReadonlyArray<LineRange>,
  lineNumbers = true,
): Array<{start: number; end: number; text: string}> {
  const allLines = text.split('\n');

  return ranges.map((r, idx) => {
    let rawStart: unknown;
    let rawEnd: unknown;

    if (Array.isArray(r) && r.length >= 2) {
      rawStart = r[0];
      rawEnd = r[1];
    } else if (
      typeof r === 'object' &&
      r !== null &&
      'start' in r &&
      'end' in r
    ) {
      rawStart = r.start;
      rawEnd = r.end;
    } else {
      throw new Error(
        `fs.readRanges range[${idx}] must be [start, end] or {start, end}.`,
      );
    }

    if (
      typeof rawStart !== 'number' ||
      typeof rawEnd !== 'number' ||
      !Number.isFinite(rawStart) ||
      !Number.isFinite(rawEnd)
    ) {
      throw new Error(
        `fs.readRanges range[${idx}] start and end must be finite numbers.`,
      );
    }

    const start = Math.max(1, Math.floor(rawStart));
    const reqEnd = Math.floor(rawEnd);

    if (reqEnd < start) {
      throw new Error(
        `fs.readRanges range[${idx}] has end (${reqEnd}) < start (${start}).`,
      );
    }

    if (start > allLines.length) {
      return {start, end: start - 1, text: ''};
    }

    const end = Math.min(allLines.length, reqEnd);
    const slice = allLines.slice(start - 1, end);

    return {
      start,
      end,
      text: lineNumbers
        ? slice.map((l, i) => `${start + i}|${l}`).join('\n')
        : slice.join('\n'),
    };
  });
}
