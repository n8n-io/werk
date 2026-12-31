// Vim in the whole window, for n8n Werk. A port of pi-vim (MIT, github.com/sudoish/pi-vim).
// Built from examples/mods/vim/src by build.mjs: change the settings below here, anything else in src/.

/** Your own keys. Change them here (the mod has to be approved again after a change). README.md says how. */
// oxlint-disable-next-line no-unused-vars -- read by the code below, in window.js
const VIM_SETTINGS = {
  /** The key `Leader` stands for. */
  leader: 'Space',
  /** Two characters that leave the message box when typed quickly, such as 'jk'. */
  insertEscape: undefined,
  /** false drops every key the mod comes with. */
  defaults: true,
  /** By where you are: {normal: {'Leader g': 'werk:settings', H: 'session.previous'}} */
  map: {},
  /** {normal: ['C-e', 'C-y']} */
  unmap: {},
  /** Names for your menu's groups: {'Leader g': 'go'} */
  groups: {},
};
