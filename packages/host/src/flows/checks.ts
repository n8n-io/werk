import {checkRules} from '@n8n-werk/core';
import type {PermissionRule} from '@n8n-werk/protocol';
import {rulesForWorkspace} from '@n8n-werk/protocol';
import type {
  FlowCheckResult,
  FlowItem,
} from '@n8n-werk/protocol/host-api/flows';

import type {AppContext} from '../app-context';
import {stripAnsi} from '../scripts/script-runner';

/** Long enough for a full test run, short enough that a command waiting for input doesn't hold a card for good. */
const CHECK_LIMIT_MS = 20 * 60_000;
/** What the agent gets of a failing check: the end, where the errors and the totals are. */
const MAX_OUTPUT = 6_000;

/** Runs one of a stage's checks for a card. Rejects only when the command couldn't be run at all. */
export type RunCheck = (
  ctx: AppContext,
  item: FlowItem,
  command: string,
  opts: {signal: AbortSignal; stageRules: readonly PermissionRule[]},
) => Promise<FlowCheckResult>;

/**
 * Runs it where and how the card's agent would: in its folder, inside its sandbox. The user wrote the command, but what
 * it runs (the tests, a build script) is the agent's work, so it gets no more reach than the agent has. It leaves the
 * sandbox only where the agent may run this same command outside it without asking.
 */
export const runCheck: RunCheck = async (
  ctx,
  {workspaceId, threadId},
  command,
  {signal, stageRules},
) => {
  const {sandbox} = ctx.runtime(workspaceId, threadId);
  const {settings, store} = ctx;
  const policy = store.thread(threadId)?.policy ?? settings.policy;

  const free =
    policy === 'yolo' ||
    checkRules(
      [...stageRules, ...rulesForWorkspace(settings.rules, workspaceId)],
      {kind: 'exec', command, outsideSandbox: true},
    ) === 'allow';

  const began = Date.now();
  const {exitCode, output, timedOut} = await sandbox.exec(command, {
    signal,
    timeoutMs: CHECK_LIMIT_MS,
    ...(free && sandbox.canEscalate && {unsandboxed: true}),
  });

  const ok = exitCode === 0 && !timedOut;
  const text = stripAnsi(output).trim();

  return {
    command,
    ok,
    exitCode,
    ms: Date.now() - began,
    ...(timedOut && {timedOut}),
    ...(!ok &&
      text && {
        output: text.length > MAX_OUTPUT ? `…${text.slice(-MAX_OUTPUT)}` : text,
      }),
  };
};
