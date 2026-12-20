import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

import type {
  TerminalShellConfig,
  TerminalShellEnvVar,
} from '@n8n-werk/protocol/host-api/types';

export const DEFAULT_TERMINAL_SHELL_CONFIG: TerminalShellConfig = {
  shell: '',
  args: '',
  startupCommand: '',
  env: [],
};

const FORBIDDEN_ENV_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Returns true when `key` is a safe environment variable name (no `=`, NUL, or prototype keys). */
export function isValidEnvVarKey(key: string): boolean {
  return (
    VALID_ENV_KEY_RE.test(key) &&
    !key.includes('=') &&
    !key.includes('\0') &&
    !FORBIDDEN_ENV_KEYS.has(key)
  );
}

/** Normalizes persisted or incoming shell config to a clean shape. */
export function normalizeTerminalShellConfig(
  raw: unknown,
): TerminalShellConfig {
  if (!raw || typeof raw !== 'object') {
    return {...DEFAULT_TERMINAL_SHELL_CONFIG, env: []};
  }

  const obj = raw as Record<string, unknown>;
  const shell = typeof obj.shell === 'string' ? obj.shell : '';
  const args = typeof obj.args === 'string' ? obj.args : '';
  const startupCommand =
    typeof obj.startupCommand === 'string' ? obj.startupCommand : '';

  const env: TerminalShellEnvVar[] = [];

  if (Array.isArray(obj.env)) {
    for (const item of obj.env) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.key !== 'string' || typeof entry.value !== 'string')
        continue;
      const key = entry.key.trim();
      if (!isValidEnvVarKey(key)) continue;
      env.push({key, value: entry.value});
    }
  }

  return {shell, args, startupCommand, env};
}

/**
 * Splits a shell arguments string into argv tokens, respecting single quotes, double quotes, and backslash escapes
 * outside single quotes.
 */
export function parseShellArgs(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let escaping = false;
  let hasToken = false;

  for (const ch of input) {
    if (escaping) {
      current += ch;
      escaping = false;
      hasToken = true;
      continue;
    }

    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }

    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === '\\') escaping = true;
      else current += ch;
      continue;
    }

    if (ch === '\\') {
      escaping = true;
      hasToken = true;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = '';
        hasToken = false;
      }

      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (escaping) current += '\\';
  if (hasToken) args.push(current);

  return args;
}

/** Reads and writes the local desktop shell configuration in `userData/terminal-config.json`. */
export class TerminalConfigStore {
  private cached: TerminalShellConfig | undefined;

  constructor(private readonly userDataDir: () => string) {}

  private filePath(): string {
    return join(this.userDataDir(), 'terminal-config.json');
  }

  get(): TerminalShellConfig {
    if (this.cached) return this.cached;
    const file = this.filePath();

    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
        this.cached = normalizeTerminalShellConfig(parsed);

        return this.cached;
      } catch {
        // Corrupt file falls back to defaults.
      }
    }

    this.cached = {...DEFAULT_TERMINAL_SHELL_CONFIG, env: []};

    return this.cached;
  }

  set(next: TerminalShellConfig): TerminalShellConfig {
    const normalized = normalizeTerminalShellConfig(next);
    this.cached = normalized;

    try {
      const file = this.filePath();
      mkdirSync(dirname(file), {recursive: true});
      writeFileSync(file, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
    } catch (err) {
      console.error('Failed to save terminal-config.json:', err);
    }

    return normalized;
  }
}
