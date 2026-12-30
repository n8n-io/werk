import {validateImage} from '@n8n-werk/core';
import {
  MAX_WORKSPACE_IMAGE_CHARS,
  WORKSPACE_ICON_RASTER_SIZE,
} from '@n8n-werk/protocol/host-api/types';

import type {AppContext} from '../app-context';
import type {ImageCodec} from '../env';
import {git} from '../git/git';
import {canonicalRemote, refreshRepoIdentities} from '../git/repo-identity';
import {mapLimit} from '../map-limit';
import {findRepoLogo} from './repo-logo';

/** Workspaces looked at together: an import can bring in dozens, and the app is in use meanwhile. */
const AT_ONCE = 3;
const PICTURE_TIMEOUT_MS = 5000;
const MAX_PICTURE_BYTES = 512 * 1024;

interface GitHubRepo {
  owner: string;
  name: string;
}

/** The repository a remote names on github.com, or null for any other host. */
function gitHubRepo(remote: string): GitHubRepo | null {
  const [, owner, name] =
    /^github\.com\/([\w-]+)\/([^/]+)$/.exec(canonicalRemote(remote)) ?? [];

  return owner && name ? {owner, name} : null;
}

/** Whose picture stands for a checkout: its owner's, or for a fork that kept its name, the original's. */
async function ownerOf(
  origin: string,
  dir: string | null,
): Promise<string | null> {
  const own = gitHubRepo(origin);
  if (!own || !dir) return own?.owner ?? null;
  const upstream = gitHubRepo(
    await git(dir, ['remote', 'get-url', 'upstream']).catch(() => ''),
  );

  return upstream?.name.toLowerCase() === own.name.toLowerCase()
    ? upstream.owner
    : own.owner;
}

/** The response's bytes, or null once there are more than `max`. */
async function readUpTo(res: Response, max: number): Promise<Buffer | null> {
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  while (reader) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.byteLength;

    if (size > max) {
      await reader.cancel();

      return null;
    }

    chunks.push(value);
  }

  return Buffer.concat(chunks);
}

/** A GitHub user's or organization's picture as a workspace icon's data URL, or null when it can't be had. */
async function ownerPicture(
  owner: string,
  images: ImageCodec | undefined,
): Promise<string | null> {
  try {
    // Public for every owner, so no sign-in is sent, whether or not the repository is private.
    const res = await fetch(
      `https://github.com/${owner}.png?size=${WORKSPACE_ICON_RASTER_SIZE}`,
      {
        headers: {'User-Agent': 'n8n-werk'},
        signal: AbortSignal.timeout(PICTURE_TIMEOUT_MS),
      },
    );

    if (!res.ok) return null;
    const bytes = await readUpTo(res, MAX_PICTURE_BYTES);
    if (!bytes) return null;
    const image = validateImage(bytes);
    if (
      !image.ok ||
      (image.mediaType !== 'image/png' && image.mediaType !== 'image/jpeg')
    )
      return null;

    const small = await images?.downscale(bytes, image.mediaType, {
      edge: WORKSPACE_ICON_RASTER_SIZE,
      maxBytes: MAX_PICTURE_BYTES,
    });

    const dataUrl = `data:${small?.mediaType ?? image.mediaType};base64,${(small?.bytes ?? bytes).toString('base64')}`;

    return dataUrl.length <= MAX_WORKSPACE_IMAGE_CHARS ? dataUrl : null;
  } catch {
    // Offline, too slow, or not an image: the workspace keeps the icon it has.
    return null;
  }
}

/**
 * The image that stands for a workspace: its repository's own logo, else its GitHub owner's picture, else null. The
 * first folder or repository decides, as it does the workspace's name.
 */
async function findIcon(
  ctx: AppContext,
  workspaceId: string,
  pictures: Map<string, Promise<string | null>>,
): Promise<string | null> {
  const source = ctx.store.workspace(workspaceId)?.sources[0];
  if (!source) return null;
  const dir = source.kind === 'folder' ? source.path : null;

  // Only a repository has a logo to look for: a plain folder can be anything, even the user's home.
  if (dir && source.repo) {
    const logo = await findRepoLogo(dir, ctx.env.images).catch(() => null);
    if (logo) return logo;
  }

  const remote =
    source.repo?.remote ?? (source.kind === 'repo' ? source.url : null);

  const owner = remote && (await ownerOf(remote, dir));
  // With internet access blocked, or a host kept offline, nothing is asked of GitHub on the user's behalf.
  if (
    !owner ||
    ctx.settings.network === 'off' ||
    ctx.catalogPolicy === 'offline'
  )
    return null;

  let picture = pictures.get(owner);
  if (!picture)
    pictures.set(owner, (picture = ownerPicture(owner, ctx.env.images)));

  return picture;
}

/**
 * Finds out what new workspaces are, in the background: which repository each folder is and, where the user didn't
 * pick an icon, a better one than the random one it started with. Never throws; what isn't found stays as it was.
 */
export async function identifyNewWorkspaces(
  ctx: AppContext,
  ids: readonly string[],
): Promise<void> {
  const {store} = ctx;
  /** Repositories imported together often share an owner, whose picture is downloaded once. */
  const pictures = new Map<string, Promise<string | null>>();
  const identified = new Map(
    ids.map(id => [
      id,
      refreshRepoIdentities(store, id).catch(err =>
        console.error('Repo identity refresh failed:', err),
      ),
    ]),
  );

  await mapLimit(ids, AT_ONCE, async id => {
    try {
      await identified.get(id);
      if (!store.awaitsIcon(id)) return;
      const image = await findIcon(ctx, id, pictures);
      if (store.settleIcon(id, image)) ctx.broadcastWorkspace();
    } catch (err) {
      console.error("Couldn't look for a workspace's icon:", err);
    }
  });
}
