import {cn} from 'cn';
import {useContext, useEffect, useId, useRef, useState} from 'react';

import {TAB_ACTION, TAB_ACTION_PRIMARY} from '@/components/composer-tab';
import {ipcErrorMessage} from '@/lib/ipc-error';

import {KeyFixContext} from './key-fix';
import {TranscriptNotice} from './transcript-notice';

const linkClass =
  'cursor-pointer rounded-sm type-caption text-muted-ink underline-offset-4 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring';

/** A rejected or missing API key, as a transcript notice with a field to paste a new one. */
export function KeyErrorCard({
  text,
  offer,
  resolved,
  resends = true,
}: {
  text: string;
  offer: boolean;
  resolved?: boolean;
  /** Whether saving a key sends the failed message again; not when no message was sent, e.g. the thread can't start. */
  resends?: boolean;
}) {
  const fix = useContext(KeyFixContext);
  const id = useId();
  const [key, setKey] = useState('');
  const [checking, setChecking] = useState(false);
  // `saved` is this card's own fix, before the reply arrives; `resolved` comes from the transcript and survives reloads.
  const [saved, setVerified] = useState(false);
  const verified = saved || !!resolved;
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const canFix = offer && fix;
  const provider = fix?.provider ?? 'The provider';
  const subLabel = fix?.subscriptionLabel;
  const isSubscription = Boolean(subLabel);
  // No key at all reads differently from one the provider turned down.
  const missing = /no api key/i.test(text);
  // Saved, but sealed with a keychain key this copy can't unlock: say so, rather than that there's no key.
  const locked = missing && Boolean(fix?.keyLocked);

  const reconnectingRef = useRef(false);
  const canceledRef = useRef(false);
  const cancelFnRef = useRef(fix?.cancelSubscriptionReconnect);

  useEffect(() => {
    cancelFnRef.current = fix?.cancelSubscriptionReconnect;
  }, [fix?.cancelSubscriptionReconnect]);

  useEffect(() => {
    return () => {
      if (reconnectingRef.current) {
        canceledRef.current = true;
        reconnectingRef.current = false;
        void cancelFnRef.current?.();
      }
    };
  }, []);

  const submit = async () => {
    if (!fix || !key.trim() || checking || verified) return;
    setChecking(true);

    try {
      await fix.save(key.trim());
      setKey('');
      setError(null);
      setVerified(true);
    } catch (e) {
      setError(ipcErrorMessage(e));
    } finally {
      setChecking(false);
    }
  };

  const reconnect = async () => {
    if (!fix?.reconnectSubscription || checking || verified) return;
    canceledRef.current = false;
    reconnectingRef.current = true;
    setChecking(true);
    setError(null);

    try {
      await fix.reconnectSubscription();
      if (!canceledRef.current) setVerified(true);
    } catch (e) {
      if (!canceledRef.current) setError(ipcErrorMessage(e));
    } finally {
      reconnectingRef.current = false;
      setChecking(false);
    }
  };

  const cancelReconnect = () => {
    canceledRef.current = true;
    reconnectingRef.current = false;
    void fix?.cancelSubscriptionReconnect?.();
  };

  return (
    <TranscriptNotice
      status={verified ? 'done' : 'error'}
      title={
        isSubscription
          ? verified
            ? 'Subscription reconnected'
            : 'Subscription session expired'
          : verified
            ? 'API key verified'
            : locked
              ? "Saved API key can't be unlocked"
              : missing
                ? 'API key missing'
                : 'API key rejected'
      }
      pill={verified ? 'Connected' : undefined}
    >
      <div className="flex flex-col gap-3" aria-busy={checking}>
        {/* The line above the field keeps its text while a key is checked, so the field and button don't move. */}
        <p
          id={`${id}-error`}
          className={cn(
            'type-small text-pretty',
            // Room for a two-line failure reason, so it doesn't push the field down when it appears.
            canFix && !verified && !isSubscription && 'min-h-[2lh]',
            error && !verified ? 'text-error-ink' : 'text-muted-ink',
          )}
        >
          {isSubscription
            ? verified
              ? saved
                ? `${subLabel} reconnected.${resends ? ' Sending your message again.' : ''}`
                : `${subLabel} reconnected.`
              : (error ??
                (fix?.reconnectSubscription
                  ? `Your ${subLabel} session expired or needs to be reconnected.`
                  : `Your ${subLabel} session expired. Open Settings → Models to manage your connection.`))
            : verified
              ? saved
                ? `${provider} accepted this API key.${resends ? ' Sending your message again.' : ''}`
                : `${provider} accepted the new API key.`
              : (error ??
                (locked
                  ? `The saved ${provider} key was encrypted with a key from the system keychain that this copy of n8n Werk can't unlock. ${canFix ? 'Paste the key again to replace it.' : 'Enter it again in Settings → Models.'}`
                  : missing
                    ? `${fix ? `${provider} needs` : 'This model needs'} an API key.${canFix ? ' Paste one to test the connection.' : ''}`
                    : `${provider} didn't accept this API key.${canFix ? ' Paste a new one to test the connection.' : ''}`))}
        </p>
        {canFix && !verified && isSubscription && (
          <div className="flex items-center gap-2">
            {fix.reconnectSubscription ? (
              <>
                <button
                  type="button"
                  disabled={checking}
                  onClick={() => void reconnect()}
                  className={cn(
                    TAB_ACTION,
                    TAB_ACTION_PRIMARY,
                    'h-7 px-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-default disabled:opacity-40',
                  )}
                >
                  {checking ? 'Reconnecting…' : 'Reconnect'}
                </button>
                {checking && fix.cancelSubscriptionReconnect && (
                  <button
                    type="button"
                    onClick={cancelReconnect}
                    className={cn(
                      TAB_ACTION,
                      'h-7 px-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring',
                    )}
                  >
                    Cancel
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={fix.openSettings}
                className={cn(
                  TAB_ACTION,
                  TAB_ACTION_PRIMARY,
                  'h-7 px-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring',
                )}
              >
                Open Settings → Models
              </button>
            )}
          </div>
        )}
        {canFix && !verified && !isSubscription && (
          <form
            className="flex flex-col"
            onSubmit={e => {
              e.preventDefault();
              void submit();
            }}
          >
            <div className="flex items-center gap-2">
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                aria-label={`${provider} API key`}
                placeholder={
                  missing ? 'Paste an API key' : 'Paste a new API key'
                }
                value={key}
                disabled={checking}
                onChange={e => setKey(e.target.value)}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${id}-error` : undefined}
                className={cn(
                  'h-7 min-w-0 flex-1 rounded-[8px] border border-hairline-soft bg-surface-soft px-2.5 type-small text-ink outline-none placeholder:text-muted-soft focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50',
                  key && 'font-mono',
                )}
              />
              <button
                type="submit"
                disabled={!key.trim() || checking}
                className={cn(
                  TAB_ACTION,
                  TAB_ACTION_PRIMARY,
                  'h-7 px-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-default disabled:opacity-40',
                )}
              >
                {/* Both labels share one cell, so the button keeps the wider one's width. */}
                <span className="grid">
                  <span
                    className={cn(
                      'col-start-1 row-start-1',
                      checking && 'invisible',
                    )}
                  >
                    Retry
                  </span>
                  <span
                    className={cn(
                      'col-start-1 row-start-1',
                      !checking && 'invisible',
                    )}
                    aria-hidden={!checking}
                  >
                    Retrying…
                  </span>
                </span>
              </button>
            </div>
          </form>
        )}
        <pre
          id={`${id}-details`}
          hidden={!details}
          className="font-mono type-caption break-words whitespace-pre-wrap text-muted-ink"
        >
          {text}
        </pre>
        <div className="flex items-center gap-3">
          {canFix && (
            <button
              type="button"
              onClick={fix.openSettings}
              className={linkClass}
            >
              Settings
            </button>
          )}
          <button
            type="button"
            aria-expanded={details}
            aria-controls={`${id}-details`}
            onClick={() => setDetails(d => !d)}
            className={linkClass}
          >
            {details ? 'Hide details' : 'Show details'}
          </button>
        </div>
      </div>
    </TranscriptNotice>
  );
}
