import {CircleAlertIcon, Loader2Icon, LogInIcon} from 'lucide-react';
import {useEffect, useState} from 'react';

import {startSignIn} from '@/app/sign-in';
import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  formatAccountError,
  setAccountStatus,
  useAccountStatus,
} from '@/lib/account';
import {local} from '@/lib/host';
import {
  clearPendingWebSignOut,
  getPendingWebSignOut,
  UNEXPECTED_SIGN_OUT_EVENT,
  type UnexpectedSignOutDetail,
} from '@/lib/web-session';

/**
 * Modal shown whenever an active session ends unexpectedly (server-side revocation, DB reset, or desktop keychain
 * unlock failure). Explains what happened and gives the user a direct path to sign back in.
 */
export function UnexpectedSignOutDialog(): React.JSX.Element | null {
  const isDesktop = Boolean(local());
  const accountStatus = useAccountStatus();
  const [webNotice, setWebNotice] = useState<UnexpectedSignOutDetail | null>(
    () => (isDesktop ? null : getPendingWebSignOut()),
  );

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isDesktop) return;

    const handle = (event: Event) => {
      const detail = (event as CustomEvent<UnexpectedSignOutDetail>).detail;
      if (detail) setWebNotice(detail);
    };

    window.addEventListener(UNEXPECTED_SIGN_OUT_EVENT, handle);

    return () => window.removeEventListener(UNEXPECTED_SIGN_OUT_EVENT, handle);
  }, [isDesktop]);

  let notice: {reason: string; email?: string} | null = null;

  if (isDesktop) {
    if (accountStatus?.unexpectedSignOut) {
      notice = {
        reason: accountStatus.unexpectedSignOut.reason,
        email: accountStatus.unexpectedSignOut.email,
      };
    }
  } else {
    notice = webNotice;
  }

  if (!notice) return null;

  const dismissDesktop = async () => {
    const api = local();
    if (!api) return;
    setError(null);

    try {
      const next = await api.accountDismissUnexpectedSignOut();
      setAccountStatus(next);
    } catch {
      // Best-effort dismiss.
    }
  };

  const cancelSignIn = async () => {
    const api = local();
    if (!api) return;
    setError(null);

    try {
      const next = await api.accountCancelSignIn();
      setAccountStatus(next);
    } catch (err) {
      setError(formatAccountError(err));
    }
  };

  const signInAgain = async () => {
    setBusy(true);
    setError(null);

    if (isDesktop) {
      const api = local();

      if (!api) {
        setBusy(false);

        return;
      }

      try {
        const next = await api.accountSignIn();
        setAccountStatus(next);
      } catch (err) {
        setError(formatAccountError(err));
      } finally {
        setBusy(false);
      }

      return;
    }

    if (webNotice?.provider === 'google' || webNotice?.provider === 'local') {
      try {
        await startSignIn('');
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      }

      return;
    }

    clearPendingWebSignOut();
    location.reload();
  };

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open && isDesktop && !busy) void dismissDesktop();
      }}
    >
      <DialogContent
        showCloseButton={isDesktop && !busy}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-floor-hover text-ink">
              <CircleAlertIcon size={16} />
            </span>
            <DialogTitle className="pr-6">You were signed out</DialogTitle>
          </div>
          <DialogDescription className="pt-2">
            {notice.reason ||
              'Your cloud session expired. Your local threads and settings stay on this computer — sign in again to resume cloud sync and sandboxes.'}
          </DialogDescription>
        </DialogHeader>

        {notice.email && (
          <p className="rounded-lg border border-hairline bg-floor px-3 py-2 type-small text-muted-ink">
            Account: <span className="text-ink">{notice.email}</span>
          </p>
        )}

        {error && (
          <p role="alert" className="type-small text-error-ink">
            {error}
          </p>
        )}

        <DialogFooter>
          {isDesktop ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void dismissDesktop()}
            >
              Dismiss
            </Button>
          ) : (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                clearPendingWebSignOut();
                location.reload();
              }}
            >
              Go to sign-in
            </Button>
          )}
          {isDesktop && accountStatus?.busy === 'signing-in' && (
            <Button variant="outline" onClick={() => void cancelSignIn()}>
              Cancel
            </Button>
          )}
          <Button disabled={busy} onClick={() => void signInAgain()}>
            {busy ? (
              <>
                <Loader2Icon size={14} className="animate-spin" />
                Signing in…
              </>
            ) : (
              <>
                <LogInIcon size={14} />
                Sign in again
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
