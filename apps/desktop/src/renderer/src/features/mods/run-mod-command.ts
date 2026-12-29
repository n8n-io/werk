import type {
  ModRenderContext,
  ModUiSnapshot,
} from '@n8n-werk/protocol/host-api/mods';

import {notify} from '@/lib/notify';

import {modCommandProblem} from './mod-command-problem';
import {runModAction} from './run-mod-action';
import {isModEnabledForWorkspace} from './use-mod-ui';

/** Runs a mod's command by name, as a key in `keymap.json` asks for it; says why when it can't. */
export function runModCommand(
  snapshot: Pick<ModUiSnapshot, 'commands' | 'enabledWorkspaces'>,
  modId: string,
  commandId: string,
  context: ModRenderContext,
  modsOn: boolean,
): void {
  const {commands} = snapshot;
  const problem = modCommandProblem(commands, modId, commandId, modsOn);
  const command = commands.find(c => c.modId === modId && c.id === commandId);

  if (problem || !command) {
    notify(problem ?? 'No such command', 'error');

    return;
  }

  const workspaceId = context.workspaceId ?? context.projectId ?? null;

  if (!isModEnabledForWorkspace(snapshot, modId, workspaceId)) {
    notify(`"${command.modName}" is not enabled in this workspace.`, 'error');

    return;
  }

  void runModAction(
    {modId, modName: command.modName, label: command.title},
    {kind: 'command', itemId: commandId, context},
  );
}
