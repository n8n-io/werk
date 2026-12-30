import {
  BoardStage,
  StageAppAccess,
  StageTools,
  WorkspaceBoard,
} from '@n8n-werk/protocol/host-api/board';
import type {FlowOrigin} from '@n8n-werk/protocol/host-api/flows';
import type {
  ModFlowChange,
  ModPermission,
} from '@n8n-werk/protocol/host-api/mods';
import {z} from 'zod';

import type {
  HostModContext,
  ModFlow,
  ModFlowStage,
  ModFlowTask,
  ModFlowTaskFilter,
} from './types';

/** The host's side of `ctx.flows`. It has no say in who may ask: that's checked here, before it's called. */
export interface ModFlowsBridge {
  flow(workspaceId: string): ModFlow | undefined;
  /**
   * What giving a workspace these stages changes, for the user to agree to, with `seen` to hold on to until they have.
   * Undefined when it has them already.
   */
  compare(
    workspaceId: string,
    stages: ModFlowStage[],
  ): {change: ModFlowChange; seen: string} | undefined;
  /** Refused when the workspace's stages are no longer the ones that were `seen`. */
  apply(
    workspaceId: string,
    stages: ModFlowStage[],
    seen: string,
  ): Promise<void>;
  send(input: {
    workspaceId: string;
    title: string;
    prompt?: string;
    origin: FlowOrigin;
  }): Promise<ModFlowTask>;
  /** Every task there is or was, as this mod sees it. */
  tasks(modId: string): ModFlowTask[];
}

interface CreateModFlowsApiOptions {
  modId: string;
  modName: string;
  bridge?: ModFlowsBridge;
  hasPerm: (perm: ModPermission) => boolean;
  requirePerm: (perm: ModPermission) => void;
  /** Whether the mod runs, and is turned on for the workspace. */
  isEnabled: (workspaceId: string) => boolean;
  /** Whether it's answering something the user did. */
  isHandling: () => boolean;
  confirm: (change: ModFlowChange) => Promise<boolean>;
  /** Calls one of the mod's handlers, which may fail. */
  run: (handler: unknown, fn: () => void | Promise<void>) => void;
}

// Strict all the way down: with a typo left out silently, a stage would run without the limit its author meant.
const Stage = BoardStage.omit({rules: true})
  .extend({
    tools: StageTools.extend({
      apps: z.record(z.string().min(1).max(200), StageAppAccess.strict()),
    })
      .strict()
      .optional(),
  })
  .strict();

const FlowInput = z
  .object({stages: z.array(Stage).min(1).max(12)})
  .strict()
  .refine(({stages}) => WorkspaceBoard.safeParse({stages}).success, {
    message: 'every stage needs an id of its own',
  });

const SendInput = z
  .object({
    workspaceId: z.string().min(1).max(200),
    title: z
      .string()
      .transform(t => t.replace(/\s+/g, ' ').trim())
      .pipe(z.string().min(1).max(400)),
    prompt: z.string().max(20_000).optional(),
    key: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

function parse<T extends z.ZodType>(
  schema: T,
  input: unknown,
  what: string,
): z.output<T> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  const at = issue?.path.join('.');

  throw new Error(
    `${what}: ${at ? `${at}: ` : ''}${issue?.message ?? 'not what was expected'}`,
  );
}

/** What a mod is told about: anything else that changes on a task isn't news. */
const news = ({title, stage, state, text}: ModFlowTask) =>
  JSON.stringify([title, stage.id, state, text]);

/**
 * Builds `ctx.flows` for one active mod. A mod can start work and watch it, but there's nothing here to approve it, move
 * it or skip a stage with, and a workspace's stages only change once the user has read them and said yes.
 */
export function createModFlowsApi(opts: CreateModFlowsApiOptions): {
  api: HostModContext['flows'];
  /** Something about the tasks may have changed. */
  changed: () => void;
} {
  const {modId, modName, hasPerm, requirePerm, isEnabled} = opts;
  type Handler = (task: ModFlowTask) => void | Promise<void>;
  const handlers = new Set<Handler>();
  /** What the handlers were told last, by task. */
  let told: Map<string, string> | undefined;

  const bridge = (what: string): ModFlowsBridge => {
    if (!opts.bridge)
      throw new Error(`${what} is not available in this host environment.`);

    return opts.bridge;
  };

  const place = (what: string, workspaceId: unknown): string => {
    if (typeof workspaceId !== 'string' || !workspaceId.trim())
      throw new Error(`${what}: workspaceId must be a non-empty string.`);
    if (!isEnabled(workspaceId))
      throw new Error(
        `${what}: this mod isn't turned on for the workspace "${workspaceId}".`,
      );

    return workspaceId;
  };

  /** A mod that may only send tasks sees its own. */
  const mayRead = () => {
    if (!hasPerm('flows.send')) requirePerm('flows.read');
  };

  /** What its permissions let it see, also where the user turned it off for now. */
  const permitted = (): ModFlowTask[] =>
    (opts.bridge?.tasks(modId) ?? []).filter(
      t => t.mine || hasPerm('flows.read'),
    );

  const snapshot = (tasks: ModFlowTask[]) =>
    new Map(tasks.map(t => [t.id, news(t)]));

  return {
    api: {
      get: workspaceId => {
        requirePerm('flows.read');

        return bridge('flows.get').flow(place('flows.get', workspaceId));
      },
      setUp: async (workspaceId, flow) => {
        requirePerm('flows.setup');

        // It opens a dialog over what the user is doing, so only in answer to something.
        if (!opts.isHandling())
          throw new Error(
            'flows.setUp only works while the mod handles a command, menu item or RPC call.',
          );
        const host = bridge('flows.setUp');
        const id = place('flows.setUp', workspaceId);
        const {stages} = parse(FlowInput, flow, 'flows.setUp');
        const plan = host.compare(id, stages);
        if (!plan) return true;
        if (!(await opts.confirm(plan.change))) return false;
        // The user may have turned the mod off for this workspace while it asked.
        await host.apply(place('flows.setUp', id), stages, plan.seen);

        return true;
      },
      send: async input => {
        requirePerm('flows.send');
        const host = bridge('flows.send');
        const {key, workspaceId, ...task} = parse(
          SendInput,
          input,
          'flows.send',
        );

        return host.send({
          ...task,
          workspaceId: place('flows.send', workspaceId),
          origin: {modId, name: modName, ...(key !== undefined && {key})},
        });
      },
      tasks: (filter: ModFlowTaskFilter = {}) => {
        mayRead();
        const key = filter.key?.trim();

        return permitted().filter(
          t =>
            isEnabled(t.workspaceId) &&
            (filter.workspaceId === undefined ||
              t.workspaceId === filter.workspaceId) &&
            (key === undefined || t.key === key) &&
            (!filter.open || (t.state !== 'done' && t.state !== 'removed')),
        );
      },
      onChange: fn => {
        mayRead();
        if (typeof fn !== 'function')
          throw new Error('flows.onChange: callback must be a function.');
        told ??= snapshot(permitted());
        handlers.add(fn);

        return () => {
          handlers.delete(fn);
          if (handlers.size === 0) told = undefined;
        };
      },
    },
    changed: () => {
      if (handlers.size === 0) return;
      // A handler may unsubscribe while it's told, which clears `told`, so this goes by what it was at the start.
      const before = told;
      const tasks = permitted();
      const now = snapshot(tasks);
      told = now;

      for (const task of tasks) {
        if (before?.get(task.id) === now.get(task.id)) continue;
        // Kept track of all the same, so turning the mod on again there doesn't make old changes news.
        if (!isEnabled(task.workspaceId)) continue;
        for (const fn of handlers) opts.run(fn, () => fn({...task}));
      }
    },
  };
}
