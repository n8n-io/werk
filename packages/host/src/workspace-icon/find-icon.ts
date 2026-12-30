import {resolve} from 'node:path';

import {validateImage} from '@n8n-werk/core';
import type {SourceInput} from '@n8n-werk/protocol/host-api/inputs';
import {
  MAX_WORKSPACE_IMAGE_CHARS,
  WORKSPACE_ICON_RASTER_SIZE,
} from '@n8n-werk/protocol/host-api/types';

import type {AppContext} from '../app-context';
import type {ImageCodec} from '../env';
import {insideFoldersRoot} from '../folders-root';
import {git} from '../git/git';
import {
  canonicalRemote,
  refreshRepoIdentities,
  repoIdentity,
} from '../git/repo-identity';
import {mapLimit} from '../map-limit';
import type {StoredSource} from '../sources';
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

/** A repository, by its checkout here (null without one, as in the cloud) and its remote. */
interface Repo {
  dir: string | null;
  remote: string | null;
}

/** The image that stands for a repository: its own logo, else its GitHub owner's picture, else null. */
async function findIcon(
  ctx: AppContext,
  {dir, remote}: Repo,
  pictures: Map<string, Promise<string | null>>,
): Promise<string | null> {
  const logo =
    dir && (await findRepoLogo(dir, ctx.env.images).catch(() => null));

  if (logo) return logo;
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
 * The repository a workspace's icon comes from. Its first folder or repository decides, as it does the workspace's name;
 * null when that is a plain folder, which can be anything, even the user's home.
 */
function iconRepo(source: StoredSource | undefined): Repo | null {
  if (source?.kind === 'repo') return {dir: null, remote: source.url};
  if (!source?.path || !source.repo) return null;

  return {dir: source.path, remote: source.repo.remote};
}

/** The icon a new workspace that starts with `source` would get, for the form that makes it. Never throws. */
export async function suggestIcon(
  ctx: AppContext,
  source: SourceInput,
): Promise<string | null> {
  try {
    if (source.kind === 'repo')
      return await findIcon(ctx, {dir: null, remote: source.url}, new Map());
    // As when it's made: a cloud host has no folders, and a server's must be inside its root. Resolved first, so what is
    // checked is what is looked in: git would follow a link before the `..` after it.
    const dir = resolve(source.path);
    if (ctx.env.cloudOnly || !insideFoldersRoot(ctx.env.foldersRoot, dir))
      return null;
    const repo = await repoIdentity(dir);

    return repo
      ? await findIcon(ctx, {dir, remote: repo.remote}, new Map())
      : null;
  } catch (err) {
    console.error("Couldn't look for an icon to suggest:", err);

    return null;
  }
}

/**
 * Finds out what new workspaces are, in the background: which repository each folder is and, where the user didn't
 * pick an icon, a better one than a random one. Never throws; what isn't found stays as it was.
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
    await identified.get(id);
    if (!store.awaitsIcon(id)) return;
    const repo = iconRepo(store.workspace(id)?.sources[0]);
    const image =
      repo &&
      (await findIcon(ctx, repo, pictures).catch(err => {
        console.error("Couldn't look for a workspace's icon:", err);

        return null;
      }));

    if (store.settleIcon(id, image)) ctx.broadcastWorkspace();
  });
}
