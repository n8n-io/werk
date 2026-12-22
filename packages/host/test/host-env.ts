import {localSandboxes} from '@n8n-werk/sandbox';

import {type HostEnv, passthroughImages} from '../src/env.ts';

/**
 * A headless host on `dataDir`, for tests: secrets are "encrypted" reversibly (still never plaintext on disk), images
 * pass through, and there's no desktop shell. The main process needs nothing from Electron to run on it.
 */
export function testEnv(dataDir: string): HostEnv {
  return {
    dataDir,
    homeDir: dataDir,
    cipher: {
      encrypt: value => Buffer.from(`enc:${value}`).toString('base64'),
      decrypt: value => {
        const text = Buffer.from(value, 'base64').toString();

        return text.startsWith('enc:') ? text.slice(4) : undefined;
      },
    },
    images: passthroughImages,
    // No OS isolation, so the same tests run on Linux CI.
    sandboxes: localSandboxes('none'),
  };
}
