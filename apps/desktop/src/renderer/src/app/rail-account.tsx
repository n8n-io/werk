import {
  Loader2Icon,
  LogOutIcon,
  SlidersHorizontalIcon,
  UserIcon,
} from 'lucide-react';
import {useState} from 'react';

import {
  AccountErrorBanner,
  SyncProgressBar,
} from '@/components/account-sync-status';
import {GoogleMark} from '@/components/google-mark';
import {Button} from '@/components/ui/button';
import {menuItemClass, menuSeparatorClass} from '@/components/ui/menu-styles';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {useFeatureFlag} from '@/features/feature-flags';
import {
  accountInitial,
  formatAccountError,
  isCloudActive,
  setAccountStatus,
  useAccountStatus,
} from '@/lib/account';
import {local} from '@/lib/host';
import {useRailNames} from '@/lib/rail-names';
import {cn} from '@/lib/utils';

/**
 * Quiet account button at the foot of the rail, below Settings: hidden when Cloud mode is off and the user is
 * signed out, or on web. Opens a popover with Google sign-in (signed out) or account menu + sign-out (signed in).
 */
export function RailAccountButton({
  onOpenAccountSettings,
}: {
  onOpenAccountSettings: () => void;
}) {
  const cloudMode = useFeatureFlag('cloud');
  const showNames = useRailNames();
  const status = useAccountStatus();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<{
    signedIn: boolean;
    message: string;
  } | null>(null);

  if (!local() || !status) return null;
  if (!cloudMode && !status.signedIn) return null;

  const signedIn = status.signedIn;
  const pendingInitialSync = signedIn && !isCloudActive(status);
  const working = busy || Boolean(status.busy);
  const shownError =
    (localError?.signedIn === signedIn ? localError.message : null) ||
    status.error;

  const setError = (message: string | null) =>
    setLocalError(message ? {signedIn, message} : null);

  const displayName =
    status.account?.name || status.account?.email || 'Account';

  const initial = accountInitial(status.account);

  let signInLabel = 'Continue with Google';
  if (status.busy === 'signing-in') signInLabel = 'Waiting for browser…';
  else if (status.busy === 'uploading') signInLabel = 'Syncing…';

  const signIn = async () => {
    const api = local();
    if (!api) return;
    setBusy(true);
    setError(null);

    try {
      const next = await api.accountSignIn();
      setAccountStatus(next);
    } catch (err) {
      setError(formatAccountError(err));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    const api = local();
    if (!api) return;
    setBusy(true);
    setError(null);

    try {
      const next = await api.accountSignOut();
      setAccountStatus(next);
    } catch (err) {
      setError(formatAccountError(err));
    } finally {
      setBusy(false);
    }
  };

  const cancelSync = async () => {
    const api = local();
    if (!api) return;
    setError(null);

    try {
      const next = await api.accountCancelSync();
      setAccountStatus(next);
    } catch (err) {
      setError(formatAccountError(err));
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        setOpen(next);
        if (!next) setError(null);
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  aria-label={signedIn ? displayName : 'Sign in'}
                  className={cn(
                    'relative flex shrink-0 cursor-pointer items-center rounded-[9px] text-muted-ink outline-none transition-[background-color,color,box-shadow] duration-(--duration-fast) ease-(--ease-out) hover:bg-[color-mix(in_oklab,var(--color-floor-hover),var(--color-ink)_7%)] hover:text-ink focus-visible:outline-3 focus-visible:outline-focus-ring focus-visible:outline-solid',
                    showNames
                      ? 'h-9 w-full justify-start pr-2.5'
                      : 'size-9 justify-center',
                    open &&
                      'bg-[color-mix(in_oklab,var(--color-surface),var(--color-ink)_9%)] text-ink shadow-(--shadow-card-edge)',
                  )}
                />
              }
            >
              <span
                className={cn(
                  'flex items-center justify-center',
                  showNames && 'size-9 shrink-0',
                )}
              >
                {signedIn ? (
                  <span className="flex size-6 items-center justify-center rounded-full border border-hairline bg-floor-hover text-[11px] font-medium text-ink">
                    {initial}
                  </span>
                ) : (
                  <UserIcon size={17} />
                )}
              </span>
              {showNames && (
                <span className="min-w-0 truncate text-[13px]">
                  {signedIn ? displayName : 'Sign in'}
                </span>
              )}
            </PopoverTrigger>
          }
        />
        <TooltipContent side="right" sideOffset={8}>
          {signedIn
            ? pendingInitialSync
              ? `${displayName} · Local (sync pending)`
              : displayName
            : 'Sign in'}
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        side="right"
        align="end"
        sideOffset={12}
        className={
          signedIn
            ? 'w-[256px] gap-0 p-1'
            : 'w-[272px] gap-0 overflow-hidden p-0'
        }
      >
        {signedIn ? (
          status.busy === 'signing-out' ? (
            <div className="px-2.5 py-2">
              <div className="flex items-center gap-2.5">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-hairline bg-floor-hover text-muted-soft">
                  <Loader2Icon size={13} className="animate-spin" />
                </span>
                <div className="min-w-0">
                  <div className="truncate type-small font-medium text-ink">
                    Signing out…
                  </div>
                  <div className="truncate type-caption text-muted-soft">
                    {status.syncProgress
                      ? 'Copying data back to this computer'
                      : 'Disconnecting cloud account'}
                  </div>
                </div>
              </div>
              {status.syncProgress && (
                <>
                  <SyncProgressBar
                    progress={status.syncProgress}
                    compact
                    className="mt-2.5"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-2.5 h-7 w-full justify-center"
                    onClick={() => void cancelSync()}
                  >
                    Skip sync
                  </Button>
                </>
              )}
              {shownError && (
                <AccountErrorBanner error={shownError} className="mt-2.5" />
              )}
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2.5 px-2.5 py-2">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-hairline bg-floor-hover text-[11px] font-medium text-ink">
                  {initial}
                </span>
                <div className="min-w-0">
                  <div className="truncate type-small font-medium text-ink">
                    {displayName}
                  </div>
                  {pendingInitialSync ? (
                    <div className="truncate type-caption text-muted-soft">
                      Local mode · Initial sync pending
                    </div>
                  ) : (
                    status.account?.email &&
                    status.account.email !== displayName && (
                      <div className="truncate type-caption text-muted-soft">
                        {status.account.email}
                      </div>
                    )
                  )}
                </div>
              </div>
              {status.syncProgress && (
                <div className="px-2.5 pb-2">
                  <SyncProgressBar progress={status.syncProgress} compact />
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-2 h-7 w-full justify-center"
                    onClick={() => void cancelSync()}
                  >
                    Cancel sync
                  </Button>
                </div>
              )}
              {shownError && (
                <AccountErrorBanner
                  error={shownError}
                  className="mx-1.5 mb-1.5"
                />
              )}
              <div className={menuSeparatorClass} />
              <button
                type="button"
                disabled={working}
                className={cn(
                  menuItemClass,
                  'cursor-pointer hover:bg-floor-hover hover:text-ink disabled:pointer-events-none disabled:opacity-50',
                )}
                onClick={() => {
                  setOpen(false);
                  onOpenAccountSettings();
                }}
              >
                <SlidersHorizontalIcon size={14} />
                Account &amp; Cloud settings
              </button>
              <button
                type="button"
                disabled={working}
                className={cn(
                  menuItemClass,
                  'cursor-pointer hover:bg-floor-hover hover:text-ink disabled:pointer-events-none disabled:opacity-50',
                )}
                onClick={() => void signOut()}
              >
                <LogOutIcon size={14} />
                Sign out
              </button>
            </>
          )
        ) : (
          <>
            <div className="px-3.5 pt-3.5 pb-3">
              <div className="type-small font-medium text-ink">
                Cloud account
              </div>
              <p className="mt-1 type-caption leading-relaxed text-muted-soft">
                Run cloud sandboxes and optionally sync threads, bots, and keys
                across devices.
              </p>
              {status.syncProgress && (
                <SyncProgressBar
                  progress={status.syncProgress}
                  compact
                  className="mt-3"
                />
              )}
              {shownError && (
                <AccountErrorBanner error={shownError} className="mt-3" />
              )}
              {status.busy === 'uploading' ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-3 h-8 w-full justify-center"
                  onClick={() => void cancelSync()}
                >
                  Skip sync
                </Button>
              ) : (
                <Button
                  className="mt-3 h-8 w-full justify-center gap-2"
                  disabled={working}
                  onClick={() => void signIn()}
                >
                  {working ? (
                    <Loader2Icon size={14} className="animate-spin" />
                  ) : (
                    <GoogleMark size={14} />
                  )}
                  {signInLabel}
                </Button>
              )}
            </div>
            <div className="border-t border-hairline-soft bg-surface-card px-3.5 py-2 type-caption text-muted-soft">
              Optional · sync anytime in Settings
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
