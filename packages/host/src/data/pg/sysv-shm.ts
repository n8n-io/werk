import {execFileSync} from 'node:child_process';
import {userInfo} from 'node:os';

export interface SysvShmSegment {
  id: number;
  owner: string;
  mode: string;
  nattch: number;
  segsz: number;
  detached: boolean;
  markedDest: boolean;
}

/** PostgreSQL's POSIX interlock segment size (sizeof(PGShmemHeader): 56 bytes on 64-bit, 40 on 32-bit). */
const PG_SHMEM_HEADER_SIZES = new Set([56, 40]);

/**
 * Extracts the System V shared memory ID from line 7 (`<shm_key> <shmid>`) of PostgreSQL's `postmaster.pid`.
 * Returns `null` if the line is absent or malformed.
 */
export function parsePostmasterShmId(pidFileContent: string): number | null {
  const line = pidFileContent.split(/\r?\n/)[6]?.trim();
  if (!line) return null;

  const match = /^\d+\s+(\d+)$/.exec(line);
  if (!match) return null;

  const id = Number(match[1]);

  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * Returns true when an error message or stderr output indicates PostgreSQL failed to allocate its
 * System V shared memory segment because the kernel segment table (SHMMNI) or limit was exhausted.
 */
export function isSysvShmExhaustedError(text: string): boolean {
  return (
    (/could not create shared memory segment/i.test(text) ||
      /shmget\([^)]*\)/i.test(text)) &&
    /No space left on device|ENOSPC|SHMMNI/i.test(text)
  );
}

/**
 * Parses `ipcs -ma` (macOS) or `ipcs -m` (Linux) output into structured System V shared memory records.
 */
export function parseIpcsOutput(
  output: string,
  platform: NodeJS.Platform = process.platform,
): SysvShmSegment[] {
  const segments: SysvShmSegment[] = [];

  if (platform === 'darwin') {
    for (const rawLine of output.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line.startsWith('m ')) continue;

      const parts = line.split(/\s+/);
      // T ID KEY MODE OWNER GROUP CREATOR CGROUP NATTCH SEGSZ CPID LPID ATIME DTIME CTIME
      if (parts.length < 14) continue;

      const id = Number(parts[1]);
      const mode = parts[3] ?? '';
      const owner = parts[4] ?? '';
      const nattch = Number(parts[8]);
      const segsz = Number(parts[9]);
      const dtime = parts[13] ?? '';

      if (
        !Number.isInteger(id) ||
        !Number.isInteger(nattch) ||
        !Number.isInteger(segsz)
      ) {
        continue;
      }

      segments.push({
        id,
        owner,
        mode,
        nattch,
        segsz,
        detached: dtime !== '' && dtime !== 'no-entry',
        markedDest: mode.startsWith('D'),
      });
    }

    return segments;
  }

  if (platform === 'linux') {
    for (const rawLine of output.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line.startsWith('0x')) continue;

      const parts = line.split(/\s+/);
      // key shmid owner perms bytes nattch [status]
      if (parts.length < 6) continue;

      const id = Number(parts[1]);
      const owner = parts[2] ?? '';
      const mode = parts[3] ?? '';
      const segsz = Number(parts[4]);
      const nattch = Number(parts[5]);
      const status = parts[6] ?? '';

      if (
        !Number.isInteger(id) ||
        !Number.isInteger(nattch) ||
        !Number.isInteger(segsz)
      ) {
        continue;
      }

      segments.push({
        id,
        owner,
        mode,
        nattch,
        segsz,
        detached: true,
        markedDest: status.includes('dest'),
      });
    }
  }

  return segments;
}

/**
 * Selects System V shared memory segments that are unmistakably orphaned PostgreSQL interlock segments
 * owned by `currentUser`: zero attached processes, 0600 permissions, PGShmemHeader byte size (56/40),
 * previously detached (never racing with a brand-new `shmget` before `shmat`), and not already marked dest.
 */
export function selectOrphanedPostgresShmSegments(
  segments: readonly SysvShmSegment[],
  currentUser: string,
  platform: NodeJS.Platform = process.platform,
): SysvShmSegment[] {
  const expectedMode = platform === 'darwin' ? '--rw-------' : '600';

  return segments.filter(
    seg =>
      seg.owner === currentUser &&
      seg.nattch === 0 &&
      PG_SHMEM_HEADER_SIZES.has(seg.segsz) &&
      seg.mode === expectedMode &&
      seg.detached &&
      !seg.markedDest,
  );
}

function listSysvShmSegments(
  platform: NodeJS.Platform = process.platform,
): SysvShmSegment[] {
  if (platform !== 'darwin' && platform !== 'linux') return [];

  try {
    const args = platform === 'darwin' ? ['-ma'] : ['-m'];
    const out = execFileSync('ipcs', args, {
      encoding: 'utf8',
      timeout: 2_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });

    return parseIpcsOutput(out, platform);
  } catch {
    return [];
  }
}

function removeShmId(id: number): boolean {
  try {
    execFileSync('ipcrm', ['-m', String(id)], {
      timeout: 2_000,
      stdio: 'ignore',
    });

    return true;
  } catch {
    return false;
  }
}

/**
 * Removes a specific System V shared memory segment (e.g. from a stale `postmaster.pid`) only if
 * `ipcs` confirms it currently has zero attached processes (`nattch === 0`). No-op on Windows.
 */
export function removeOrphanedShmSegment(
  shmid: number | null | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'darwin' && platform !== 'linux') return false;
  if (!shmid || !Number.isInteger(shmid) || shmid <= 0) return false;

  const seg = listSysvShmSegments(platform).find(s => s.id === shmid);
  if (!seg || seg.nattch !== 0 || seg.markedDest) return false;

  return removeShmId(shmid);
}

/**
 * Reclaims orphaned PostgreSQL System V shared memory interlock segments owned by the current user.
 * Used as automatic recovery when macOS's low default `kern.sysv.shmmni` (32) is exhausted by earlier
 * uncleanly terminated PostgreSQL instances. No-op on Windows.
 */
export function reclaimOrphanedPostgresShmSegments(
  onLog?: (line: string) => void,
  platform: NodeJS.Platform = process.platform,
): number {
  if (platform !== 'darwin' && platform !== 'linux') return 0;

  let currentUser: string;

  try {
    currentUser = userInfo().username;
  } catch {
    return 0;
  }

  const orphans = selectOrphanedPostgresShmSegments(
    listSysvShmSegments(platform),
    currentUser,
    platform,
  );

  let removed = 0;

  for (const seg of orphans) {
    if (removeShmId(seg.id)) removed++;
  }

  if (removed > 0) {
    onLog?.(
      `reclaimed ${removed} orphaned PostgreSQL System V shared memory segment${removed === 1 ? '' : 's'}`,
    );
  }

  return removed;
}
