import {createHash} from 'node:crypto';
import {constants, createReadStream} from 'node:fs';
import {
  access,
  chmod,
  copyFile,
  link,
  lstat,
  mkdtemp,
  rename,
  rm,
} from 'node:fs/promises';
import {dirname, isAbsolute, join} from 'node:path';

import type {UpdateDownloadedEvent} from 'electron-updater';

/** electron-updater's AppImage installer unlinks the running image before moving the download.
 * Instead do all fallible file work while the app is still usable, preserving the launch path. */
export async function installAppImage(
  image: string,
  update: UpdateDownloadedEvent,
  relaunch: (image: string) => void,
): Promise<void> {
  if (!isAbsolute(image) || !(await lstat(image)).isFile()) {
    throw new Error('Expected an absolute path to a regular AppImage file.');
  }

  await access(image, constants.W_OK);
  // Creating the private staging directory also tests directory permissions and guarantees a local rename.
  const dir = await mkdtemp(join(dirname(image), '.werk-update-'));
  const staged = join(dir, 'new.AppImage');
  const backup = join(dir, 'previous.AppImage');
  let keepBackup = false;

  try {
    await copyFile(update.downloadedFile, staged);
    // The cache can change between update-downloaded and the user clicking Install.
    const hash = createHash('sha512');
    for await (const chunk of createReadStream(staged)) hash.update(chunk);

    if (hash.digest('base64') !== update.sha512) {
      throw new Error(
        'AppImage update checksum mismatch. Check for updates again.',
      );
    }

    await chmod(staged, 0o755);
    await access(staged, constants.X_OK);

    // Portable drives may support atomic rename but not hard links.
    try {
      await link(image, backup);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'ENOSYS')
        throw error;
      await copyFile(image, backup, constants.COPYFILE_EXCL);
    }

    await rename(staged, image);

    try {
      relaunch(image);
    } catch (error) {
      try {
        await rename(backup, image);
      } catch {
        keepBackup = true;
        throw new Error(
          `Relaunch failed. Recover the previous AppImage from ${backup}`,
          {cause: error},
        );
      }

      throw error;
    }
  } finally {
    if (!keepBackup)
      await rm(dir, {recursive: true, force: true}).catch(() => undefined);
  }
}
