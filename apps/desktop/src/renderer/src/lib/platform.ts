/** Whether the user's machine is a Mac, so its keys are Cmd and Option rather than Ctrl and Alt. */
export const IS_MAC =
  typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac');

/** The user's machine as Node names it, for keys that differ by platform; any that isn't macOS or Windows is Linux's. */
export const PLATFORM: 'darwin' | 'linux' | 'win32' = IS_MAC
  ? 'darwin'
  : typeof navigator !== 'undefined' && navigator.platform.startsWith('Win')
    ? 'win32'
    : 'linux';

export interface ShellPreset {
  value: string;
  label: string;
}

export interface PlatformUiCopy {
  /** Short name of the OS file manager (e.g. Finder, Explorer, file manager). */
  fileManager: string;
  /** Right padding on the custom title bar to clear native window controls. */
  barRightPadding: string;
  /** Fixed viewport offset for the toast stack so it clears native window controls. */
  toasterOffset: string;
  /** Description of the local OS sandbox toggle in Settings. */
  localSandboxDescription: string;
  /** Shell executable dropdown presets in Settings › Terminal. */
  terminalShellPresets: readonly ShellPreset[];
  /** Placeholder for the custom shell executable input. */
  terminalCustomShellPlaceholder: string;
  /** Description for the shell launch arguments row. */
  terminalArgsDescription: string;
  /** Placeholder for the shell launch arguments input. */
  terminalArgsPlaceholder: string;
  /** Placeholder for the terminal startup command input. */
  terminalStartupPlaceholder: string;
}

const DEFAULT_SANDBOX_DESC =
  'Limit local shell commands to the workspace and temp folders with the OS sandbox. Full access threads always run unsandboxed.';

const PLATFORM_UI: Record<string, PlatformUiCopy> = {
  darwin: {
    fileManager: 'Finder',
    barRightPadding: 'pr-2',
    toasterOffset: 'top-4 right-4',
    localSandboxDescription: DEFAULT_SANDBOX_DESC,
    terminalShellPresets: [
      {value: '', label: 'System default ($SHELL)'},
      {value: '/bin/zsh', label: '/bin/zsh'},
      {value: '/bin/bash', label: '/bin/bash'},
      {value: '/opt/homebrew/bin/fish', label: '/opt/homebrew/bin/fish'},
      {value: '/opt/homebrew/bin/nu', label: '/opt/homebrew/bin/nu'},
      {value: '__custom__', label: 'Custom path…'},
    ],
    terminalCustomShellPlaceholder: '/usr/local/bin/zsh',
    terminalArgsDescription:
      'Flags passed on launch. Defaults to -l for a login shell.',
    terminalArgsPlaceholder: '-l',
    terminalStartupPlaceholder: 'source ~/.config/werk.zsh',
  },
  win32: {
    fileManager: 'Explorer',
    barRightPadding: 'pr-[140px]',
    toasterOffset: 'top-12 right-4',
    localSandboxDescription:
      'Runs native Windows commands with dropped privileges, job-object process containment, and low-integrity read-only mode (writable mode does not isolate filesystem or network). Full access bypasses isolation.',
    terminalShellPresets: [
      {value: '', label: 'System default (PowerShell)'},
      {value: 'pwsh.exe', label: 'PowerShell 7 (pwsh.exe)'},
      {value: 'powershell.exe', label: 'Windows PowerShell (powershell.exe)'},
      {value: 'cmd.exe', label: 'Command Prompt (cmd.exe)'},
      {
        value: 'C:\\Program Files\\Git\\bin\\bash.exe',
        label: 'Git Bash',
      },
      {value: 'wsl.exe', label: 'WSL (wsl.exe)'},
      {value: '__custom__', label: 'Custom path…'},
    ],
    terminalCustomShellPlaceholder:
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    terminalArgsDescription:
      'Flags passed on launch (leave blank for shell defaults).',
    terminalArgsPlaceholder: '-NoLogo',
    terminalStartupPlaceholder: 'cls',
  },
  linux: {
    fileManager: 'file manager',
    barRightPadding: 'pr-2',
    toasterOffset: 'top-4 right-4',
    localSandboxDescription:
      'Requires Bubblewrap and user namespaces. Commands use workspace and approved folders, with private home and temp folders. Full access bypasses isolation.',
    terminalShellPresets: [
      {value: '', label: 'System default ($SHELL)'},
      {value: '/bin/bash', label: '/bin/bash'},
      {value: '/bin/zsh', label: '/bin/zsh'},
      {value: '/usr/bin/fish', label: '/usr/bin/fish'},
      {value: '/usr/bin/nu', label: '/usr/bin/nu'},
      {value: '__custom__', label: 'Custom path…'},
    ],
    terminalCustomShellPlaceholder: '/usr/local/bin/zsh',
    terminalArgsDescription:
      'Flags passed on launch. Defaults to -l for a login shell.',
    terminalArgsPlaceholder: '-l',
    terminalStartupPlaceholder: 'source ~/.bashrc',
  },
};

/** Declarative OS UI labels and chrome sizing, so components don't branch on platform strings. */
export function platformUi(os: string = PLATFORM): PlatformUiCopy {
  return PLATFORM_UI[os] ?? PLATFORM_UI.linux!;
}
