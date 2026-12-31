import type {
  ModView,
  ModWindowCode,
  ModWindowView,
} from '@n8n-werk/protocol/host-api/mods';
import {useEffect, useState} from 'react';

import {Button} from '@/components/ui/button';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';

import {byHand} from './by-hand';
import {ModCodeViewer} from './mod-code-viewer';
import {NewAsks} from './mod-new-asks';
import {NotShown} from './mod-not-shown';
import {useWindowModsState, type WindowModState} from './window/loader';
import {WINDOW_CONTROL_LABEL, whyWindowModIdle} from './window/status';

/**
 * The question before a mod's script runs in the window: what it can do, and exactly the code that would run, which is
 * what an approval is for.
 */
export function ModWindowReview({
  mod,
  script,
  onApprove,
  onOpenFolder,
}: {
  mod: ModView;
  script: ModWindowView;
  onApprove: (shown?: string) => Promise<void>;
  onOpenFolder: () => Promise<void>;
}) {
  const [shown, setShown] = useState<
    ({for: string} & (ModWindowCode | {error: string})) | null
  >(null);

  useEffect(() => {
    let live = true;
    const wanted = `${mod.id}:${script.hash}`;

    host.modsWindowCode(mod.id).then(
      code => live && setShown({for: wanted, ...code}),
      (err: unknown) =>
        live && setShown({for: wanted, error: ipcErrorMessage(err)}),
    );

    return () => {
      live = false;
    };
  }, [mod.id, script.hash]);

  const current = shown?.for === `${mod.id}:${script.hash}` ? shown : null;
  const code = current && 'text' in current ? current : null;

  return (
    <div className="mx-4 mt-1 mb-2 rounded-(--radius-control) border border-hairline-soft bg-surface p-3">
      <p className="type-small font-medium text-pretty text-ink">
        {WINDOW_CONTROL_LABEL}
      </p>
      <p
        role="status"
        className="mt-0.5 type-caption text-pretty text-muted-ink"
      >
        {script.changed
          ? 'It changed since you last approved it, so it stopped. Read the code before you let it run again.'
          : 'It stays off until you approve it. Read the code first: only run code you trust.'}
        {mod.scope === 'workspace' &&
          ` It is shared in ${mod.workspaceName ?? 'this workspace'}.`}
      </p>
      <NewAsks mod={mod} intro="It now also wants to:" />
      {current && 'error' in current ? (
        <p className="mt-3 type-caption text-error-ink">{current.error}</p>
      ) : (
        <ModCodeViewer
          className="mt-3"
          files={[
            {name: script.file, content: code?.text ?? 'Loading…'},
            ...mod.files.filter(file => file.name !== script.file),
          ]}
        />
      )}
      <NotShown items={mod.review?.notShown} onOpenFolder={onOpenFolder} />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={!code}
          onClick={byHand(() => code && onApprove(mod.review?.hash))}
        >
          Approve and turn on
        </Button>
      </div>
    </div>
  );
}

/** How an approved mod's script is doing in this window, and whether its changes run without asking. */
export function ModWindowStatus({
  mod,
  script,
  paused,
  onAllowChanges,
}: {
  mod: ModView;
  script: ModWindowView;
  paused: boolean;
  onAllowChanges: (allow: boolean) => Promise<void>;
}) {
  const state = useWindowModsState();
  const own = state.mods.get(mod.id);
  const on = mod.enabled && !paused;
  const idle = on ? whyWindowModIdle(mod, state) : null;

  return (
    <div className="flex flex-col gap-2 type-caption">
      <p className="text-pretty text-muted-ink">
        {script.allowsChanges
          ? `Until you quit, saving ${script.file} runs it at once, whoever changed it.`
          : 'After a change it stops and asks you again. While you work on it, you can let changes run.'}
      </p>
      {/* A button rather than a switch, whose press reaches here as a script's. */}
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        onClick={byHand(() => onAllowChanges(!script.allowsChanges))}
      >
        {script.allowsChanges
          ? 'Ask me after changes again'
          : 'Allow changes until I quit'}
      </Button>
      {idle && (
        <p role="status" className="text-pretty text-ink">
          {idle}
        </p>
      )}
      {on && own?.phase === 'stuck' && (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          onClick={() => window.location.reload()}
        >
          Reload window
        </Button>
      )}
      {on && own && own.errors.length > 0 && <Errors errors={own.errors} />}
    </div>
  );
}

function Errors({errors}: {errors: WindowModState['errors']}) {
  return (
    <div className="rounded-(--radius-control) border border-error-ink/25 bg-error-soft px-3 py-2">
      <p className="font-medium text-error-ink">Errors in the window</p>
      <ul
        aria-label="Errors in the window"
        className="mt-1 flex max-h-40 flex-col gap-1.5 overflow-y-auto"
      >
        {errors.map(e => (
          <li
            key={e.message}
            className="font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-muted-ink select-text"
          >
            {e.count > 1 && `${e.count}× `}
            {e.message}
          </li>
        ))}
      </ul>
    </div>
  );
}
