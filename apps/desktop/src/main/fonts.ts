import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

import type {InstalledFont} from '@n8n-werk/protocol/host-api/types';

const execFileAsync = promisify(execFile);

const EXEC_OPTS = {
  timeout: 5_000,
  maxBuffer: 4 * 1024 * 1024,
  windowsHide: true,
};

const CACHE_TTL_MS = 60_000;

let cached: {fonts: InstalledFont[]; at: number} | null = null;
let inflight: Promise<InstalledFont[]> | null = null;

/** Common monospace family substrings used when the OS API does not report fixed-pitch traits. */
const MONO_HINT =
  /\b(mono|code|console|terminal|courier|menlo|monaco|consolas|iosevka|hack|inconsolata|meslo|fantasque|hasklig|victor|hermit|profont|terminus|0xproto|pragmata)\b/i;

function normalize(entries: InstalledFont[]): InstalledFont[] {
  const byFamily = new Map<string, boolean>();

  for (const entry of entries) {
    const family = entry.family.trim();
    if (!family || family.startsWith('.')) continue;
    const prev = byFamily.get(family) ?? false;
    byFamily.set(family, prev || entry.monospace);
  }

  return Array.from(byFamily, ([family, monospace]) => ({
    family,
    monospace,
  })).sort((a, b) =>
    a.family.localeCompare(b.family, undefined, {sensitivity: 'base'}),
  );
}

async function listMacFonts(): Promise<InstalledFont[]> {
  const script = [
    'ObjC.import("AppKit");',
    'var fm = $.NSFontManager.sharedFontManager;',
    'var all = fm.availableFontFamilies;',
    'var fixed = fm.availableFontNamesWithTraits($.NSFixedPitchFontMask);',
    'var mono = Object.create(null);',
    'for (var i = 0; i < fixed.count; i++) {',
    '  var font = $.NSFont.fontWithNameSize(fixed.objectAtIndex(i), 12);',
    '  if (font && font.familyName) mono[ObjC.unwrap(font.familyName)] = true;',
    '}',
    'var out = [];',
    'for (var j = 0; j < all.count; j++) {',
    '  var name = ObjC.unwrap(all.objectAtIndex(j));',
    '  out.push({family: name, monospace: !!mono[name]});',
    '}',
    'JSON.stringify(out);',
  ].join(' ');

  const {stdout} = await execFileAsync(
    'osascript',
    ['-l', 'JavaScript', '-e', script],
    EXEC_OPTS,
  );

  const parsed = JSON.parse(stdout) as unknown;
  if (!Array.isArray(parsed)) return [];

  return normalize(
    parsed.filter(
      (item): item is InstalledFont =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as InstalledFont).family === 'string' &&
        typeof (item as InstalledFont).monospace === 'boolean',
    ),
  );
}

async function listLinuxFonts(): Promise<InstalledFont[]> {
  const {stdout} = await execFileAsync(
    'fc-list',
    ['--format=%{family}|%{spacing}\n'],
    EXEC_OPTS,
  );

  const entries: InstalledFont[] = [];

  for (const line of stdout.split('\n')) {
    const sep = line.lastIndexOf('|');
    if (sep === -1) continue;
    const families = line.slice(0, sep);
    const spacing = Number.parseInt(line.slice(sep + 1).trim(), 10);
    // fontconfig spacing: 100 = mono, 110 = charcell
    const monospace = spacing === 100 || spacing === 110;

    for (const raw of families.split(',')) {
      const family = raw.trim();
      if (family)
        entries.push({family, monospace: monospace || MONO_HINT.test(family)});
    }
  }

  return normalize(entries);
}

async function listWindowsFonts(): Promise<InstalledFont[]> {
  const script =
    'Add-Type -AssemblyName System.Drawing; ' +
    '[System.Drawing.Text.InstalledFontCollection]::new().Families.Name | ConvertTo-Json -Compress';

  const {stdout} = await execFileAsync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    EXEC_OPTS,
  );

  const parsed = JSON.parse(stdout) as unknown;
  const names = Array.isArray(parsed)
    ? parsed.filter((x): x is string => typeof x === 'string')
    : typeof parsed === 'string'
      ? [parsed]
      : [];

  return normalize(
    names.map(family => ({family, monospace: MONO_HINT.test(family)})),
  );
}

async function querySystemFonts(): Promise<InstalledFont[]> {
  try {
    if (process.platform === 'darwin') return await listMacFonts();
    if (process.platform === 'linux') return await listLinuxFonts();
    if (process.platform === 'win32') return await listWindowsFonts();
  } catch {
    return [];
  }

  return [];
}

/**
 * Lists font families installed on this machine, with monospace families flagged. Cached briefly so reopening
 * Settings doesn't re-query the OS every click, while newly installed fonts still appear without a restart.
 */
export async function listInstalledFonts(): Promise<InstalledFont[]> {
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.fonts;
  }

  if (!inflight) {
    inflight = querySystemFonts()
      .then(fonts => {
        if (fonts.length > 0) cached = {fonts, at: Date.now()};

        return fonts;
      })
      .finally(() => {
        inflight = null;
      });
  }

  return inflight;
}
