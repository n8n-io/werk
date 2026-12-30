/**
 * Entries of the settings search that voice opens rather than sets: pages and lists, things only the user can enter,
 * and what depends on an account. A test holds every other entry to a direct setting, so a new one can't be forgotten.
 */
export const OPENED_BY_VOICE: ReadonlySet<string> = new Set([
  'term-sync',
  'term-executable',
  'term-arguments',
  'term-startup',
  'term-cli',
  'term-keybindings',
  'shortcuts-all',
  'models-favorites',
  'models-providers',
  'agent-fda',
  'agent-saved-rules',
  'mcp-servers',
  'skills-list',
  'mods-list',
  'cloud-account',
  'cloud-placement',
  'cloud-machine-size',
  'cloud-github-token',
  'updates-check',
  'flags-experimental',
  'advanced-import',
  'advanced-reset',
]);
