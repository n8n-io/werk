import type {Handlers} from '@n8n-werk/host';

import type {AccountManager, StoredAccountSession} from '../account';

type AccountHandlers = Pick<
  Handlers,
  | 'accountStatus'
  | 'accountSignIn'
  | 'accountSignOut'
  | 'accountDismissUnexpectedSignOut'
  | 'accountSetServerUrl'
  | 'accountSetAutoSync'
  | 'accountSyncUpload'
  | 'accountSyncDownload'
  | 'accountCancelSync'
  | 'accountCancelSignIn'
  | 'accountStorageUsage'
  | 'accountOptimizeStorage'
  | 'syncGhToken'
>;

export interface AccountHandlerHooks {
  beforeExportLocal: () => Promise<void>;
  rollbackLocal: () => Promise<void>;
  onSignedIn: (session: StoredAccountSession) => Promise<void>;
  onSignedOut: () => Promise<void>;
}

export function accountHandlers(
  account: AccountManager,
  hooks: AccountHandlerHooks,
): AccountHandlers {
  return {
    accountStatus() {
      return account.status();
    },

    accountSetServerUrl(serverUrl) {
      return account.setServerUrl(serverUrl);
    },

    accountSetAutoSync(enabled) {
      return account.setAutoSync(enabled);
    },

    accountSignIn(serverUrl) {
      return account.signIn(serverUrl, {
        beforeExportLocal: hooks.beforeExportLocal,
        rollbackLocal: hooks.rollbackLocal,
        onSignedIn: hooks.onSignedIn,
      });
    },

    accountSignOut() {
      return account.signOut({
        onSignedOut: hooks.onSignedOut,
      });
    },

    accountDismissUnexpectedSignOut() {
      return account.dismissUnexpectedSignOut();
    },

    accountSyncUpload() {
      return account.startSyncUpload({
        beforeExportLocal: hooks.beforeExportLocal,
        rollbackLocal: hooks.rollbackLocal,
        onSignedIn: hooks.onSignedIn,
      });
    },

    accountSyncDownload() {
      return account.startSyncDownload({
        beforeExportLocal: hooks.beforeExportLocal,
        rollbackLocal: hooks.rollbackLocal,
      });
    },

    accountCancelSync() {
      return account.cancelSync();
    },

    accountCancelSignIn() {
      return account.cancelSignIn();
    },

    accountStorageUsage() {
      return account.storageUsage();
    },

    accountOptimizeStorage() {
      return account.optimizeStorage();
    },

    syncGhToken() {
      return account.syncGhToken(true);
    },
  };
}
