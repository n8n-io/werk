import {isDeepStrictEqual} from 'node:util';

import {PendingAction} from '@n8n-werk/protocol';
import {Id} from '@n8n-werk/protocol/host-api/inputs';
import {
  ModStartThreadInput,
  type ModWorkspaceOverview,
} from '@n8n-werk/protocol/host-api/mods';
import {z} from 'zod';

import type {ModManagerDeps} from './mod-manager';
import type {HostModContext} from './types';

export type ModThreadAccess = Pick<
  HostModContext['threads'],
  'start' | 'message' | 'stop' | 'toolOutput'
> & {
  turn(
    id: string,
    before: number,
  ): ReturnType<HostModContext['threads']['turn']>;
  workspace(id: string): string | undefined;
  thread(id: string): {workspaceId: string; title: string} | undefined;
  overview(enabled: (id: string) => boolean): ModWorkspaceOverview;
};

// Never forward arbitrary client messages, changed tool arguments or persistent permission rules.
const Reply = z.strictObject({
  type: z.literal('approval.respond'),
  requestId: Id,
  decision: z.enum(['approve', 'reject']),
  note: z.string().max(10000).optional(),
  revised: PendingAction.optional(),
});

const Seq = z.int().min(0).max(2147483647);

export function modThreadAccess(
  deps: ModManagerDeps,
  enabled: (workspaceId: string) => boolean,
  confirm: (title: string, message: string) => Promise<void>,
): Pick<
  HostModContext['threads'],
  'start' | 'message' | 'stop' | 'turn' | 'toolOutput' | 'confirmResponse'
> &
  Pick<HostModContext['workspace'], 'overview'> {
  function access() {
    if (!deps.threadAccess) throw new Error('Thread access is unavailable.');

    return deps.threadAccess;
  }

  function workspace(id: string) {
    const name = enabled(id) ? access().workspace(id) : undefined;
    if (name === undefined)
      throw new Error('Workspace not available to this mod.');

    return name;
  }

  function target(id: string) {
    const thread = access().thread(Id.parse(id));
    if (!thread || !enabled(thread.workspaceId))
      throw new Error('Thread not available to this mod.');

    return thread;
  }

  async function confirmThread(id: string, title: string, detail = '') {
    const {workspaceId, title: name} = target(id);
    await confirm(title, `${workspace(workspaceId)} / ${name}\n${detail}`);
    if (target(id).workspaceId !== workspaceId)
      throw new Error('Thread moved during confirmation.');
  }

  function pending(id: string, requestId: string) {
    const event = deps
      .events(id)
      .findLast(
        e =>
          (e.type === 'approval.request' || e.type === 'approval.resolved') &&
          e.requestId === requestId,
      );

    if (event?.type !== 'approval.request')
      throw new Error('Approval is no longer active.');

    return event.action;
  }

  return {
    overview: () => access().overview(enabled),
    async start(input: ModStartThreadInput) {
      const parsed = ModStartThreadInput.parse(input);
      const {workspaceId, workspaceGroupId, worktreeId, policy, text} = parsed;
      const place = [workspace(workspaceId), workspaceGroupId, worktreeId]
        .filter(Boolean)
        .join(' / ');

      await confirm(
        'Start a thread?',
        `${place}\nApproval policy: ${policy ?? 'app default'}\n${text}`,
      );

      workspace(workspaceId);

      return access().start(parsed);
    },
    async message(id: string, text: string) {
      const body = ModStartThreadInput.shape.text.parse(text);
      await confirmThread(id, 'Send a message?', body);
      await access().message(id, body);
    },
    async stop(id: string) {
      target(id);
      const currentTurn = () =>
        deps.events(id).findLast(e => e.type === 'turn.started')?.seq;

      const seq = currentTurn();
      await confirmThread(id, 'Stop this thread?');
      if (seq !== currentTurn()) throw new Error('The active turn changed.');
      await access().stop(id);
    },
    async turn(id: string, before = 2147483647) {
      target(id);

      return access().turn(id, Seq.parse(before));
    },
    async toolOutput(id: string, seq: number) {
      target(id);

      return access().toolOutput(id, Seq.parse(seq));
    },
    async confirmResponse(id: string, input: unknown) {
      target(id);
      const reply = Reply.parse(input);
      const {requestId, decision, revised} = reply;
      const action = pending(id, requestId);
      if (
        revised &&
        (decision !== 'approve' ||
          action.kind !== 'question' ||
          revised.kind !== 'question' ||
          !isDeepStrictEqual(action.questions, revised.questions) ||
          (revised.skipped
            ? revised.answers !== undefined
            : revised.answers?.length !== action.questions.length))
      )
        throw new Error('Invalid question response.');
      if (action.kind === 'question' && decision === 'approve' && !revised)
        throw new Error('Missing question response.');
      await confirmThread(
        id,
        decision === 'approve'
          ? 'Approve this request?'
          : 'Reject this request?',
        JSON.stringify(revised ?? action) +
          (reply.note ? `\n${reply.note}` : ''),
      );

      if (!isDeepStrictEqual(pending(id, requestId), action))
        throw new Error('Approval changed.');
      await deps.respondApproval(id, reply);
    },
  };
}
