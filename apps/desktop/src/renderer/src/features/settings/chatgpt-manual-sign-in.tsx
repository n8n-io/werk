import type {AppSettings} from '@n8n-werk/protocol/host-api/types';
import {ExternalLinkIcon, Loader2Icon} from 'lucide-react';
import {useEffect, useRef} from 'react';

import {Field, FieldLabel} from '@/components/field';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';

import {
  type ManualChatGptPending,
  useChatGptManualSignIn,
} from './use-chatgpt-manual-sign-in';

/**
 * Renders the callback-URL paste step for remote/web ChatGPT OAuth sign-in.
 */
export function ChatGptManualSignInFields({
  pending,
  callbackUrl,
  onCallbackUrlChange,
  busy,
  inputId = 'chatgpt-callback-url',
}: {
  pending: ManualChatGptPending;
  callbackUrl: string;
  onCallbackUrlChange: (value: string) => void;
  busy: boolean;
  inputId?: string;
}) {
  return (
    <div className="flex flex-col gap-3 text-left">
      <div className="flex items-center justify-between gap-3 rounded-lg border border-hairline-soft bg-canvas/70 px-3 py-2.5">
        <div className="min-w-0">
          <div className="type-small font-medium text-ink">
            {pending.retried
              ? '1. Confirm once more on OpenAI'
              : '1. Sign in on OpenAI'}
          </div>
          <p className="type-caption text-muted-ink">
            {pending.retried
              ? 'OpenAI registered this connection. Open the link once more and approve access.'
              : 'Finish signing in in the tab that just opened.'}
          </p>
        </div>
        <a
          href={pending.authorizeUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-hairline bg-surface px-2.5 py-1.5 type-caption font-medium text-ink transition-colors hover:bg-canvas"
        >
          Open
          <ExternalLinkIcon className="size-3" />
        </a>
      </div>

      <Field>
        <FieldLabel htmlFor={inputId}>2. Paste the callback URL</FieldLabel>
        <Input
          id={inputId}
          value={callbackUrl}
          onChange={e => onCallbackUrlChange(e.target.value)}
          placeholder="http://127.0.0.1:1455/auth/callback?code=..."
          className="h-8 font-mono type-small"
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          autoFocus
        />
        <p className="type-caption leading-relaxed text-muted-ink">
          After approving, your browser redirects to a{' '}
          <code className="font-mono">127.0.0.1</code> page that will not load.
          Copy that page’s full address from your browser bar and paste it here.
        </p>
      </Field>
    </div>
  );
}

/**
 * Self-contained inline reconnect panel for Settings → Models → Provider page on web.
 */
export function ChatGptManualReconnectPanel({
  credentialId,
  onConnected,
  onCancel,
}: {
  credentialId: string;
  onConnected: (settings: AppSettings) => void;
  onCancel: () => void;
}) {
  const manual = useChatGptManualSignIn({credentialId, onConnected});
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void manual.start();
  }, [manual]);

  return (
    <form
      className="flex flex-col gap-3 border-t border-hairline-soft px-4 py-3.5"
      onSubmit={e => {
        e.preventDefault();

        if (manual.pending) {
          void manual.complete();
        } else {
          void manual.start();
        }
      }}
    >
      {manual.pending ? (
        <ChatGptManualSignInFields
          pending={manual.pending}
          callbackUrl={manual.callbackUrl}
          onCallbackUrlChange={manual.setCallbackUrl}
          busy={manual.busy}
          inputId={`chatgpt-reconnect-callback-${credentialId}`}
        />
      ) : (
        <div className="flex items-center gap-2 type-small text-muted-ink">
          {manual.busy && <Loader2Icon className="size-3.5 animate-spin" />}
          <span>
            {manual.busy
              ? 'Preparing ChatGPT sign-in…'
              : 'Start sign-in again to get a fresh ChatGPT link.'}
          </span>
        </div>
      )}

      {manual.error && (
        <p className="type-caption text-error-ink">{manual.error}</p>
      )}

      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            void manual.cancel();
            onCancel();
          }}
        >
          Cancel
        </Button>
        {manual.pending ? (
          <Button
            type="submit"
            size="sm"
            disabled={!manual.callbackUrl.trim() || manual.busy}
          >
            {manual.busy && <Loader2Icon className="size-3.5 animate-spin" />}
            {manual.busy ? 'Connecting…' : 'Connect'}
          </Button>
        ) : (
          <Button type="submit" size="sm" disabled={manual.busy}>
            Try again
          </Button>
        )}
      </div>
    </form>
  );
}
