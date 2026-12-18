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
>;

export function modHandlers(
  ctx: Pick<AppContext, 'mods' | 'env'>,
): ModHandlers {
  return {
    modsList: () => ctx.mods.view(),
    modsRefresh: () => ctx.mods.refresh(),
    modsSetEnabled: ({id, enabled}) => ctx.mods.setEnabled(id, enabled),
    modsApprove: (id, enable) => ctx.mods.approve(id, enable),
    modsSetGroup: ({id, groupId}) => ctx.mods.setGroup(id, groupId),
    modsSetSecrets: ({id, secrets}) => ctx.mods.setSecrets(id, secrets),
    modsRemove: id => ctx.mods.remove(id),
    modsSetPaused: paused => ctx.mods.setPaused(paused),
    modsCreateGroup: ({name}) => ctx.mods.createGroup(name),
    modsRenameGroup: ({id, name}) => ctx.mods.renameGroup(id, name),
    modsDeleteGroup: id => ctx.mods.deleteGroup(id),
    modsSetGroupEnabled: ({id, enabled}) =>
      ctx.mods.setGroupEnabled(id, enabled),
    modsOpenFolder: async id => {
      const target = ctx.mods.folderPath(id);
      await ctx.env.desktop?.openPath(target);
    },
    modsRpc: ({id, method, payload}) => ctx.mods.callRpc(id, method, payload),
  };
}
