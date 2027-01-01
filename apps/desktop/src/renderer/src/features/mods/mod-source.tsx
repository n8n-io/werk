import type {
  ModApplyImportResult,
  ModImportPreview,
  ModSourceView,
  ModView,
} from '@n8n-werk/protocol/host-api/mods';
import {useEffect, useRef, useState} from 'react';

import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';

import {ImportModsDialog} from './mod-share-dialogs';
import {sourceStatus} from './mod-source-status';
import type {OpenedImport} from './use-mods';

/** What the page of a mod from a repository can do with it. */
export interface ModSourceActions {
  openUpdate: (id: string) => Promise<OpenedImport>;
  checkUpdates: (id?: string) => Promise<void>;
  forgetSource: (id: string) => Promise<void>;
  applyImport: (
    token: string,
    items: Array<{id: string; enable: boolean}>,
  ) => Promise<
    {ok: true; result: ModApplyImportResult} | {ok: false; error: string}
  >;
  discardImport: (token: string) => void;
}

/** Where a mod is from, and the way to its updates. */
export function ModSource({
  mod,
  source,
  openUpdate,
  checkUpdates,
  forgetSource,
  applyImport,
  discardImport,
}: {mod: ModView; source: ModSourceView} & ModSourceActions) {
  const [busy, setBusy] = useState<'checking' | 'opening' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [update, setUpdate] = useState<ModImportPreview | null>(null);
  const shown = useRef(true);

  useEffect(() => {
    shown.current = true;

    return () => {
      shown.current = false;
    };
  }, []);

  async function check() {
    setError(null);
    setBusy('checking');
    await checkUpdates(mod.id);
    setBusy(null);
  }

  async function open() {
    setError(null);
    setBusy('opening');
    const res = await openUpdate(mod.id);

    if (!shown.current) {
      if (res.ok) discardImport(res.preview.token);

      return;
    }

    setBusy(null);
    if (res.ok) setUpdate(res.preview);
    else setError(res.error);
  }

  return (
    <div className="flex flex-col gap-2 type-caption">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-ink">
          From{' '}
          {source.page ? (
            <a
              href={source.page}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-2"
            >
              {source.name}
            </a>
          ) : (
            source.name
          )}
        </span>
        <span className="shrink-0 text-muted-ink">{source.at}</span>
      </div>
      <p role="status" className="text-pretty break-words text-muted-ink">
        {error ?? sourceStatus(source)}
        {source.edited &&
          ' You changed it here. An update replaces your changes, and keeps your files beside it.'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {source.update ? (
          <Button
            size="sm"
            disabled={busy !== null}
            onClick={() => void open()}
          >
            {busy === 'opening' ? 'Getting it…' : 'See the update'}
          </Button>
        ) : (
          source.follows !== 'fixed' && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void check()}
            >
              {busy === 'checking' ? 'Checking…' : 'Check for updates'}
            </Button>
          )
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={busy !== null}
          title="Keep the mod as it is, as your own"
          onClick={() => void forgetSource(mod.id)}
        >
          Make it my own
        </Button>
      </div>

      {update && (
        <ImportModsDialog
          key={update.token}
          open
          isUpdate
          bundle={update}
          onOpenChange={next => {
            if (!next) setUpdate(null);
          }}
          onDiscard={() => discardImport(update.token)}
          onImport={items =>
            applyImport(
              update.token,
              // One that is off stays off. One that waits for review was just reviewed.
              items.map(item => ({
                ...item,
                enable: mod.enabled || mod.status === 'needs-review',
              })),
            )
          }
        />
      )}
    </div>
  );
}

/** Asks for a repository and gets its mods, which the import then shows. */
export function AddSourceDialog({
  onClose,
  openSource,
  onFound,
  onDiscard,
}: {
  onClose: () => void;
  openSource: (source: string) => Promise<OpenedImport>;
  onFound: (preview: ModImportPreview) => void;
  onDiscard: (token: string) => void;
}) {
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = useRef(true);

  useEffect(() => {
    open.current = true;

    return () => {
      open.current = false;
    };
  }, []);

  async function look() {
    if (!source.trim() || busy) return;
    setError(null);
    setBusy(true);
    const res = await openSource(source.trim());

    // Closed while it was on its way.
    if (!open.current) {
      if (res.ok) onDiscard(res.preview.token);

      return;
    }

    setBusy(false);
    if (res.ok) onFound(res.preview);
    else setError(res.error);
  }

  return (
    <Dialog
      open
      onOpenChange={next => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="gap-4 sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>Add a mod from GitHub</DialogTitle>
          <DialogDescription>
            You’ll see what it does, what it can reach and its code before
            anything runs.
          </DialogDescription>
        </DialogHeader>

        <form
          className="flex flex-col gap-4"
          onSubmit={e => {
            e.preventDefault();
            void look();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mod-source" className="type-caption text-muted-ink">
              Repository
            </Label>
            <Input
              id="mod-source"
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              value={source}
              onChange={e => {
                setSource(e.target.value);
                if (error) setError(null);
              }}
              aria-invalid={Boolean(error)}
              aria-describedby="mod-source-note"
              placeholder="owner/repo, or a link"
            />
            <p
              id="mod-source-note"
              role={error ? 'alert' : undefined}
              className={
                error
                  ? 'type-caption text-pretty text-error-ink'
                  : 'type-caption text-pretty text-muted-ink'
              }
            >
              {error ??
                'Private ones work with git’s sign-in on this computer. Add @v1.2.0 to stay at one version.'}
            </p>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!source.trim() || busy}>
              {busy ? 'Getting it…' : 'Look it up'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
