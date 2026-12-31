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

export interface ModFileMatchOptions {
  workspaceId?: string | null;
  hasGit?: boolean;
  hasThread?: boolean;
}

function escapeRegex(value: string): string {
  return value.replace(/[.+^$|()[\]{}\\]/g, '\\$&');
}

function globToRegex(pattern: string, allowSlashInStar: boolean): RegExp {
  let out = '';

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (!ch) continue;

    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        // Consume optional trailing slash after ** so "cad/**/*.yaml" also matches "cad/spine.yaml".
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += allowSlashInStar ? '.*' : '[^/]*';
      }
    } else if (ch === '?') {
      out += allowSlashInStar ? '.' : '[^/]';
    } else {
      out += escapeRegex(ch);
    }
  }

  return new RegExp('^' + out + '$', 'i');
}

/**
 * Match specificity rank (lower is more specific):
 * 0 = exact filename, 1 = path pattern, 2 = basename wildcard, 3 = extension.
 */
function matchPatternRank(
  normalizedPath: string,
  basename: string,
  rawPattern: string,
): number | null {
  const pattern = rawPattern.trim().replace(/\\/g, '/');
  if (!pattern || !basename) return null;

  const lowerPattern = pattern.toLowerCase();
  const lowerBase = basename.toLowerCase();

  // Path pattern (contains '/')
  if (lowerPattern.includes('/')) {
    const re = globToRegex(lowerPattern, false);
    if (re.test(normalizedPath)) return 1;
    // Also match as a suffix segment of an absolute or deeper workspace path.
    const suffixRe = globToRegex('**/' + lowerPattern, false);

    return suffixRe.test(normalizedPath) ? 1 : null;
  }

  // Extension pattern starting with '.' (no wildcards)
  if (
    lowerPattern.startsWith('.') &&
    !lowerPattern.includes('*') &&
    !lowerPattern.includes('?')
  ) {
    return lowerBase.endsWith(lowerPattern) &&
      lowerBase.length > lowerPattern.length
      ? 3
      : null;
  }

  // Basename wildcard
  if (lowerPattern.includes('*') || lowerPattern.includes('?')) {
    return globToRegex(lowerPattern, false).test(lowerBase) ? 2 : null;
  }

  // Exact filename match
  return lowerBase === lowerPattern ? 0 : null;
}

/** Normalizes slashes and extracts the final path segment for tab titles and matching. */
export function fileBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');

  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

/** Tests whether a single artifact contribution's `filePatterns` matches `filePath`. */
export function artifactMatchesFile(
  artifact: Pick<ModArtifactContribution, 'filePatterns'>,
  filePath: string,
): boolean {
  if (!artifact.filePatterns?.length) return false;
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const base = fileBasename(normalized);

  return artifact.filePatterns.some(
    p => matchPatternRank(normalized, base, p) !== null,
  );
}

/**
 * Returns all active mod artifacts whose `filePatterns` match `filePath`,
 * sorted by explicit `order` (ascending) then pattern specificity.
 */
export function findModArtifactsForFile(
  snapshot: Pick<ModUiSnapshot, 'artifacts' | 'enabledWorkspaces'>,
  filePath: string,
  options?: ModFileMatchOptions,
): ModArtifactContribution[] {
  const artifacts = snapshot.artifacts;
  if (!artifacts?.length || !filePath) return [];

  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const base = fileBasename(normalized);
  if (!base) return [];

  const ranked: Array<{
    artifact: ModArtifactContribution;
    order: number;
    rank: number;
    index: number;
  }> = [];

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

    if (artifact.when === 'git' && options?.hasGit === false) continue;
    if (artifact.when === 'thread' && options?.hasThread === false) continue;

    let bestRank: number | null = null;

    for (const pattern of artifact.filePatterns) {
      const rank = matchPatternRank(normalized, base, pattern);

      if (rank !== null && (bestRank === null || rank < bestRank)) {
        bestRank = rank;
      }
    }

    if (bestRank !== null) {
      ranked.push({
        artifact,
        order: artifact.order ?? 100,
        rank: bestRank,
        index: i,
      });
    }
  }

  ranked.sort(
    (a, b) => a.order - b.order || a.rank - b.rank || a.index - b.index,
  );

  return ranked.map(entry => entry.artifact);
}

/** Returns the highest-priority mod artifact that claims `filePath`, if any. */
export function matchModArtifactForFile(
  snapshot: Pick<ModUiSnapshot, 'artifacts' | 'enabledWorkspaces'>,
  filePath: string,
  options?: ModFileMatchOptions,
): ModArtifactContribution | undefined {
  return findModArtifactsForFile(snapshot, filePath, options)[0];
}
