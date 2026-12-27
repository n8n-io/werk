import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';

type ScriptsHandlers = Pick<
  Handlers,
  | 'listScripts'
  | 'createScript'
  | 'updateScript'
  | 'deleteScript'
  | 'createHook'
  | 'updateHook'
  | 'deleteHook'
  | 'runScript'
  | 'stopScript'
>;

export function scriptsHandlers(ctx: AppContext): ScriptsHandlers {
  const {store, scripts} = ctx;

  return {
    listScripts(place) {
      const project = store.project(place.workspaceId);

      return {
        scripts: project?.scripts ?? [],
        hooks: project?.hooks ?? [],
        runs: scripts.runsForPlace(place),
      };
    },

    createScript(projectId, input) {
      const created = store.addProjectScript(projectId, input);
      ctx.events.push('scriptsChanged', {workspaceId: projectId});
      ctx.telemetry?.track('workspace_script_used', {
        kind: 'script',
        action: 'created',
      });

      return created;
    },

    updateScript(projectId, input) {
      const updated = store.updateProjectScript(projectId, input);
      ctx.events.push('scriptsChanged', {workspaceId: projectId});
      ctx.telemetry?.track('workspace_script_used', {
        kind: 'script',
        action: 'updated',
      });

      return updated;
    },

    deleteScript(projectId, scriptId) {
      store.removeProjectScript(projectId, scriptId);
      scripts.removeItem(projectId, scriptId);
      ctx.telemetry?.track('workspace_script_used', {
        kind: 'script',
        action: 'deleted',
      });
    },

    createHook(projectId, input) {
      const created = store.addProjectHook(projectId, input);
      ctx.events.push('scriptsChanged', {workspaceId: projectId});
      void ctx.commitWatch?.refresh();
      ctx.telemetry?.track('workspace_script_used', {
        kind: 'hook',
        action: 'created',
      });

      return created;
    },

    updateHook(projectId, input) {
      const updated = store.updateProjectHook(projectId, input);
      ctx.events.push('scriptsChanged', {workspaceId: projectId});
      void ctx.commitWatch?.refresh();
      ctx.telemetry?.track('workspace_script_used', {
        kind: 'hook',
        action: 'updated',
      });

      return updated;
    },

    deleteHook(projectId, hookId) {
      store.removeProjectHook(projectId, hookId);
      scripts.removeItem(projectId, hookId);
      void ctx.commitWatch?.refresh();
      ctx.telemetry?.track('workspace_script_used', {
        kind: 'hook',
        action: 'deleted',
      });
    },

    runScript(place, input) {
      const res = scripts.run(place, input);
      ctx.telemetry?.track('workspace_script_used', {
        kind: input.kind,
        action: 'run',
      });

      return res;
    },

    stopScript(place, input) {
      const res = scripts.stop(place, input.id);
      ctx.telemetry?.track('workspace_script_used', {
        kind: input.kind,
        action: 'stopped',
      });

      return res;
    },
  };
}
