import {isDeepStrictEqual} from 'node:util';

import type {BoardStage} from '@n8n-werk/protocol/host-api/board';
import type {FlowItem, FlowOrigin} from '@n8n-werk/protocol/host-api/flows';

import type {AppContext} from '../app-context';
import {boardService} from '../board/board-service';
import {stageBotsFor} from '../board/stages';
import type {ModFlowsBridge} from '../mods/mod-flows';
import type {ModFlowStage, ModFlowTask} from '../mods/types';
import type {StoredWorkspace} from '../stores/workspace-store';

/** Tasks one mod can start in an hour. Each is an agent at work, so a mod that loops mustn't start them without end. */
export const MAX_MOD_TASKS_PER_HOUR = 30;

const HOUR_MS = 60 * 60 * 1000;

/** A stage without what the user allowed in it, which is theirs and no mod's business. */
const withoutRules = ({rules: _rules, ...stage}: BoardStage): ModFlowStage =>
  stage;

const listed = (words: string[]) =>
  words.length < 2
    ? words.join('')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** What a workspace's stages would no longer do the way they do now, in plain words. */
function changesOf(
  before: readonly BoardStage[],
  after: readonly ModFlowStage[],
  reviewers: (stageId: string) => string[],
): string[] {
  const each = before.flatMap((old): string[] => {
    const now = after.find(s => s.id === old.id);

    if (!now) {
      const reviews = reviewers(old.id);
      const lost = [
        ...(old.gate === 'you' ? ['your approval'] : []),
        ...(old.checks?.length
          ? [`its checks (${old.checks.join(', ')})`]
          : []),
        ...(reviews.length ? [`the review by ${listed(reviews)}`] : []),
      ];

      return [
        `“${old.name}” goes away${lost.length ? `, and with it ${listed(lost)}` : ''}.`,
      ];
    }

    const unchecked = (old.checks ?? []).filter(c => !now.checks?.includes(c));

    return [
      ...(old.gate === 'you' && now.gate !== 'you'
        ? [`“${now.name}” no longer asks for your approval.`]
        : []),
      ...(unchecked.length
        ? [`“${now.name}” no longer runs ${listed(unchecked)}.`]
        : []),
      ...(old.tools && !now.tools
        ? [`“${now.name}” may use every app and tool.`]
        : old.tools && !isDeepStrictEqual(old.tools, now.tools)
          ? [`What “${now.name}” may use changes.`]
          : []),
      ...(old.prompt.trim() !== now.prompt.trim()
        ? [`“${now.name}” gets new instructions.`]
        : []),
    ];
  });

  const kept = before.map(s => s.id).filter(id => after.some(s => s.id === id));
  const order = after.map(s => s.id).filter(id => kept.includes(id));

  return isDeepStrictEqual(kept, order)
    ? each
    : [...each, 'The steps come in a different order.'];
}

/** `ctx.flows` for mods, on the board and flows the app has. */
export function modFlowsBridge(ctx: AppContext): ModFlowsBridge {
  /** Tasks being put on the board, by mod, workspace and key: one that's asked for twice at once is one task. */
  const sending = new Map<string, Promise<ModFlowTask>>();
  /** The sends that haven't come back yet. */
  const underWay = new Set<FlowOrigin>();

  function workspaceFor(workspaceId: string): StoredWorkspace {
    if (!ctx.settings.featureFlag('board'))
      throw new Error(
        'Flows are off. The user can turn on Board in Settings → Feature flags.',
      );
    const project = ctx.store.workspace(workspaceId);
    if (!project || ctx.bots.ofWorkspace(workspaceId))
      throw new Error(`There is no workspace with id "${workspaceId}".`);

    return project;
  }

  const seen = ({board}: StoredWorkspace) =>
    JSON.stringify([
      (board?.stages ?? []).map(withoutRules),
      Boolean(board?.flow?.enabled),
    ]);

  function taskOf(item: FlowItem, modId: string): ModFlowTask {
    const open = item.status !== 'done' && item.status !== 'cancelled';
    // Only the computer that runs a task knows what its agent is doing.
    const now = open ? ctx.flows.standing(item.threadId) : undefined;
    const mine = item.origin?.modId === modId;
    const stage = item.flow.stages.find(s => s.id === item.stageId);

    return {
      id: item.id,
      threadId: item.threadId,
      workspaceId: item.workspaceId,
      title: item.title,
      ...(mine && item.origin?.key !== undefined && {key: item.origin.key}),
      mine,
      stage: {id: item.stageId, name: stage?.name ?? item.stageId},
      state: !open
        ? item.status === 'done'
          ? 'done'
          : 'removed'
        : (now?.state ?? (item.status === 'waiting' ? 'needs-you' : 'working')),
      ...(now?.text && {text: now.text}),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }

  async function start(
    input: Parameters<ModFlowsBridge['send']>[0],
  ): Promise<ModFlowTask> {
    const {origin, ...task} = input;
    const {modId} = origin;
    const since = Date.now() - HOUR_MS;
    const recent = ctx.flows
      .items()
      .filter(i => i.origin?.modId === modId && i.createdAt > since);

    // One that's saved is still on its way until its agent has been told, and has the same origin: it counts once.
    const waiting = [...underWay].filter(
      o => o.modId === modId && !recent.some(i => i.origin === o),
    );

    if (recent.length + waiting.length >= MAX_MOD_TASKS_PER_HOUR)
      throw new Error(
        `A mod can start ${MAX_MOD_TASKS_PER_HOUR} tasks an hour, and this one has. Try again later.`,
      );

    underWay.add(origin);

    try {
      const {threadId} = await boardService(ctx).sendToBoard(task, {origin});

      return taskOf(ctx.flows.itemOf(threadId)!, modId);
    } finally {
      underWay.delete(origin);
    }
  }

  const sentBefore = (workspaceId: string, {modId, key}: FlowOrigin) =>
    ctx.flows
      .items()
      .find(
        i =>
          i.workspaceId === workspaceId &&
          i.origin?.modId === modId &&
          i.origin.key === key,
      );

  return {
    flow(workspaceId) {
      const board = ctx.store.workspace(workspaceId)?.board;
      if (!board?.flow?.enabled || !ctx.settings.featureFlag('board'))
        return undefined;

      return {
        workspaceId,
        stages: structuredClone(board.stages.map(withoutRules)),
        paused: Boolean(board.flow.paused),
      };
    },

    compare(workspaceId, stages) {
      const project = workspaceFor(workspaceId);
      if (ctx.env.cloudOnly)
        throw new Error("Flows run on the user's own computer, not here.");
      const {board} = project;
      const before = board?.stages ?? [];
      if (
        board?.flow?.enabled &&
        isDeepStrictEqual(before.map(withoutRules), stages)
      )
        return undefined;

      return {
        change: {
          workspaceName: project.name,
          stages,
          replaces: before.length > 0,
          changes: changesOf(before, stages, id =>
            stageBotsFor(ctx, workspaceId, id).map(b => b.name),
          ),
        },
        seen: seen(project),
      };
    },

    async apply(workspaceId, stages, was) {
      const project = workspaceFor(workspaceId);
      if (seen(project) !== was)
        throw new Error(
          `The flow in "${project.name}" changed while the user was reading. Ask them again.`,
        );
      const before = new Map(project.board?.stages.map(s => [s.id, s]));

      boardService(ctx).updateBoardConfig({
        workspaceId,
        board: {
          ...project.board,
          // What the user always allows was about the stage they knew, so it only stays with one that is the same.
          stages: stages.map(stage => {
            const old = before.get(stage.id);

            return old?.rules && isDeepStrictEqual(withoutRules(old), stage)
              ? {...stage, rules: old.rules}
              : stage;
          }),
        },
      });

      await ctx.flows.configure({workspaceId, enabled: true});
    },

    async send(input) {
      const {workspaceId, origin} = input;
      workspaceFor(workspaceId);
      if (origin.key === undefined) return start(input);
      const before = sentBefore(workspaceId, origin);
      if (before) return taskOf(before, origin.modId);
      const id = JSON.stringify([origin.modId, workspaceId, origin.key]);
      const already = sending.get(id);
      if (already) return already;
      const sent = start(input).finally(() => sending.delete(id));
      sending.set(id, sent);

      return sent;
    },

    tasks: modId =>
      ctx.flows
        .items()
        .map(i => taskOf(i, modId))
        .sort((a, b) => b.createdAt - a.createdAt),
  };
}
