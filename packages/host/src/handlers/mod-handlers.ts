import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';

type ModHandlers = Pick<
  Handlers,
  | 'modsList'
  | 'modsRefresh'
  | 'modsSetEnabled'
  | 'modsApprove'
  | 'modsSetGroup'
  | 'modsSetSecrets'
  | 'modsRemove'
  | 'modsSetPaused'
  | 'modsCreateGroup'
  | 'modsRenameGroup'
  | 'modsDeleteGroup'
  | 'modsSetGroupEnabled'
  | 'modsOpenFolder'
  | 'modsRpc'
  | 'modsUiList'
  | 'modsUiRender'
  | 'modsUiAction'
>;

function requireMods(ctx: Pick<AppContext, 'settings'>): void {
  if (!ctx.settings.featureFlag('mods')) {
    throw new Error(
      'Mods is turned off. Enable it in Settings → Feature flags.',
    );
  }
}

export function modHandlers(
  ctx: Pick<AppContext, 'mods' | 'env' | 'settings'>,
): ModHandlers {
  return {
    modsList: () => {
      requireMods(ctx);

      return ctx.mods.view();
    },
    modsRefresh: () => {
      requireMods(ctx);

      return ctx.mods.refresh();
    },
    modsSetEnabled: ({id, enabled}) => {
      requireMods(ctx);

      return ctx.mods.setEnabled(id, enabled);
    },
    modsApprove: (id, enable) => {
      requireMods(ctx);

      return ctx.mods.approve(id, enable);
    },
    modsSetGroup: ({id, groupId}) => {
      requireMods(ctx);

      return ctx.mods.setGroup(id, groupId);
    },
    modsSetSecrets: ({id, secrets}) => {
      requireMods(ctx);

      return ctx.mods.setSecrets(id, secrets);
    },
    modsRemove: id => {
      requireMods(ctx);

      return ctx.mods.remove(id);
    },
    modsSetPaused: paused => {
      requireMods(ctx);

      return ctx.mods.setPaused(paused);
    },
    modsCreateGroup: ({name}) => {
      requireMods(ctx);

      return ctx.mods.createGroup(name);
    },
    modsRenameGroup: ({id, name}) => {
      requireMods(ctx);

      return ctx.mods.renameGroup(id, name);
    },
    modsDeleteGroup: id => {
      requireMods(ctx);

      return ctx.mods.deleteGroup(id);
    },
    modsSetGroupEnabled: ({id, enabled}) => {
      requireMods(ctx);

      return ctx.mods.setGroupEnabled(id, enabled);
    },
    modsOpenFolder: async id => {
      requireMods(ctx);
      const target = ctx.mods.folderPath(id);
      await ctx.env.desktop?.openPath(target);
    },
    modsRpc: ({id, method, payload}) => {
      requireMods(ctx);

      return ctx.mods.callRpc(id, method, payload);
    },
    modsUiList: () => {
      requireMods(ctx);

      return ctx.mods.uiSnapshot();
    },
    modsUiRender: input => {
      requireMods(ctx);

      return ctx.mods.renderUi(input);
    },
    modsUiAction: input => {
      requireMods(ctx);

      return ctx.mods.runUiAction(input);
    },
  };
}
