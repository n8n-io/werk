import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';

import type {SecretCipher} from './env.ts';

const PREFIX = 'k1:';
const PLAIN = 'plain:';
/** Values the desktop app encrypted with the key Electron main keeps in the OS keychain (`keychainCipher`). */
const KEYCHAIN = 'ks1:';

/** Whether `value` was encrypted with the desktop app's keychain key, which only the app can unlock. */
export function isKeychainSecret(value: string): boolean {
  return value.startsWith(KEYCHAIN);
}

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
 * app's cipher when the OS keychain can't be used, and what crosses to an account's server, which encrypts at rest
 * with its own key. The prefix tells these apart from encrypted values.
 */
export const plainCipher: SecretCipher = {
  encrypt: value => PLAIN + value,
  decrypt: value =>
    value.startsWith(PLAIN) ? value.slice(PLAIN.length) : undefined,
};

/**
 * AES-256-GCM with a key the host is given, e.g. from `N8N_LOOP_SECRET_KEY` or a secrets manager, for hosts without an
 * OS keychain. Values are `k1:` (or the given prefix) + base64(iv | tag | ciphertext).
 */
export class KeyCipher implements SecretCipher {
  private readonly key: Buffer;

  constructor(
    key: Buffer | string,
    private readonly prefix = PREFIX,
  ) {
    this.key = typeof key === 'string' ? Buffer.from(key, 'base64') : key;
    if (this.key.length !== 32)
      throw new Error('The secret key must be 32 bytes (base64-encoded).');
  }

  encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);

    return (
      this.prefix +
      Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
    );
  }

  decrypt(value: string): string | undefined {
    if (!value.startsWith(this.prefix)) return undefined;

    try {
      const raw = Buffer.from(value.slice(this.prefix.length), 'base64');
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

/**
 * The desktop app's cipher: AES-256-GCM with a key that Electron main keeps encrypted by the OS keychain
 * (`safeStorage`) and hands the host in memory, so `auth.json` holds `ks1:` values only the app can read. It still
 * reads `plain:` values, which stores encrypt again (`isCurrent`).
 */
export function keychainCipher(key: Buffer | string): SecretCipher {
  const keyed = new KeyCipher(key, KEYCHAIN);

  return {
    encrypt: value => keyed.encrypt(value),
    decrypt: value => keyed.decrypt(value) ?? plainCipher.decrypt(value),
    isCurrent: isKeychainSecret,
  };
}
