import {existsSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {extname, isAbsolute, relative, resolve, sep} from 'node:path';

import type {
  ModRailHeaderAction,
  ModRailNav,
  ModRailNavItem,
} from '@n8n-werk/protocol/host-api/mods';

import {validateModRelPath} from './mod-bundle';

/** Maximum allowed size for a custom mod icon file (64 KB). */
export const MOD_ICON_MAX_BYTES = 64 * 1024;

const ICON_EXT_MIME: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/** Protocols or raw data URIs that a mod must never pass directly as an icon. */
const DISALLOWED_ICON_SCHEME =
  /^(?:data:|https?:|file:|javascript:|blob:|mono:)/i;

const LUCIDE_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;

interface IconCacheEntry {
  mtimeMs: number;
  size: number;
  mode: 'auto' | 'mono' | 'color';
  resolved: string | undefined;
}

const iconCache = new Map<string, IconCacheEntry>();
const MAX_ICON_CACHE = 512;

function isInsideDir(root: string, target: string): boolean {
  const rel = relative(root, target);

  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function parseIconSpec(raw: string): {
  relPath: string;
  mode: 'auto' | 'mono' | 'color';
  ext: string;
  mime: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed || DISALLOWED_ICON_SCHEME.test(trimmed)) return null;

  let pathPart = trimmed;
  let mode: 'auto' | 'mono' | 'color' = 'auto';
  const hashIdx = trimmed.indexOf('#');

  if (hashIdx !== -1) {
    const frag = trimmed.slice(hashIdx + 1).toLowerCase();
    pathPart = trimmed.slice(0, hashIdx);

    if (frag === 'mono') mode = 'mono';
    else if (frag === 'color') mode = 'color';
    else return null;
  }

  // Strip a leading "./" so "./assets/logo.svg" works the same as "assets/logo.svg".
  if (pathPart.startsWith('./')) pathPart = pathPart.slice(2);

  const ext = extname(pathPart).toLowerCase();
  const mime = ICON_EXT_MIME[ext];
  if (!mime) return null;

  const safeRel = validateModRelPath(pathPart);
  if (!safeRel) return null;

  return {relPath: safeRel, mode, ext, mime};
}

function isValidPng(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isValidWebp(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  );
}

function encodeIconBytes(
  bytes: Uint8Array,
  ext: string,
  mime: string,
  mode: 'auto' | 'mono' | 'color',
): string | undefined {
  if (bytes.length === 0 || bytes.length > MOD_ICON_MAX_BYTES) {
    return undefined;
  }

  if (ext === '.png') {
    if (!isValidPng(bytes)) return undefined;

    return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
  }

  if (ext === '.webp') {
    if (!isValidWebp(bytes)) return undefined;

    return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
  }

  if (ext === '.svg') {
    const text = Buffer.from(bytes).toString('utf8');
    if (!/<svg[\s>]/i.test(text)) return undefined;

    const isMono =
      mode === 'mono' || (mode === 'auto' && /currentColor/i.test(text));

    const b64 = Buffer.from(bytes).toString('base64');

    return isMono
      ? `mono:data:${mime};base64,${b64}`
      : `data:${mime};base64,${b64}`;
  }

  return undefined;
}

/**
 * Resolves a mod-supplied `icon` value into either a Lucide icon name (passed through)
 * or a validated, inlined data URI for a relative `.svg`, `.png`, or `.webp` file
 * inside the mod's folder. Returns `undefined` for unsafe, missing, or invalid paths so
 * the renderer falls back to its default icon.
 */
export function resolveModIcon(
  folderPath: string | undefined,
  rawIcon: string | undefined,
): string | undefined {
  if (!rawIcon) return undefined;
  const trimmed = rawIcon.trim();
  if (!trimmed) return undefined;

  if (DISALLOWED_ICON_SCHEME.test(trimmed)) return undefined;

  // Fast path: plain Lucide icon name (e.g. "shopping-bag", "bot", "code").
  if (LUCIDE_NAME_RE.test(trimmed)) return trimmed;

  const spec = parseIconSpec(trimmed);
  if (!spec || !folderPath) return undefined;

  const root = resolve(folderPath);
  const full = resolve(root, spec.relPath.split('/').join(sep));
  if (!isInsideDir(root, full)) return undefined;

  try {
    if (!existsSync(root) || !existsSync(full)) return undefined;

    const realRoot = realpathSync(root);
    const realFull = realpathSync(full);
    if (!isInsideDir(realRoot, realFull)) return undefined;

    const st = statSync(realFull);

    if (!st.isFile() || st.size === 0 || st.size > MOD_ICON_MAX_BYTES) {
      return undefined;
    }

    const cacheKey = `${realFull}#${spec.mode}`;
    const cached = iconCache.get(cacheKey);

    if (
      cached &&
      cached.mtimeMs === st.mtimeMs &&
      cached.size === st.size &&
      cached.mode === spec.mode
    ) {
      return cached.resolved;
    }

    const bytes = new Uint8Array(readFileSync(realFull));
    const resolved = encodeIconBytes(bytes, spec.ext, spec.mime, spec.mode);

    if (iconCache.size >= MAX_ICON_CACHE) iconCache.clear();
    iconCache.set(cacheKey, {
      mtimeMs: st.mtimeMs,
      size: st.size,
      mode: spec.mode,
      resolved,
    });

    return resolved;
  } catch {
    return undefined;
  }
}

/**
 * Resolves a mod `icon` value against an in-memory map of bundle files (used when
 * previewing a `.werkmod` archive before it is extracted to disk).
 */
export function resolveModIconFromFiles(
  files: ReadonlyMap<string, Uint8Array>,
  rawIcon: string | undefined,
): string | undefined {
  if (!rawIcon) return undefined;
  const trimmed = rawIcon.trim();
  if (!trimmed) return undefined;

  if (DISALLOWED_ICON_SCHEME.test(trimmed)) return undefined;
  if (LUCIDE_NAME_RE.test(trimmed)) return trimmed;

  const spec = parseIconSpec(trimmed);
  if (!spec) return undefined;

  const bytes = files.get(spec.relPath);
  if (!bytes) return undefined;

  return encodeIconBytes(bytes, spec.ext, spec.mime, spec.mode);
}

export function resolveModHeaderActionIcons(
  folderPath: string | undefined,
  actions: readonly ModRailHeaderAction[] | undefined,
): ModRailHeaderAction[] | undefined {
  if (!actions?.length) return actions ? [] : undefined;

  return actions.map(action => ({
    ...action,
    icon: resolveModIcon(folderPath, action.icon),
  }));
}

function resolveNavItemIcons(
  folderPath: string | undefined,
  item: ModRailNavItem,
): ModRailNavItem {
  return {
    ...item,
    icon: resolveModIcon(folderPath, item.icon),
    ...(item.children?.length
      ? {
          children: item.children.map(child =>
            resolveNavItemIcons(folderPath, child),
          ),
        }
      : {}),
  };
}

export function resolveModRailNavIcons(
  folderPath: string | undefined,
  nav: ModRailNav,
): ModRailNav {
  return {
    ...nav,
    ...(nav.headerActions?.length
      ? {
          headerActions: resolveModHeaderActionIcons(
            folderPath,
            nav.headerActions,
          ),
        }
      : {}),
    sections: nav.sections.map(section => ({
      ...section,
      items: section.items.map(item => resolveNavItemIcons(folderPath, item)),
    })),
  };
}
