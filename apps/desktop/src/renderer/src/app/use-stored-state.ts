import {type SetStateAction, useCallback, useState} from 'react';

/**
 * State kept in localStorage, so a refresh stays where the user was. `valid` checks what's read back;
 * anything it rejects, or can't parse, falls back to `initial`.
 */
/** Read `key` from localStorage, migrating a legacy `n8n-loop` key once if present. */
export function readMigratedStorage(key: string): string | null {
  const existing = localStorage.getItem(key);
  if (existing !== null) return existing;

  const legacyKey =
    key.startsWith('n8n-werk:') || key.startsWith('n8n-werk.')
      ? `n8n-loop${key.slice('n8n-werk'.length)}`
      : null;

  if (!legacyKey) return null;

  const legacy = localStorage.getItem(legacyKey);
  if (legacy === null) return null;

  try {
    localStorage.setItem(key, legacy);
    localStorage.removeItem(legacyKey);
  } catch {
    // Ignore storage write errors; still return the legacy value.
  }

  return legacy;
}

export function useStoredState<T>(
  key: string,
  initial: T,
  valid: (value: unknown) => value is T,
): [T, (next: SetStateAction<T>) => void] {
  const read = (): T => {
    try {
      const raw = readMigratedStorage(key);
      if (raw === null) return initial;
      const parsed: unknown = JSON.parse(raw);

      return valid(parsed) ? parsed : initial;
    } catch {
      return initial;
    }
  };

  const [value, setValue] = useState<T>(read);
  const [loadedKey, setLoadedKey] = useState(key);

  // A new key means a different stored value: load it now, so the old one never shows under it.
  let current = value;

  if (loadedKey !== key) {
    current = read();
    setLoadedKey(key);
    setValue(current);
  }

  const update = useCallback(
    (next: SetStateAction<T>) =>
      setValue(prev => {
        const resolved =
          typeof next === 'function' ? (next as (p: T) => T)(prev) : next;

        if (resolved === initial) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(resolved));

        return resolved;
      }),
    [key, initial],
  );

  return [current, update];
}

export const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean';
export const isNullableString = (v: unknown): v is string | null =>
  v === null || typeof v === 'string';
export const oneOf =
  <T extends string>(values: readonly T[]) =>
  (v: unknown): v is T =>
    values.includes(v as T);
