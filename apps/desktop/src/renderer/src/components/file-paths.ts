import {fileUrlToPath, isWindowsDrivePath} from '../lib/paths';

/** "src/app.ts:42:7" or "src/app.ts#L42" names the file src/app.ts. */
export const stripLocation = (text: string): string =>
  text.replace(/(?::\d+){1,2}$|#L\d+(?:-L?\d+)?$/, '');

/** The 1-based line number in "src/app.ts:42", "src/app.ts:42:7", or "src/app.ts#L42-L50", if any. */
export function parseLocationLine(text: string): number | undefined {
  const match = /(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/.exec(text);
  const raw = match?.[1] ?? match?.[2];
  if (!raw) return undefined;
  const line = Number(raw);

  return line >= 1 ? line : undefined;
}

/**
 * Whether text could be a file path: one word with a slash or a file extension, and not a URL.
 * Only a guess; the file is looked up before it is shown as openable.
 */
export function looksLikePath(text: string): boolean {
  const path = stripLocation(text.trim());
  if (
    !path ||
    path.length > 1024 ||
    /[\s`'"<>|*?]/.test(path) ||
    /^[a-z][\w+.-]*:\/\//i.test(path)
  )
    return false;

  return (
    path.includes('/') ||
    path.includes('\\') ||
    /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(path)
  );
}

/**
 * Whether inline code is just a web address to open: one http(s) URL and nothing else. One on this computer
 * (localhost, 127.x, ::1) is a value to paste, such as an OAuth callback, so it stays code.
 */
export function openableUrl(text: string): boolean {
  if (!/^https?:\/\/\S+$/i.test(text)) return false;

  try {
    const host = new URL(text).hostname;

    return !(
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host.startsWith('127.')
    );
  } catch {
    return false;
  }
}

/** A local path from a link's href, or null for web and mail links. */
export function hrefPath(href: string | undefined): string | null {
  if (!href || href.startsWith('#')) return null;

  if (href.startsWith('file://')) {
    return fileUrlToPath(href);
  }

  // Treat Windows drive letters (C:\... or C:/...) as local paths rather than URI schemes.
  if (!isWindowsDrivePath(href) && /^[a-z][\w+.-]*:/i.test(href)) return null;

  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

/** The directory of a Markdown file, so relative images and links resolve beside it. */
export interface MarkdownBase {
  /** Workspace folder name (mount name), when known. */
  folder?: string;
  /** Directory of the Markdown file relative to `folder`, e.g. `.n8n-loop/evidence/run` or `""`. */
  dir: string;
  /** Changes when the thread or file reloads, so cached workspace images refresh. */
  cacheKey?: string;
}

/** The parent directory of a POSIX-style relative path, or "" for a top-level file. */
export function parentDir(path: string): string {
  const cut = path.lastIndexOf('/');

  return cut < 0 ? '' : path.slice(0, cut);
}

const LOCATION_SUFFIX = /((?::\d+){1,2}|#L\d+(?:-L?\d+)?)$/;

/** Normalizes POSIX path segments; returns null if `..` escapes above the root. */
function normalizePosix(path: string): string | null {
  const out: string[] = [];

  for (const part of path.split(/[\\/]/)) {
    if (!part || part === '.') continue;

    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else {
      out.push(part);
    }
  }

  return out.join('/');
}

/**
 * Resolves a local Markdown path (from `hrefPath`) into candidate workspace paths to look up in order.
 * Relative paths resolve against `base.dir` first, with a folder-root fallback for repo-root-relative links.
 */
export function resolveMarkdownPaths(
  rawPath: string,
  base?: MarkdownBase,
): string[] {
  const trimmed = rawPath.trim();
  if (!trimmed) return [];

  const loc = LOCATION_SUFFIX.exec(trimmed)?.[1] ?? '';
  const withoutLoc = loc ? trimmed.slice(0, -loc.length) : trimmed;
  // Drop query strings (?raw=1) and non-line fragments (#section) before looking up on disk.
  const clean = withoutLoc.replace(/[?#].*$/, '');
  if (!clean) return [];

  if (!base) return [clean + loc];

  const qualify = (rel: string) =>
    base.folder ? `${base.folder}/${rel}` : rel;

  const candidates: string[] = [];

  const push = (p: string) => {
    const withLoc = p + loc;
    if (!candidates.includes(withLoc)) candidates.push(withLoc);
  };

  if (isWindowsDrivePath(clean) || clean.startsWith('\\\\')) {
    push(clean);

    return candidates;
  }

  if (clean.startsWith('/')) {
    // In Markdown, a leading slash usually means repo-root-relative (/docs/logo.png); keep the raw path as a fallback
    // for genuine absolute workspace paths (/Users/..., /workspace/...).
    const stripped = normalizePosix(clean.replace(/^\/+/, ''));
    if (stripped) push(qualify(stripped));
    push(clean);

    return candidates;
  }

  const joined = base.dir ? `${base.dir}/${clean}` : clean;
  const resolved = normalizePosix(joined);
  if (resolved) push(qualify(resolved));

  // If the link wasn't explicitly ./ or ../, also allow folder-root-relative paths (e.g. apps/desktop/src/app.tsx).
  if (base.dir && !clean.startsWith('./') && !clean.startsWith('../')) {
    const rootRel = normalizePosix(clean);
    if (rootRel) push(qualify(rootRel));
  }

  return candidates;
}

/** Splits a raw file path (possibly with a :line or #L suffix) into directory prefix, display name, and location. */
export function splitFilePath(raw: string): {
  clean: string;
  loc: string;
  dir: string;
  name: string;
  isDir: boolean;
} {
  const trimmed = raw.trim();
  const clean = stripLocation(trimmed);
  const loc = trimmed.slice(clean.length);
  const isDir = /[\\/]$/.test(clean) && clean.length > 1;
  const withoutTrailing = isDir ? clean.replace(/[\\/]+$/, '') : clean;
  const cut = Math.max(
    withoutTrailing.lastIndexOf('/'),
    withoutTrailing.lastIndexOf('\\'),
  );

  const dir = cut >= 0 ? withoutTrailing.slice(0, cut + 1) : '';
  const name = cut >= 0 ? withoutTrailing.slice(cut + 1) : withoutTrailing;

  return {clean, loc, dir, name, isDir};
}

/**
 * Shortest disambiguated display label for each path in a message.
 * Unique filenames show just the basename (e.g. `app.tsx`); duplicate basenames
 * (e.g. `apps/desktop/package.json` and `packages/core/package.json`) include
 * the fewest trailing parent folders needed to tell them apart.
 */
export function shortFileLabels(paths: Iterable<string>): Map<string, string> {
  const canonicalParts = new Map<string, string[]>();
  const aliases = new Map<string, string[]>();

  for (const raw of paths) {
    const {clean} = splitFilePath(raw);
    if (!clean) continue;
    const parts = clean
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .filter(Boolean);

    if (parts.length === 0) continue;

    const canonical = parts.join('/');
    if (!canonicalParts.has(canonical)) canonicalParts.set(canonical, parts);

    const group = aliases.get(canonical);

    if (group) {
      if (!group.includes(clean)) group.push(clean);
    } else {
      aliases.set(canonical, [clean]);
    }
  }

  const byBase = new Map<string, string[]>();

  for (const [canonical, parts] of canonicalParts) {
    const key = parts[parts.length - 1] ?? canonical;
    const group = byBase.get(key);
    if (group) group.push(canonical);
    else byBase.set(key, [canonical]);
  }

  const canonicalLabels = new Map<string, string>();

  for (const group of byBase.values()) {
    if (group.length === 1) {
      const canonical = group[0];
      const parts = canonical ? canonicalParts.get(canonical) : undefined;

      if (canonical && parts) {
        canonicalLabels.set(canonical, parts[parts.length - 1] ?? canonical);
      }

      continue;
    }

    disambiguateGroup(group, canonicalParts, canonicalLabels);
  }

  const labels = new Map<string, string>();

  for (const [canonical, cleans] of aliases) {
    const label = canonicalLabels.get(canonical);
    if (!label) continue;
    for (const clean of cleans) labels.set(clean, label);
  }

  return labels;
}

function disambiguateGroup(
  group: string[],
  entries: Map<string, string[]>,
  labels: Map<string, string>,
): void {
  let depth = 2;
  let remaining = group;

  while (remaining.length > 0) {
    const buckets = new Map<string, string[]>();

    for (const clean of remaining) {
      const parts = entries.get(clean);
      if (!parts) continue;

      const suffix = parts.slice(-Math.min(depth, parts.length)).join('/');

      const bucket = buckets.get(suffix);
      if (bucket) bucket.push(clean);
      else buckets.set(suffix, [clean]);
    }

    const next: string[] = [];

    for (const [suffix, bucket] of buckets) {
      if (
        bucket.length === 1 ||
        bucket.every(c => (entries.get(c)?.length ?? 0) <= depth)
      ) {
        for (const clean of bucket) {
          labels.set(clean, suffix);
        }
      } else {
        next.push(...bucket);
      }
    }

    remaining = next;
    depth += 1;
  }
}

/** Inline backtick spans in Markdown that look like file paths (skipping fenced code blocks). */
export function extractInlinePaths(markdown: string): string[] {
  const withoutFences = markdown.replace(
    /(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[^\n]*(?=\n|$)|$)/g,
    '',
  );

  const out: string[] = [];

  for (const match of withoutFences.matchAll(/`([^`\n]+)`/g)) {
    const candidate = match[1]?.trim();
    if (candidate && looksLikePath(candidate)) out.push(candidate);
  }

  return out;
}

/** Label for revealing a file or folder in the platform's file manager. */
export function revealLabel(platform?: string): string {
  if (platform === 'darwin') return 'Reveal in Finder';
  if (platform === 'win32') return 'Show in Explorer';

  return 'Show in folder';
}
