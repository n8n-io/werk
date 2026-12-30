import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {userInfo} from 'node:os';

export interface PostmasterShmRef {
  pid: number;
  key: number;
  shmid: number;
}

export interface SysvShmSegment {
  id: number;
  key: number;
  owner: string;
  uid: number | null;
  mode: string;
  nattch: number;
  segsz: number;
  cpid: number | null;
  lpid: number | null;
  detached: boolean;
  markedDest: boolean;
}

/** PostgreSQL's POSIX interlock segment size (sizeof(PGShmemHeader): 56 bytes on 64-bit, 40 on 32-bit). */
const PG_SHMEM_HEADER_SIZES = new Set([56, 40]);

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;

  try {
    process.kill(pid, 0);

    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/**
 * Extracts the System V shared memory key and ID from line 7 (`<shm_key> <shmid>`) of PostgreSQL's `postmaster.pid`.
 * Returns `null` if the line is absent or malformed. Accepts nonnegative `shmid` values (including `0` on Linux).
 */
export function parsePostmasterShm(
  pidFileContent: string,
): PostmasterShmRef | null {
  const lines = pidFileContent.split(/\r?\n/);
  const pid = Number(lines[0]?.trim());
  const line = lines[6]?.trim();
  if (!Number.isInteger(pid) || pid <= 0 || !line) return null;

  const match = /^(\d+)\s+(\d+)$/.exec(line);
  if (!match) return null;

  const key = Number(match[1]);
  const shmid = Number(match[2]);

  if (
    !Number.isInteger(key) ||
    key <= 0 ||
    !Number.isInteger(shmid) ||
    shmid < 0
  ) {
    return null;
  }

  return {pid, key: key >>> 0, shmid};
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
 * Parses `ipcs -ma` (macOS) or `/proc/sysvipc/shm` (Linux) output into structured System V shared memory records.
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
      const key = Number.parseInt(parts[2] ?? '', 16);
      const mode = parts[3] ?? '';
      const owner = parts[4] ?? '';
      const nattch = Number(parts[8]);
      const segsz = Number(parts[9]);
      const cpid = Number(parts[10]);
      const lpid = Number(parts[11]);
      const dtime = parts[13] ?? '';

      if (
        !Number.isInteger(id) ||
        id < 0 ||
        !Number.isInteger(key) ||
        !Number.isInteger(nattch) ||
        !Number.isInteger(segsz)
      ) {
        continue;
      }

      segments.push({
        id,
        key: key >>> 0,
        owner,
        uid: null,
        mode,
        nattch,
        segsz,
        cpid: Number.isInteger(cpid) && cpid > 0 ? cpid : null,
        lpid: Number.isInteger(lpid) && lpid > 0 ? lpid : null,
        detached: dtime !== '' && dtime !== 'no-entry',
        markedDest: mode.startsWith('D'),
      });
    }

    return segments;
  }

  if (platform === 'linux') {
    // Parse /proc/sysvipc/shm:
    // key shmid perms size cpid lpid nattch uid gid cuid cgid atime dtime ctime [rss swap]
    for (const rawLine of output.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('key')) continue;

      const parts = line.split(/\s+/);
      if (parts.length < 14) continue;

      const key = Number(parts[0]);
      const id = Number(parts[1]);
      const perms = Number(parts[2]);
      const segsz = Number(parts[3]);
      const cpid = Number(parts[4]);
      const lpid = Number(parts[5]);
      const nattch = Number(parts[6]);
      const uid = Number(parts[7]);
      const dtime = Number(parts[12]);

      if (
        !Number.isInteger(key) ||
        !Number.isInteger(id) ||
        id < 0 ||
        !Number.isInteger(perms) ||
        !Number.isInteger(segsz) ||
        !Number.isInteger(nattch) ||
        !Number.isInteger(uid) ||
        !Number.isInteger(dtime)
      ) {
        continue;
      }

      // In /proc/sysvipc/shm, perms is printed in octal (e.g. 600, or 1600 when SHM_DEST bit 01000 is set).
      const permsStr = String(perms);
      const markedDest = permsStr.length >= 4 && permsStr.startsWith('1');
      const mode = permsStr.slice(-3);

      segments.push({
        id,
        key: key >>> 0,
        owner: '',
        uid,
        mode,
        nattch,
        segsz,
        cpid: Number.isInteger(cpid) && cpid > 0 ? cpid : null,
        lpid: Number.isInteger(lpid) && lpid > 0 ? lpid : null,
        detached: dtime > 0,
        markedDest,
      });
    }
  }

  return segments;
}

function matchesOwner(
  seg: SysvShmSegment,
  currentUser: string,
  currentUid: number | null,
  platform: NodeJS.Platform,
): boolean {
  if (platform === 'linux') {
    return currentUid !== null && seg.uid === currentUid;
  }

  return seg.owner === currentUser;
}

function isOrphanedPostgresSegment(
  seg: SysvShmSegment,
  currentUser: string,
  currentUid: number | null,
  platform: NodeJS.Platform,
  pidAlive: (pid: number) => boolean,
): boolean {
  const expectedMode = platform === 'darwin' ? '--rw-------' : '600';

  if (!matchesOwner(seg, currentUser, currentUid, platform)) return false;
  if (seg.nattch !== 0) return false;
  if (!PG_SHMEM_HEADER_SIZES.has(seg.segsz)) return false;
  if (seg.mode !== expectedMode) return false;
  if (!seg.detached || seg.markedDest) return false;
  // Require a dead creator PID (and dead last-attacher PID if present) so we never remove a segment
  // whose owning process is still alive.
  if (seg.cpid === null || pidAlive(seg.cpid)) return false;
  if (seg.lpid !== null && pidAlive(seg.lpid)) return false;

  return true;
}

/**
 * Selects System V shared memory segments that are unmistakably orphaned PostgreSQL interlock segments
 * owned by `currentUser` / `currentUid`: zero attached processes, 0600 permissions, PGShmemHeader byte
 * size (56/40), previously detached (never racing with a brand-new `shmget` before `shmat`), dead
 * creator and last-attacher PIDs, and not already marked dest.
 */
export function selectOrphanedPostgresShmSegments(
  segments: readonly SysvShmSegment[],
  currentUser: string,
  platform: NodeJS.Platform = process.platform,
  options?: {
    currentUid?: number | null;
    isPidAlive?: (pid: number) => boolean;
  },
): SysvShmSegment[] {
  const currentUid =
    options?.currentUid ??
    (typeof process.getuid === 'function' ? process.getuid() : null);

  const pidAlive = options?.isPidAlive ?? isPidAlive;

  return segments.filter(seg =>
    isOrphanedPostgresSegment(seg, currentUser, currentUid, platform, pidAlive),
  );
}

function listSysvShmSegments(
  platform: NodeJS.Platform = process.platform,
): SysvShmSegment[] {
  if (platform === 'linux') {
    try {
      const out = readFileSync('/proc/sysvipc/shm', 'utf8');

      return parseIpcsOutput(out, 'linux');
    } catch {
      return [];
    }
  }

  if (platform === 'darwin') {
    try {
      const out = execFileSync('ipcs', ['-ma'], {
        encoding: 'utf8',
        timeout: 2_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });

      return parseIpcsOutput(out, 'darwin');
    } catch {
      return [];
    }
  }

  return [];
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
 * Removes a specific System V shared memory segment recorded in a stale `postmaster.pid` only if
 * the live segment matches the recorded IPC key, segment ID, current user, PostgreSQL interlock size/mode,
 * zero attachments, detached state, and dead creator/attacher PIDs. No-op on Windows.
 */
export function removeOrphanedShmSegment(
  shm: PostmasterShmRef | null | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'darwin' && platform !== 'linux') return false;

  if (
    !shm ||
    !Number.isInteger(shm.pid) ||
    shm.pid <= 0 ||
    !Number.isInteger(shm.shmid) ||
    shm.shmid < 0 ||
    !Number.isInteger(shm.key) ||
    shm.key <= 0
  ) {
    return false;
  }

  let currentUser: string;

  try {
    currentUser = userInfo().username;
  } catch {
    return false;
  }

  const currentUid =
    typeof process.getuid === 'function' ? process.getuid() : null;

  const seg = listSysvShmSegments(platform).find(
    s => s.id === shm.shmid && s.key === shm.key >>> 0 && s.cpid === shm.pid,
  );

  if (
    !seg ||
    !isOrphanedPostgresSegment(
      seg,
      currentUser,
      currentUid,
      platform,
      isPidAlive,
    )
  ) {
    return false;
  }

  return removeShmId(shm.shmid);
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
