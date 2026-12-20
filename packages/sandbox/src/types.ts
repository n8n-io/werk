// The contract this package implements lives in @n8n-loop/protocol, so core depends on it rather than on this package.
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
} from '@n8n-loop/protocol';

export type IsolationMode = 'auto' | 'seatbelt' | 'none';

export interface LocalSandboxOptions {
  /** A single folder. Ignored when `mounts` is given. */
  root?: string;
  mounts?: {name: string; path: string}[];
  isolation?: IsolationMode;
  /** `true` is `"full"`, `false` is `"off"`. `"git"` limits ports on macOS and blocks networking on Linux. */
  allowNetwork?: boolean | 'off' | 'git' | 'full';
  maxOutputBytes?: number;
}
