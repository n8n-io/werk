/**
 * Calls Electron main serves itself, whichever process runs the host: terminals and tabs, the built-in browser, find,
 * the dev build's data folder and the updater. With the local server on, the preload sends these to main and every
 * other call to the server (`src/server`). Main checks this list against what it serves (`AppHandlers`), so a call
 * added to one and not the other fails the typecheck.
 */
export const MAIN_CALLS = [
  'getTabs',
  'openTerminalTab',
  'restartTab',
  'renameTab',
  'closeTab',
  'adoptTabs',
  'terminalSnapshot',
  'terminalWrite',
  'terminalResize',
  'terminalClear',
  'terminalShellConfig',
  'setTerminalShellConfig',
  'listInstalledFonts',
  'terminalAppearance',
  'browserTabs',
  'browserOpen',
  'browserClose',
  'browserNavigate',
  'browserGo',
  'browserSetBounds',
  'browserSetCurrent',
  'browserThumb',
  'findOpen',
  'findQuery',
  'findStep',
  'findClose',
  'findRefresh',
  'findEditorResult',
  'devData',
  'devDataUse',
  'devDataDelete',
  'devDataReveal',
  'devAppearance',
  'updateState',
  'updateCheck',
  'updateInstall',
  'fullDiskAccessStatus',
  'openFullDiskAccessSettings',
  'shellCommandStatus',
  'installShellCommand',
  'uninstallShellCommand',
  'keepAwake',
  'setKeepAwake',
  'accountStatus',
  'accountSignIn',
  'accountSignOut',
  'accountDismissUnexpectedSignOut',
  'accountSetServerUrl',
  'accountSetAutoSync',
  'accountSyncUpload',
  'accountSyncDownload',
  'accountCancelSync',
  'accountCancelSignIn',
  'accountStorageUsage',
  'accountOptimizeStorage',
  'syncGhToken',
  'voiceMicStatus',
  'voiceRequestMicPermission',
] as const;

export type MainCall = (typeof MAIN_CALLS)[number];

/** Passed to the window's preload when the host runs in the server process. */
export const SERVER_ARG = '--n8n-loop-server';
/** With `SERVER_ARG`: the server copies the files into its database before it answers, so the page says why it waits. */
export const MOVING_DATA_ARG = '--n8n-loop-moving-data';
/** Passed to the window's preload when the app is running as a packaged bundle (`app.isPackaged`). */
export const PACKAGED_ARG = '--n8n-loop-packaged';

/** Main hands the window its port to the server on this channel; the preload asks for one on `HOST_PORT_REQUEST`. */
export const HOST_PORT_CHANNEL = 'n8n-loop:host-port';
export const HOST_PORT_REQUEST = 'n8n-loop:host-port-request';
