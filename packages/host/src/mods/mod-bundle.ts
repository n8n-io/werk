import {randomUUID} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';

import {ModManifest, type ModFile} from '@n8n-werk/protocol/host-api/mods';
import {Unzip, UnzipInflate, zipSync} from 'fflate';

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

export interface ExistingModLocation {
  scope: 'user' | 'workspace';
  folderPath: string;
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

/**
 * Streaming bounded unzip: enforces file-count, per-file uncompressed size, and total
 * uncompressed size limits as chunks decompress, preventing zip-bomb memory exhaustion.
 */
function unzipBounded(rawBytes: Uint8Array): Record<string, Uint8Array> {
  if (rawBytes.byteLength > MAX_TOTAL_BYTES) {
    throw new Error('Mod archive exceeds the 20 MB size limit.');
  }

  const out: Record<string, Uint8Array> = {};
  let fileCount = 0;
  let totalBytes = 0;
  let declaredTotal = 0;
  let abortError: Error | null = null;

  const uz = new Unzip(file => {
    if (abortError) return;
    if (file.name.endsWith('/')) return;

    if (
      file.name.startsWith('__MACOSX/') ||
      file.name.split('/').some(seg => shouldSkipEntry(seg))
    ) {
      return;
    }

    fileCount++;

    if (fileCount > MAX_FILES) {
      abortError = new Error(
        `Mod archive contains more than ${MAX_FILES} files.`,
      );

      return;
    }

    // Reject oversized entries from ZIP headers before starting decompression.
    if (typeof file.originalSize === 'number') {
      if (file.originalSize > MAX_SINGLE_FILE_BYTES) {
        abortError = new Error(`File "${file.name}" exceeds the 5 MB limit.`);

        return;
      }

      declaredTotal += file.originalSize;

      if (declaredTotal > MAX_TOTAL_BYTES) {
        abortError = new Error(
          'Mod archive exceeds the 20 MB uncompressed limit.',
        );

        return;
      }
    }

    const chunks: Uint8Array[] = [];
    let fileBytes = 0;

    file.ondata = (err, data, final) => {
      if (abortError) return;

      if (err) {
        abortError = err;

        return;
      }

      if (data && data.byteLength > 0) {
        fileBytes += data.byteLength;
        totalBytes += data.byteLength;

        if (fileBytes > MAX_SINGLE_FILE_BYTES) {
          abortError = new Error(`File "${file.name}" exceeds the 5 MB limit.`);

          return;
        }

        if (totalBytes > MAX_TOTAL_BYTES) {
          abortError = new Error(
            'Mod archive exceeds the 20 MB uncompressed limit.',
          );

          return;
        }

        chunks.push(data);
      }

      if (final) {
        const merged = new Uint8Array(fileBytes);
        let offset = 0;

        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }

        out[file.name] = merged;
      }
    };

    file.start();
  });

  uz.register(UnzipInflate);

  // Feed in 64 KB chunks so any mid-stream size limit aborts before decompressing the rest.
  const CHUNK_SIZE = 64 * 1024;

  for (let off = 0; off < rawBytes.byteLength; off += CHUNK_SIZE) {
    const end = Math.min(off + CHUNK_SIZE, rawBytes.byteLength);
    uz.push(rawBytes.subarray(off, end), end === rawBytes.byteLength);
    if (abortError) throw abortError;
  }

  if (rawBytes.byteLength === 0) {
    uz.push(rawBytes, true);
  }

  if (abortError) throw abortError;

  return out;
}

function normalizeArchiveEntries(
  raw: Record<string, Uint8Array>,
): Array<{relPath: string; bytes: Uint8Array}> {
  const rawNames = Object.keys(raw);

  if (rawNames.length === 0) {
    throw new Error('Mod archive is empty.');
  }

  // Strip a single shared top-level folder (e.g. "my-mod/mod.json" -> "mod.json").
  const firstSegments = new Set(rawNames.map(n => n.split('/')[0]));
  const stripPrefix =
    firstSegments.size === 1 && rawNames.every(n => n.includes('/'))
      ? `${[...firstSegments][0]}/`
      : '';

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

    entries.push({relPath, bytes: raw[name]!});
  }

  return entries;
}

function assertNoCrossScopeCollision(
  modId: string,
  userDir: string,
  existingMods?: ReadonlyMap<string, ExistingModLocation>,
): void {
  const existing = existingMods?.get(modId);
  if (!existing) return;

  const expectedDir = resolve(userDir, modId);

  if (resolve(existing.folderPath) !== expectedDir) {
    throw new Error(
      `Cannot install mod "${modId}": a ${existing.scope} mod with the same id already exists at "${existing.folderPath}".`,
    );
  }
}

/** Inspects a `.werkmod` / `.zip` archive without writing anything to disk. */
export function inspectModBundle(
  dataBase64: string,
  userDir: string,
  existingMods?: ReadonlyMap<string, ExistingModLocation>,
): ModBundleInspectResult {
  const rawBytes = new Uint8Array(Buffer.from(dataBase64, 'base64'));
  const unzipped = unzipBounded(rawBytes);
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

  assertNoCrossScopeCollision(parsed.data.id, userDir, existingMods);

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
  const alreadyInstalled =
    existsSync(join(userDir, parsed.data.id)) ||
    Boolean(existingMods?.has(parsed.data.id));

  return {
    manifest: parsed.data,
    files: previewFiles,
    fileCount: entries.length,
    warnings,
    alreadyInstalled,
  };
}

/** Extracts and atomically installs a validated `.werkmod` / `.zip` archive into `userDir`. */
export function installModBundle(
  dataBase64: string,
  userDir: string,
  opts?: {
    overwrite?: boolean;
    existingMods?: ReadonlyMap<string, ExistingModLocation>;
  },
): {id: string; folderPath: string; warnings: string[]; replaced: boolean} {
  const rawBytes = new Uint8Array(Buffer.from(dataBase64, 'base64'));
  const unzipped = unzipBounded(rawBytes);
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

  assertNoCrossScopeCollision(parsed.data.id, userDir, opts?.existingMods);

  mkdirSync(userDir, {recursive: true});
  const targetDir = resolve(userDir, parsed.data.id);
  const targetExists = existsSync(targetDir);

  if (targetExists && !opts?.overwrite) {
    throw new Error(
      `Mod "${parsed.data.id}" is already installed. Pass overwrite: true to replace it.`,
    );
  }

  const suffix = randomUUID().slice(0, 8);
  const stagingDir = resolve(userDir, `.staging-${parsed.data.id}-${suffix}`);
  const backupDir = resolve(userDir, `.backup-${parsed.data.id}-${suffix}`);

  mkdirSync(stagingDir, {recursive: true});

  try {
    for (const entry of entries) {
      const dest = resolve(stagingDir, entry.relPath);

      if (!dest.startsWith(`${stagingDir}${sep}`)) {
        throw new Error(
          `Refusing to extract outside mod folder: "${entry.relPath}".`,
        );
      }

      mkdirSync(dirname(dest), {recursive: true});
      writeFileSync(dest, entry.bytes);
    }

    if (targetExists) {
      renameSync(targetDir, backupDir);
    }

    try {
      renameSync(stagingDir, targetDir);
    } catch (swapErr) {
      if (targetExists && existsSync(backupDir) && !existsSync(targetDir)) {
        try {
          renameSync(backupDir, targetDir);
        } catch {
          // Best-effort rollback.
        }
      }

      throw swapErr;
    }

    if (existsSync(backupDir)) {
      try {
        rmSync(backupDir, {recursive: true, force: true});
      } catch {
        // Best-effort cleanup; replacement is already atomically installed.
      }
    }
  } finally {
    if (existsSync(stagingDir)) {
      rmSync(stagingDir, {recursive: true, force: true});
    }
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
    replaced: targetExists,
  };
}
