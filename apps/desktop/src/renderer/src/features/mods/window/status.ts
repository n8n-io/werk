import type {ModView} from '@n8n-werk/protocol/host-api/mods';

import {local} from '@/lib/host';

import type {WindowModsState} from './loader';

/** What a mod with a script for the window can do, in the words of the question before it starts. */
export const WINDOW_CONTROL_LABEL =
  'Can see and control the whole window, including approving what the agent asks';

/** Why a mod's script doesn't run in this window though it's approved and on; null when it does, or is about to. */
export function whyWindowModIdle(
  mod: ModView,
  state: WindowModsState,
): string | null {
  if (!mod.window) return null;
  if (mod.window.unavailable) return mod.window.unavailable;
  if (!local() || !window.n8nWerkWindowMods)
    return 'It runs only in the desktop app, for mods on the same computer.';
  if (state.off === 'shift')
    return 'It doesn’t run now, as Shift was held while n8n Werk opened. Start the app again to run it.';
  if (state.off === 'reload')
    return 'It doesn’t run now, as the window was reloaded without mods. Start the app again to run it.';
  if (state.off === 'switch')
    return 'It doesn’t run now, as n8n Werk was started with --no-window-mods.';

  const phase = state.mods.get(mod.id)?.phase;
  if (phase === 'failed')
    return 'It stopped, as its code failed while starting.';
  if (phase === 'stuck')
    return 'It didn’t stop cleanly. Reload the window to end it.';

  return null;
}

/** Whether something is wrong with a mod's script in this window, for its row in the list. */
export const windowModTrouble = (
  mod: ModView,
  state: WindowModsState,
): boolean => {
  const own = state.mods.get(mod.id);

  return Boolean(own && (own.phase !== 'running' || own.errors.length));
};
