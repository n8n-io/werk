import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';

import type {SecretCipher} from './env.ts';

const PREFIX = 'k1:';
const PLAIN = 'plain:';

/**
 * Strips any leading `plain:` prefix(es) so secrets never get double-wrapped across cipher boundaries (e.g. when a
 * desktop `plainCipher` client writes through a `KeyCipher` server).
 */
export function unwrapPlain(value: string): string {
  let out = value;
  while (out.startsWith(PLAIN)) out = out.slice(PLAIN.length);

  return out;
}

/**
 * No encryption: secrets are kept as they are, protected by `auth.json` being readable only by the user. The desktop
 * app's cipher, so it never touches the OS keychain. The prefix tells these apart
 * from values it once encrypted with the keychain, which it can't read any more.
 */
export const plainCipher: SecretCipher = {
  encrypt: value => PLAIN + value,
  decrypt: value =>
    value.startsWith(PLAIN) ? value.slice(PLAIN.length) : undefined,
};

/**
 * AES-256-GCM with a key the host is given, e.g. from `N8N_LOOP_SECRET_KEY` or a secrets manager, for hosts without an
 * OS keychain. Values are `k1:` + base64(iv | tag | ciphertext).
 */
export class KeyCipher implements SecretCipher {
  private readonly key: Buffer;

  constructor(key: Buffer | string) {
    this.key = typeof key === 'string' ? Buffer.from(key, 'base64') : key;
    if (this.key.length !== 32)
      throw new Error('The secret key must be 32 bytes (base64-encoded).');
  }

  encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);

    return (
      PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
    );
  }

  decrypt(value: string): string | undefined {
    if (!value.startsWith(PREFIX)) return undefined;

    try {
      const raw = Buffer.from(value.slice(PREFIX.length), 'base64');
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.key,
        raw.subarray(0, 12),
      );

      decipher.setAuthTag(raw.subarray(12, 28));

      return Buffer.concat([
        decipher.update(raw.subarray(28)),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      return undefined;
    }
  }
}
