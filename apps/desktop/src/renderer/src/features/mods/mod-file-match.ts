import type {
  ModArtifactContribution,
  ModUiSnapshot,
} from '@n8n-werk/protocol/host-api/mods';

function isEnabledForWorkspace(
  enabledWorkspaces: Record<string, string[]> | undefined,
  modId: string,
  workspaceId?: string | null,
): boolean {
  const scoped = enabledWorkspaces?.[modId];
  if (scoped === undefined) return true;
  if (!workspaceId) return false;

  return scoped.includes(workspaceId);
}

/** Normalizes POSIX and Windows paths to forward-slash lowercase form for matching. */
function normalizePath(filePath: string): string {
  return filePath.replaceAll('\\', '/').replace(/^\/+/, '').toLowerCase();
}

/** Returns the file's display basename for both POSIX and Windows paths. */
export function fileBasename(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');

  return idx === -1 ? normalized : normalized.slice(idx + 1);
}

/**
 * Matches a single path segment (no slashes) against a wildcard pattern with
 * `*` (zero or more chars) and `?` (any single char).
 *
 * Uses a two-pointer scan that runs in O(pattern.length + value.length) time
 * with O(1) memory, avoiding regex backtracking (ReDoS).
 */
function matchSegment(pattern: string, value: string): boolean {
  let pi = 0;
  let vi = 0;
  let starPi = -1;
  let starVi = 0;

  while (vi < value.length) {
    const pc = pattern[pi];

    if (pc === '?' || pc === value[vi]) {
      pi += 1;
      vi += 1;
    } else if (pc === '*') {
      starPi = pi;
      starVi = vi;
      pi += 1;
    } else if (starPi !== -1) {
      pi = starPi + 1;
      starVi += 1;
      vi = starVi;
    } else {
      return false;
    }
  }

  while (pattern[pi] === '*') {
    pi += 1;
  }

  return pi === pattern.length;
}

/**
 * Matches a normalized slash-separated path against a glob pattern that may
 * contain `*`, `?`, and `**` (zero or more path segments).
 *
 * Uses bounded two-pointer segment matching in O(P * S) worst-case time where
 * P is pattern length and S is path length.
 */
function matchPathGlob(pattern: string, path: string): boolean {
  const pSegs = pattern.split('/').filter(Boolean);
  const sSegs = path.split('/').filter(Boolean);

  let pi = 0;
  let si = 0;
  let globStarPi = -1;
  let globStarSi = 0;

  while (si < sSegs.length) {
    const pSeg = pSegs[pi];
    const sSeg = sSegs[si];

    if (pSeg === '**') {
      globStarPi = pi;
      globStarSi = si;
      pi += 1;
    } else if (
      pSeg !== undefined &&
      sSeg !== undefined &&
      matchSegment(pSeg, sSeg)
    ) {
      pi += 1;
      si += 1;
    } else if (globStarPi !== -1) {
      pi = globStarPi + 1;
      globStarSi += 1;
      si = globStarSi;
    } else {
      return false;
    }
  }

  while (pSegs[pi] === '**') {
    pi += 1;
  }

  return pi === pSegs.length;
}

/**
 * Specificity score for a matched pattern (higher = more specific):
 * - 5: exact path without wildcards (e.g. `cad/spine.yaml`)
 * - 4: exact filename without wildcards (e.g. `spine.yaml`)
 * - 3: path pattern with wildcards (e.g. `cad/*.yaml`, `cad/parts/*.yaml`)
 * - 2: filename wildcard (e.g. `*.yaml`, `*.kicad_pcb`)
 * - 1: leading-dot extension shorthand (e.g. `.step`, `.gltf`)
 */
function matchPatternScore(
  rawPattern: string,
  normalizedPath: string,
  normalizedBase: string,
): number {
  const pat = rawPattern.trim().replaceAll('\\', '/').toLowerCase();
  if (!pat) return 0;

  // Extension shorthand: ".step", ".gltf", ".d.ts"
  if (
    pat.startsWith('.') &&
    !pat.includes('/') &&
    !pat.includes('*') &&
    !pat.includes('?')
  ) {
    return normalizedBase.endsWith(pat) && normalizedBase.length > pat.length
      ? 1
      : 0;
  }

  const hasWildcard = pat.includes('*') || pat.includes('?');

  // Path pattern (contains '/') — match either the full path or a suffix path
  if (pat.includes('/')) {
    const clean = pat.replace(/^\/+/, '');

    if (!hasWildcard) {
      return normalizedPath === clean || normalizedPath.endsWith(`/${clean}`)
        ? 5
        : 0;
    }

    if (matchPathGlob(clean, normalizedPath)) return 3;

    return matchPathGlob(`**/${clean}`, normalizedPath) ? 3 : 0;
  }

  // Basename pattern (no '/')
  if (!hasWildcard) {
    return normalizedBase === pat ? 4 : 0;
  }

  return matchSegment(pat, normalizedBase) ? 2 : 0;
}

function bestArtifactMatchScore(
  artifact: ModArtifactContribution,
  normalizedPath: string,
  normalizedBase: string,
): number {
  const patterns = artifact.filePatterns;
  if (!patterns?.length) return 0;

  let best = 0;

  for (const pat of patterns) {
    const score = matchPatternScore(pat, normalizedPath, normalizedBase);
    if (score > best) best = score;
  }

  return best;
}

export interface ModFileMatchOptions {
  workspaceId?: string | null;
  hasGit?: boolean;
  hasThread?: boolean;
}

/** Whether a single mod artifact claims the given file path. */
export function artifactMatchesFile(
  artifact: ModArtifactContribution,
  filePath: string,
): boolean {
  const normalizedPath = normalizePath(filePath);
  const normalizedBase = fileBasename(filePath).toLowerCase();

  return bestArtifactMatchScore(artifact, normalizedPath, normalizedBase) > 0;
}

/**
 * Finds all active mod artifacts that claim `filePath`, filtered by workspace
 * enablement and `when` availability, sorted by priority (explicit `order`
 * ascending, then pattern specificity descending, then registration order).
 */
export function findModArtifactsForFile(
  snapshot: Pick<ModUiSnapshot, 'artifacts' | 'enabledWorkspaces'>,
  filePath: string,
  options?: ModFileMatchOptions,
): ModArtifactContribution[] {
  const artifacts = snapshot.artifacts;
  if (!artifacts?.length || !filePath) return [];

  const normalizedPath = normalizePath(filePath);
  const normalizedBase = fileBasename(filePath).toLowerCase();
  const hasGit = options?.hasGit ?? true;
  const hasThread = options?.hasThread ?? true;

  const matches: {
    artifact: ModArtifactContribution;
    order: number;
    specificity: number;
    index: number;
  }[] = [];

  for (let i = 0; i < artifacts.length; i += 1) {
    const artifact = artifacts[i];
    if (!artifact?.filePatterns?.length) continue;

    if (
      !isEnabledForWorkspace(
        snapshot.enabledWorkspaces,
        artifact.modId,
        options?.workspaceId,
      )
    ) {
      continue;
    }

    if (artifact.when === 'git' && !hasGit) continue;
    if (artifact.when === 'thread' && !hasThread) continue;

    const specificity = bestArtifactMatchScore(
      artifact,
      normalizedPath,
      normalizedBase,
    );

    if (specificity <= 0) continue;

    matches.push({
      artifact,
      order: artifact.order ?? Number.MAX_SAFE_INTEGER,
      specificity,
      index: i,
    });
  }

  matches.sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    if (a.specificity !== b.specificity) return b.specificity - a.specificity;

    return a.index - b.index;
  });

  return matches.map(m => m.artifact);
}

/** Returns the highest-priority mod artifact that claims `filePath`, or null. */
export function matchModArtifactForFile(
  snapshot: Pick<ModUiSnapshot, 'artifacts' | 'enabledWorkspaces'>,
  filePath: string,
  options?: ModFileMatchOptions,
): ModArtifactContribution | null {
  return findModArtifactsForFile(snapshot, filePath, options)[0] ?? null;
}
