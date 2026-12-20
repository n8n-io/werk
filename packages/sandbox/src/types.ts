// The contract this package implements lives in @n8n-werk/protocol, so core depends on it rather than on this package.
export type {
  DirEntry,
  ExecOptions,
  ExecResult,
  FileStat,
  Location,
  Mount,
  Platform,
  RunOptions,
  RunResult,
  Sandbox,
} from '@n8n-werk/protocol';

export type IsolationMode = 'auto' | 'seatbelt' | 'none';

export interface LocalSandboxOptions {
  /** A single folder. Ignored when `mounts` is given. */
  root?: string;
  mounts?: {name: string; path: string}[];
  isolation?: IsolationMode;
  /** `true` is `"full"`, `false` is `"off"`. `"git"` allows only SSH, HTTP(S) and git ports (and DNS). */
  allowNetwork?: boolean | 'off' | 'git' | 'full';
  maxOutputBytes?: number;
}
