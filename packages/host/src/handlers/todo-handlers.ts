import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';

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
