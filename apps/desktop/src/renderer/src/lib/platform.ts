/** Whether the user's machine is a Mac, so its keys are Cmd and Option rather than Ctrl and Alt. */
export const IS_MAC =
  typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac');
