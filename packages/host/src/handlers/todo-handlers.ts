import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';
import {requireProjects} from '../issues/projects-flag';
import {threadOwnSettings} from '../threads/thread-defaults';
import type {WorktreeService} from '../worktrees/worktree-service';

type TodoHandlers = Pick<
  Handlers,
  | 'todosSnapshot'
  | 'todosSync'
  | 'todosCreate'
  | 'todosUpdate'
  | 'todosDelete'
  | 'todosRunInLoop'
  | 'todosReply'
  | 'todosMoveThread'
  | 'todosUnlinkThread'
  | 'todosPostComment'
  | 'todosUpdateSource'
>;

function requireTodos(ctx: AppContext): void {
  if (!ctx.settings.featureFlag('todos')) {
    throw new Error(
      'Tasks is turned off. Enable it in Settings → Feature flags.',
    );
  }
}

export function projectTaskStarter(
  ctx: AppContext,
  worktrees: Pick<WorktreeService, 'create'>,
): Handlers['startProjectTask'] {
  const starting = new Set<string>();

  return async (projectId, groupId, taskId, branch, title) => {
    const {store, settings, todos} = ctx;

    const check = () => {
      requireProjects(ctx);
      requireTodos(ctx);
      const group = store
        .project(projectId)
        ?.groups?.find(g => g.id === groupId);

      if (!group?.taskIds?.includes(taskId))
        throw new Error('Task is no longer linked to this project.');
      if (ctx.bots.ofProject(projectId))
        throw new Error('A bot has just the one conversation.');
      todos.checkProjectTask(taskId, title);
    };

    if (starting.has(taskId)) throw new Error('Task is already starting.');
    starting.add(taskId);

    try {
      check();
      const placement = ctx.effectivePlacement('local');
      const {worktreeId, message} = await worktrees.create(
        projectId,
        {branch, placement},
        false,
      );

      if (!worktreeId) throw new Error(message || 'Could not create worktree.');

      let threadId: string | undefined;

      try {
        check();
        store.moveWorktreesToGroup(projectId, groupId, [worktreeId]);
        const modelId = settings.modelFor(null)?.id;
        threadId = store.createThread(
          projectId,
          title.slice(0, 200),
          modelId,
          worktreeId,
          placement,
          threadOwnSettings(settings, modelId),
        ).id;

        await todos.attachProjectThread(taskId, threadId);
      } catch (error) {
        if (threadId) store.deleteThread(threadId);
        // Setup hooks may have written files, so keep the checkout.
        ctx.broadcastWorkspace();
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(reason + ' Worktree retained on ' + branch + '.');
      }

      ctx.broadcastWorkspace();
      ctx.activate(projectId, threadId);

      return threadId;
    } finally {
      starting.delete(taskId);
    }
  };
}

export function todoHandlers(ctx: AppContext): TodoHandlers {
  return {
    todosSnapshot: () => {
      requireTodos(ctx);

      return ctx.todos.snapshot();
    },
    todosSync: source => {
      requireTodos(ctx);

      return Promise.resolve(ctx.todos.sync(source)).then(result => {
        ctx.telemetry?.track('todo_action', {
          action: 'synced',
          ...(source ? {source} : {}),
        });

        return result;
      });
    },
    todosCreate: input => {
      requireTodos(ctx);

      return Promise.resolve(ctx.todos.create(input)).then(result => {
        ctx.telemetry?.track('todo_action', {action: 'created'});

        return result;
      });
    },
    todosUpdate: input => {
      requireTodos(ctx);

      return Promise.resolve(ctx.todos.update(input)).then(result => {
        ctx.telemetry?.track('todo_action', {action: 'updated'});

        return result;
      });
    },
    todosDelete: id => {
      requireTodos(ctx);

      return Promise.resolve(ctx.todos.delete(id)).then(result => {
        ctx.telemetry?.track('todo_action', {action: 'deleted'});

        return result;
      });
    },
    todosRunInLoop: (id, projectId, forceNew) => {
      requireTodos(ctx);

      return Promise.resolve(ctx.todos.runInLoop(id, projectId, forceNew)).then(
        result => {
          ctx.telemetry?.track('todo_action', {action: 'run_in_loop'});

          return result;
        },
      );
    },
    todosReply: (id, text) => {
      requireTodos(ctx);

      return Promise.resolve(ctx.todos.reply(id, text)).then(result => {
        ctx.telemetry?.track('todo_action', {action: 'replied'});

        return result;
      });
    },
    todosMoveThread: (id, targetProjectId) => {
      requireTodos(ctx);

      return Promise.resolve(ctx.todos.moveThread(id, targetProjectId)).then(
        result => {
          ctx.telemetry?.track('todo_action', {action: 'moved'});

          return result;
        },
      );
    },
    todosUnlinkThread: id => {
      requireTodos(ctx);

      return Promise.resolve(ctx.todos.unlinkThread(id)).then(result => {
        ctx.telemetry?.track('todo_action', {action: 'unlinked'});

        return result;
      });
    },
    todosPostComment: (id, body) => {
      requireTodos(ctx);

      return Promise.resolve(ctx.todos.postComment(id, body)).then(result => {
        ctx.telemetry?.track('todo_action', {action: 'comment_posted'});

        return result;
      });
    },
    todosUpdateSource: input => {
      requireTodos(ctx);
      const res = ctx.todos.updateSource(input);
      ctx.telemetry?.track('todo_action', {
        action: 'source_updated',
        source: input.id,
      });

      return res;
    },
  };
}
