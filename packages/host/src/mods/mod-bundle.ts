import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';

import {ModManifest, type ModFile} from '@n8n-werk/protocol/host-api/mods';
import {unzipSync, zipSync} from 'fflate';

const MAX_FILES = 200;
const MAX_SINGLE_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const CACHE_PREFIX = '.n8n-loop-mod-cache-';

export interface ModBundleExportResult {
  filename: string;
  dataBase64: string;
  fileCount: number;
  byteLength: number;
  warnings: string[];
}

export interface ModBundleInspectResult {
  manifest: ModManifest;
  files: ModFile[];
  fileCount: number;
  warnings: string[];
  alreadyInstalled: boolean;
}

const PORTABILITY_RULES: Array<{pattern: RegExp; message: string}> = [
  {
    pattern: new RegExp(
      '(?:/Users/|/home/|[A-Z]:\\\\Users\\\\)[A-Za-z0-9._-]+',
    ),
    message:
      'Contains an absolute user home path; use ctx.folderPath or os.homedir() instead.',
  },
  {
    pattern: new RegExp('/usr/bin/security\\b'),
    message:
      'Calls macOS-only /usr/bin/security; use mod.json secrets or ctx.mcp instead.',
  },
  {
    pattern: new RegExp('/usr/bin/open\\b'),
    message:
      'Calls macOS-only /usr/bin/open; use ctx.ui.openExternal(url) for cross-platform URL opening.',
  },
];

/** Scans text files in a mod for common portability issues before sharing. */
export function lintModPortability(
  files: ReadonlyArray<{name: string; content: string}>,
  manifest: ModManifest,
): string[] {
  const warnings = new Set<string>();

  for (const file of files) {
    if (!/.(?:ts|mts|js|mjs|cjs|html|css|json)$/i.test(file.name)) continue;

    for (const rule of PORTABILITY_RULES) {
      if (rule.pattern.test(file.content)) {
        warnings.add(`${file.name}: ${rule.message}`);
      }
    }
  }

  const mcpKeys = Object.keys(manifest.mcp ?? {}).filter(k => k !== '*');

  if (mcpKeys.length > 0 && !manifest.mcpSlots?.length) {
    warnings.add(
      `mod.json declares static MCP server(s) (${mcpKeys.join(', ')}); consider adding "mcpSlots" so recipients can map their own servers.`,
    );
  }

  return [...warnings];
}

function shouldSkipEntry(name: string): boolean {
  return (
    name === 'node_modules' ||
    name === '.DS_Store' ||
    name.startsWith('.') ||
    name.startsWith(CACHE_PREFIX)
  );
}

function collectModFiles(
  rootDir: string,
  currentDir: string,
  out: Array<{relPath: string; bytes: Uint8Array}>,
  totals: {bytes: number},
): void {
  const entries = readdirSync(currentDir, {withFileTypes: true});

  for (const entry of entries) {
    if (shouldSkipEntry(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;

    const full = join(currentDir, entry.name);

    if (entry.isDirectory()) {
      collectModFiles(rootDir, full, out, totals);
      continue;
    }

    if (!entry.isFile()) continue;

    const st = statSync(full);

    if (st.size > MAX_SINGLE_FILE_BYTES) {
      throw new Error(
        `File "${relative(rootDir, full)}" exceeds the 5 MB bundle limit.`,
      );
    }

    totals.bytes += st.size;

    if (totals.bytes > MAX_TOTAL_BYTES) {
      throw new Error('Mod bundle exceeds the 20 MB total size limit.');
    }

    if (out.length >= MAX_FILES) {
      throw new Error(`Mod bundle exceeds the ${MAX_FILES}-file limit.`);
    }

    const relPath = relative(rootDir, full).split(sep).join('/');
    out.push({relPath, bytes: new Uint8Array(readFileSync(full))});
  }
}

/** Packages a mod folder into a portable `.werkmod` zip archive (base64-encoded). */
export function exportModBundle(
  folderPath: string,
  manifest: ModManifest,
): ModBundleExportResult {
  const collected: Array<{relPath: string; bytes: Uint8Array}> = [];
  collectModFiles(folderPath, folderPath, collected, {bytes: 0});

  const zipInput: Record<string, Uint8Array> = {};
  const textFiles: Array<{name: string; content: string}> = [];

  for (const item of collected) {
    zipInput[`${manifest.id}/${item.relPath}`] = item.bytes;

    if (/.(?:ts|mts|js|mjs|cjs|html|css|json)$/i.test(item.relPath)) {
      textFiles.push({
        name: item.relPath,
        content: Buffer.from(item.bytes).toString('utf8'),
      });
    }
  }

  const zipped = zipSync(zipInput, {level: 6});
  const warnings = lintModPortability(textFiles, manifest);

  return {
    filename: `${manifest.id}.werkmod`,
    dataBase64: Buffer.from(zipped).toString('base64'),
    fileCount: collected.length,
    byteLength: zipped.byteLength,
    warnings,
  };
}

function normalizeArchiveEntries(
  raw: Record<string, Uint8Array>,
): Array<{relPath: string; bytes: Uint8Array}> {
  const rawNames = Object.keys(raw).filter(
    name =>
      !name.endsWith('/') &&
      !name.startsWith('__MACOSX/') &&
      !name.split('/').some(seg => shouldSkipEntry(seg)),
  );

  if (rawNames.length === 0) {
    throw new Error('Mod archive is empty.');
  }

  if (rawNames.length > MAX_FILES) {
    throw new Error(`Mod archive contains more than ${MAX_FILES} files.`);
  }

  // Strip a single shared top-level folder (e.g. "my-mod/mod.json" -> "mod.json").
  const firstSegments = new Set(rawNames.map(n => n.split('/')[0]));
  const stripPrefix =
    firstSegments.size === 1 && rawNames.every(n => n.includes('/'))
      ? `${[...firstSegments][0]}/`
      : '';

  let totalBytes = 0;
  const entries: Array<{relPath: string; bytes: Uint8Array}> = [];

  for (const name of rawNames) {
    const relPath = stripPrefix ? name.slice(stripPrefix.length) : name;

    if (
      !relPath ||
      relPath.startsWith('/') ||
      relPath.includes('\\') ||
      relPath.split('/').some(seg => seg === '..' || seg === '.' || !seg)
    ) {
      throw new Error(`Unsafe file path in mod archive: "${name}".`);
    }

    const bytes = raw[name]!;

    if (bytes.byteLength > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`File "${relPath}" exceeds the 5 MB limit.`);
    }

    totalBytes += bytes.byteLength;

    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error('Mod archive exceeds the 20 MB uncompressed limit.');
    }

    entries.push({relPath, bytes});
  }

  return entries;
}

/** Inspects a `.werkmod` / `.zip` archive without writing anything to disk. */
export function inspectModBundle(
  dataBase64: string,
  userDir: string,
): ModBundleInspectResult {
  const rawBytes = new Uint8Array(Buffer.from(dataBase64, 'base64'));
  const unzipped = unzipSync(rawBytes);
  const entries = normalizeArchiveEntries(unzipped);

  const manifestEntry = entries.find(e => e.relPath === 'mod.json');

  if (!manifestEntry) {
    throw new Error('Mod archive does not contain a mod.json manifest.');
  }

  let parsedJson: unknown;

  try {
    parsedJson = JSON.parse(Buffer.from(manifestEntry.bytes).toString('utf8'));
  } catch {
    throw new Error('mod.json in archive is not valid JSON.');
  }

  const parsed = ModManifest.safeParse(parsedJson);

  if (!parsed.success) {
    throw new Error(
      `Invalid mod.json: ${parsed.error.issues[0]?.message ?? 'schema error'}`,
    );
  }

  const previewFiles: ModFile[] = [];

  for (const e of entries) {
    if (
      previewFiles.length < 30 &&
      /.(?:ts|mts|js|mjs|cjs|html|css|json|md)$/i.test(e.relPath) &&
      e.bytes.byteLength <= 200_000
    ) {
      previewFiles.push({
        name: e.relPath,
        content: Buffer.from(e.bytes).toString('utf8'),
      });
    }
  }

  const warnings = lintModPortability(previewFiles, parsed.data);
  const alreadyInstalled = existsSync(join(userDir, parsed.data.id));

  return {
    manifest: parsed.data,
    files: previewFiles,
    fileCount: entries.length,
    warnings,
    alreadyInstalled,
  };
}

/** Extracts and installs a validated `.werkmod` / `.zip` archive into `userDir`. */
export function installModBundle(
  dataBase64: string,
  userDir: string,
  opts?: {overwrite?: boolean},
): {id: string; folderPath: string; warnings: string[]} {
  const rawBytes = new Uint8Array(Buffer.from(dataBase64, 'base64'));
  const unzipped = unzipSync(rawBytes);
  const entries = normalizeArchiveEntries(unzipped);
  const manifestEntry = entries.find(e => e.relPath === 'mod.json');

  if (!manifestEntry) {
    throw new Error('Mod archive does not contain a mod.json manifest.');
  }

  const parsed = ModManifest.safeParse(
    JSON.parse(Buffer.from(manifestEntry.bytes).toString('utf8')),
  );

  if (!parsed.success) {
    throw new Error(
      `Invalid mod.json: ${parsed.error.issues[0]?.message ?? 'schema error'}`,
    );
  }

  const targetDir = resolve(userDir, parsed.data.id);

  if (existsSync(targetDir)) {
    if (!opts?.overwrite) {
      throw new Error(
        `Mod "${parsed.data.id}" is already installed. Pass overwrite: true to replace it.`,
      );
    }

    rmSync(targetDir, {recursive: true, force: true});
  }

  mkdirSync(targetDir, {recursive: true});

  for (const entry of entries) {
    const dest = resolve(targetDir, entry.relPath);

    if (!dest.startsWith(`${targetDir}${sep}`)) {
      throw new Error(
        `Refusing to extract outside mod folder: "${entry.relPath}".`,
      );
    }

    mkdirSync(dirname(dest), {recursive: true});
    writeFileSync(dest, entry.bytes);
  }

  const textFiles = entries
    .filter(
      e =>
        /.(?:ts|mts|js|mjs|cjs|html|css|json)$/i.test(e.relPath) &&
        e.bytes.byteLength <= 200_000,
    )
    .map(e => ({
      name: e.relPath,
      content: Buffer.from(e.bytes).toString('utf8'),
    }));

  return {
    id: parsed.data.id,
    folderPath: targetDir,
    warnings: lintModPortability(textFiles, parsed.data),
  };
}
