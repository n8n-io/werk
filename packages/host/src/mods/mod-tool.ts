import {fail, ok, toolFromDef, type Tool} from '@n8n-loop/core';
import type {
  ModUiSnapshot,
  ModsView,
  ModView,
} from '@n8n-loop/protocol/host-api/mods';
import {z} from 'zod';

import type {ModManager} from './mod-manager';

export const MODS_TOOL = 'loop_mods';
const MAX_RPC_OUTPUT_CHARS = 8_000;

const ModToolInput = z.object({
  action: z
    .enum(['list', 'reload', 'enable', 'disable', 'rpc'])
    .describe(
      'list: show the user mods folder path and all installed mods with their status and errors. reload: rescan disk and hot-reload changed or errored mods on demand. enable/disable: turn a mod on or off by id. rpc: invoke a mod RPC method to test it.',
    ),
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
    .optional()
    .describe(
      'Mod id (required for enable, disable, rpc; optional filter for reload).',
    ),
  method: z
    .string()
    .max(80)
    .optional()
    .describe('rpc: registered RPC method name on the mod.'),
  payload: z.unknown().optional().describe('rpc: optional JSON payload.'),
});

type Input = z.infer<typeof ModToolInput>;

function formatMod(mod: ModView, ui: ModUiSnapshot): string {
  const panels = ui.panels.filter(p => p.modId === mod.id).map(p => p.title);
  const railPages = ui.railPages
    .filter(p => p.modId === mod.id)
    .map(p => p.title);

  const commands = ui.commands
    .filter(c => c.modId === mod.id)
    .map(c => c.title);

  const pills = ui.statusPills
    .filter(p => p.modId === mod.id)
    .map(p => `${p.slot}:${p.label}`);

  const parts = [
    `- ${mod.id} (${mod.name}) [${mod.scope}, ${mod.status}]`,
    `  folder: ${mod.folderPath}`,
  ];

  if (mod.error) parts.push(`  error: ${mod.error}`);
  if (mod.rpcMethods.length) parts.push(`  rpc: ${mod.rpcMethods.join(', ')}`);
  const uiParts: string[] = [];
  if (panels.length) uiParts.push(`panels=${panels.join(', ')}`);
  if (railPages.length) uiParts.push(`rail=${railPages.join(', ')}`);
  if (commands.length) uiParts.push(`commands=${commands.join(', ')}`);
  if (pills.length) uiParts.push(`pills=${pills.join(', ')}`);
  if (uiParts.length) parts.push(`  ui: ${uiParts.join(' | ')}`);
  const missingSecrets = mod.secrets
    .filter(s => s.required && !s.isSet)
    .map(s => s.key);

  if (missingSecrets.length) {
    parts.push(
      `  missing required secrets: ${missingSecrets.join(', ')} (user sets these in Settings → Mods)`,
    );
  }

  return parts.join('\n');
}

function formatList(
  view: ModsView,
  ui: ModUiSnapshot,
  filterId?: string,
): string {
  const header = [
    `User mods folder: ${view.userDir}`,
    ...(view.paused
      ? ['Note: All mods are currently paused in Settings → Mods.']
      : []),
  ];

  const mods = filterId ? view.mods.filter(m => m.id === filterId) : view.mods;

  if (filterId && mods.length === 0) {
    return `${header.join('\n')}\n\nNo mod with id "${filterId}" found.`;
  }

  if (mods.length === 0) {
    return `${header.join('\n')}\n\nNo mods installed yet.`;
  }

  return `${header.join('\n')}\n\n${mods.map(m => formatMod(m, ui)).join('\n')}`;
}

/**
 * On-demand tool for the agent to inspect, reload, toggle, and smoke-test mods
 * without needing a background file watcher.
 */
export function modAppTool(mods: ModManager): Tool {
  return toolFromDef({
    description:
      'Inspect, reload on demand, enable/disable, and test n8n Werk mods. Call list to find the user mods folder path; call reload right after creating or editing a mod to hot-reload it and check for errors.',
    schema: ModToolInput,
    run: async (input: Input) => {
      try {
        if (input.action === 'list') {
          const view = mods.view();
          const ui = mods.uiSnapshot();

          return ok(
            formatList(view, ui, input.id),
            `${view.mods.length} mod${view.mods.length === 1 ? '' : 's'}`,
          );
        }

        if (input.action === 'reload') {
          const view = await mods.refresh();
          const ui = mods.uiSnapshot();
          const target = input.id
            ? view.mods.find(m => m.id === input.id)
            : undefined;

          const summary = target
            ? `${target.id}: ${target.status}`
            : `reloaded ${view.mods.length} mod${view.mods.length === 1 ? '' : 's'}`;

          return ok(formatList(view, ui, input.id), summary);
        }

        if (input.action === 'enable' || input.action === 'disable') {
          if (!input.id) return fail(`${input.action} requires a mod id.`);
          const before = mods.view().mods.find(m => m.id === input.id);
          if (!before)
            return fail(
              `Mod "${input.id}" was not found. Call reload first if you just created it.`,
            );

          if (input.action === 'enable' && !before.approved) {
            return fail(
              `Mod "${input.id}" is a workspace mod waiting for user approval. Ask the user to review and approve it in Settings → Mods.`,
            );
          }

          const view = await mods.setEnabled(
            input.id,
            input.action === 'enable',
          );

          const after = view.mods.find(m => m.id === input.id);
          const ui = mods.uiSnapshot();

          return ok(
            formatList(view, ui, input.id),
            `${input.id}: ${after?.status ?? input.action}`,
          );
        }

        if (input.action === 'rpc') {
          if (!input.id) return fail('rpc requires a mod id.');
          if (!input.method) return fail('rpc requires a method name.');
          const value = await mods.callRpc(
            input.id,
            input.method,
            input.payload,
          );

          const serialized =
            value === undefined
              ? 'undefined'
              : (JSON.stringify(value, null, 2) ?? 'undefined');

          const clipped =
            serialized.length > MAX_RPC_OUTPUT_CHARS
              ? `${serialized.slice(0, MAX_RPC_OUTPUT_CHARS)}\n… (truncated)`
              : serialized;

          return ok(clipped, `${input.id}.${input.method}()`);
        }

        return fail('Unknown action.');
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  });
}
