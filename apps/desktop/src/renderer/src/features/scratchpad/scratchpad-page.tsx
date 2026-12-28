import {
  MAX_SCRATCHPAD_TTL_MS,
  MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS,
  ScratchpadBoundedData,
  ScratchpadUpsertPadInput,
  scratchpadDeepLink,
  type ScratchpadData,
  type ScratchpadEntry,
  type ScratchpadPadKind,
} from '@n8n-werk/protocol';
import {
  ActivityIcon,
  CheckIcon,
  ClockIcon,
  FileTextIcon,
  Link2Icon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';

import {EmptyState} from '@/components/empty-state';
import {Markdown} from '@/components/markdown';
import {
  Page,
  PageBody,
  PageDescription,
  PageHeader,
  PageTitle,
} from '@/components/page';
import {Badge} from '@/components/ui/badge';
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
import {Textarea} from '@/components/ui/textarea';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';
import {cn} from '@/lib/utils';

import type {ScratchpadState} from './use-scratchpad';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const TTL_PRESETS: Array<{label: string; ms: number}> = [
  {label: '1h', ms: HOUR_MS},
  {label: '6h', ms: 6 * HOUR_MS},
  {label: '24h', ms: 24 * HOUR_MS},
  {label: '3d', ms: 3 * DAY_MS},
  {label: '7d', ms: 7 * DAY_MS},
];

function formatTtlDuration(ms: number): string {
  if (!ms || ms <= 0) return '7d';
  if (ms % DAY_MS === 0) return `${ms / DAY_MS}d`;
  if (ms % HOUR_MS === 0) return `${ms / HOUR_MS}h`;
  if (ms >= HOUR_MS) return `${(ms / HOUR_MS).toFixed(1)}h`;
  const mins = Math.max(1, Math.round(ms / 60_000));

  return `${mins}m`;
}

function formatRemainingExpiry(expiresAt: number, now = Date.now()): string {
  const remaining = expiresAt - now;
  if (remaining <= 0) return 'Expired';
  const days = Math.floor(remaining / DAY_MS);
  const hours = Math.floor((remaining % DAY_MS) / HOUR_MS);
  const mins = Math.floor((remaining % HOUR_MS) / 60_000);

  if (days > 0)
    return hours > 0 ? `Expires in ${days}d ${hours}h` : `Expires in ${days}d`;
  if (hours > 0)
    return mins > 0 ? `Expires in ${hours}h ${mins}m` : `Expires in ${hours}h`;
  if (mins > 0) return `Expires in ${mins}m`;

  return 'Expires in <1m';
}

function formatTime(epochMs: number): string {
  if (!epochMs) return '-';
  const d = new Date(epochMs);

  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function kindLabel(kind: ScratchpadPadKind): string {
  switch (kind) {
    case 'status-ledger':
      return 'Status Ledger';
    case 'trace-audit':
      return 'Trace Audit';
    default:
      return 'General Pad';
  }
}

function statusBadgeVariant(
  status: string,
): 'success' | 'warning' | 'destructive' | 'secondary' {
  const s = status.trim().toLowerCase();
  if (s === 'green' || s === 'healthy' || s === 'ok' || s === 'shipped')
    return 'success';
  if (s === 'yellow' || s === 'amber' || s === 'at-risk' || s === 'warn')
    return 'warning';
  if (s === 'red' || s === 'blocked' || s === 'error' || s === 'critical')
    return 'destructive';

  return 'secondary';
}

function renderStructuredSummary(
  kind: ScratchpadPadKind,
  data: ScratchpadData | null,
): ReactNode {
  if (!data || Object.keys(data).length === 0) return null;

  if (kind === 'status-ledger') {
    const status = typeof data.status === 'string' ? data.status : null;
    const fields = [
      ['shipped', 'shipped', 'success'],
      ['atRisk', 'at risk', 'warning'],
      ['blocked', 'blocked', 'destructive'],
      ['decisions', 'decisions', 'secondary'],
    ] as const;

    const pills = fields.flatMap(([field, label, variant]) => {
      const items = data[field];

      return Array.isArray(items) && items.length
        ? [{label, variant, count: items.length}]
        : [];
    });

    if (status || pills.length > 0) {
      return (
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          {status && (
            <Badge variant={statusBadgeVariant(status)}>{status}</Badge>
          )}
          {pills.map(p => (
            <Badge key={p.label} variant={p.variant}>
              {p.count} {p.label}
            </Badge>
          ))}
        </div>
      );
    }
  }

  if (kind === 'trace-audit') {
    const anomalies =
      typeof data.anomalies === 'number' ? data.anomalies : null;

    const audited =
      typeof data.botsAudited === 'number'
        ? data.botsAudited
        : typeof data.audited === 'number'
          ? data.audited
          : null;

    if (anomalies !== null || audited !== null) {
      return (
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          {anomalies !== null && (
            <Badge variant={anomalies === 0 ? 'success' : 'warning'}>
              {anomalies} {anomalies === 1 ? 'anomaly' : 'anomalies'}
            </Badge>
          )}
          {audited !== null && (
            <Badge variant="secondary">{audited} audited</Badge>
          )}
        </div>
      );
    }
  }

  return null;
}

interface EntryEditorState {
  mode: 'create' | 'edit' | 'append';
  entry?: ScratchpadEntry;
}

export function ScratchpadPage({data}: {data: ScratchpadState}): ReactNode {
  const {
    selectedPad,
    selectedPadExists,
    entries,
    search,
    prefix,
    loading,
    error,
    highlightedKey,
    highlightNonce,
    missingNotice,
    clearHighlight,
    setEditing,
  } = data;

  const [editor, setEditor] = useState<EntryEditorState | null>(null);
  const scrolledNonceRef = useRef(0);

  useEffect(() => {
    setEditing(editor !== null);

    return () => setEditing(false);
  }, [editor, setEditing]);

  useEffect(() => {
    if (
      !highlightedKey ||
      loading ||
      highlightNonce === 0 ||
      scrolledNonceRef.current === highlightNonce
    ) {
      return;
    }

    const selector = `[data-scratchpad-entry="${CSS.escape(highlightedKey)}"]`;
    const el = document.querySelector<HTMLElement>(selector);

    if (el) {
      scrolledNonceRef.current = highlightNonce;
      el.scrollIntoView({behavior: 'smooth', block: 'center'});
    }
  }, [highlightedKey, highlightNonce, loading, entries]);

  const [confirmDeletePad, setConfirmDeletePad] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();

  async function remove(entry?: ScratchpadEntry) {
    setDeleting(true);
    setDeleteError(undefined);

    try {
      const deleted = entry
        ? await host.deleteScratchpadEntry(entry.padId, entry.id)
        : await host.deleteScratchpadPad(selectedPad.id);

      if (!deleted) data.refresh();
      setConfirmDeletePad(false);
    } catch (err) {
      setDeleteError(ipcErrorMessage(err));
    } finally {
      setDeleting(false);
    }
  }

  const headerIcon =
    selectedPad.kind === 'status-ledger' ? (
      <ActivityIcon size={18} className="text-muted-ink" />
    ) : selectedPad.kind === 'trace-audit' ? (
      <ShieldCheckIcon size={18} className="text-muted-ink" />
    ) : (
      <FileTextIcon size={18} className="text-muted-ink" />
    );

  return (
    <Page wide>
      <PageHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 basis-full wrap-anywhere sm:flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {headerIcon}
              <PageTitle>{selectedPad.title}</PageTitle>
              <Badge variant="outline">{kindLabel(selectedPad.kind)}</Badge>
              <Badge
                variant="secondary"
                data-scratchpad-pad-ttl
                title="Entries in this pad expire automatically after this duration (max 7 days)"
              >
                <ClockIcon size={11} className="mr-1" />
                TTL {formatTtlDuration(selectedPad.ttlMs)}
              </Badge>
              <code className="rounded-(--radius-control) bg-floor px-1.5 py-0.5 font-mono text-xs text-muted-ink">
                {selectedPad.id}
              </code>
            </div>
            {selectedPad.description && (
              <PageDescription className="mt-1">
                {selectedPad.description}
              </PageDescription>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="default"
              onClick={() => setEditor({mode: 'create'})}
            >
              <PlusIcon size={14} />
              New entry
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditor({mode: 'append'})}
            >
              Append log
            </Button>
            {selectedPadExists && !confirmDeletePad && (
              <Button
                size="sm"
                variant="ghost"
                aria-label="Delete pad"
                onClick={() => setConfirmDeletePad(true)}
              >
                <Trash2Icon size={14} />
              </Button>
            )}
            {selectedPadExists && confirmDeletePad && (
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={deleting}
                  onClick={() => void remove()}
                >
                  Confirm delete
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirmDeletePad(false)}
                >
                  Cancel
                </Button>
              </div>
            )}
          </div>
        </div>
      </PageHeader>

      <PageBody>
        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <SearchIcon
              size={14}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-soft"
            />
            <Input
              maxLength={500}
              value={search}
              onChange={e => data.setSearch(e.target.value)}
              placeholder="Search key, content, author, or JSON…"
              aria-label="Search entries"
              className="pl-8 pr-8"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => data.setSearch('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-soft hover:text-ink"
              >
                <XIcon size={13} />
              </button>
            )}
          </div>
          <Input
            maxLength={200}
            value={prefix}
            onChange={e => data.setPrefix(e.target.value)}
            placeholder="Key prefix (e.g. 2026-11-28:)"
            aria-label="Filter by key prefix"
            className="min-w-36 flex-1 font-mono text-xs sm:w-56 sm:flex-none"
          />
          <Button
            size="sm"
            variant="ghost"
            aria-label="Refresh entries"
            onClick={data.refresh}
            disabled={loading}
          >
            <RefreshCwIcon
              size={14}
              className={cn(loading && 'animate-spin')}
            />
          </Button>
        </div>

        {(error || deleteError) && (
          <div
            role="alert"
            className="rounded-(--radius-card) border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error || deleteError}
          </div>
        )}

        {missingNotice && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-(--radius-card) border border-hairline bg-surface px-3 py-2 text-sm text-muted-ink"
          >
            <span>
              {missingNotice.kind === 'pad' ? 'Pad ' : 'Entry '}
              <code className="font-mono text-xs text-ink">
                {missingNotice.label}
              </code>{' '}
              {missingNotice.kind === 'pad'
                ? 'was not found. It may have been deleted.'
                : 'was not found. It may have expired or been deleted.'}
            </span>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Dismiss notice"
              onClick={clearHighlight}
            >
              <XIcon size={13} />
            </Button>
          </div>
        )}

        {/* Entries list */}
        {!loading && !error && entries.length === 0 && (
          <div className="rounded-(--radius-card) border border-hairline bg-surface">
            <EmptyState
              title={
                search || prefix
                  ? 'No matching entries'
                  : `No entries in ${selectedPad.title} yet`
              }
              detail={
                search || prefix
                  ? 'Try clearing your search or prefix filter.'
                  : 'Bots and threads can write here anytime with the scratchpad tool, or you can add an entry above.'
              }
            />
          </div>
        )}
        {entries.length > 0 && (
          <div className="flex flex-col gap-3">
            {entries.map(entry => (
              <EntryCard
                key={entry.id}
                entry={entry}
                kind={selectedPad.kind}
                highlighted={highlightedKey === entry.key}
                onEdit={() => setEditor({mode: 'edit', entry})}
                onDelete={deleting ? undefined : () => void remove(entry)}
              />
            ))}
          </div>
        )}
      </PageBody>

      {editor && (
        <EntryEditorDialog
          state={editor}
          padId={selectedPad.id}
          padTitle={selectedPad.title}
          onClose={() => setEditor(null)}
        />
      )}
      {data.newPadOpen && (
        <NewPadDialog
          onClose={() => data.setNewPadOpen(false)}
          onCreate={data.upsertPad}
        />
      )}
    </Page>
  );
}

function EntryCard({
  entry,
  kind,
  highlighted,
  onEdit,
  onDelete,
}: {
  entry: ScratchpadEntry;
  kind: ScratchpadPadKind;
  highlighted?: boolean;
  onEdit: () => void;
  onDelete?: () => void;
}): ReactNode {
  const [showJson, setShowJson] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const deepLink = scratchpadDeepLink(entry.padId, entry.key);

  useEffect(() => {
    if (!copiedLink) return;
    const timer = setTimeout(() => setCopiedLink(false), 1500);

    return () => clearTimeout(timer);
  }, [copiedLink]);

  function copyLink() {
    if (!deepLink) return;
    void navigator.clipboard.writeText(deepLink).then(
      () => setCopiedLink(true),
      (err: unknown) =>
        notify(`Couldn't copy the link: ${ipcErrorMessage(err)}`, 'error'),
    );
  }

  return (
    <article
      data-scratchpad-entry={entry.key}
      data-highlighted={highlighted ? 'true' : undefined}
      className={cn(
        'rounded-(--radius-card) border bg-surface p-4 shadow-(--shadow-card-edge) transition-colors duration-(--duration-fast)',
        highlighted
          ? 'border-cta bg-cta/8 ring-2 ring-attention-ring'
          : 'border-hairline',
      )}
    >
      <header className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-hairline-soft pb-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <code className="truncate font-mono text-sm font-medium text-ink">
            {entry.key}
          </code>
          <Badge variant="outline" className="font-mono">
            v{entry.version}
          </Badge>
          <span className="type-caption text-muted-ink">
            by <span className="text-ink">{entry.updatedBy}</span> ·{' '}
            {formatTime(entry.updatedAt)}
          </span>
          <span
            data-scratchpad-entry-expiry
            className="inline-flex items-center gap-1 type-caption text-muted-ink"
            title={`Expires ${formatTime(entry.expiresAt)}`}
          >
            <ClockIcon size={11} />
            {formatRemainingExpiry(entry.expiresAt)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {entry.data !== null && entry.content && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setShowJson(v => !v)}
            >
              {showJson ? 'Hide JSON' : 'JSON'}
            </Button>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Copy link to ${entry.key}`}
                  disabled={!deepLink}
                  onClick={copyLink}
                >
                  {copiedLink ? (
                    <CheckIcon size={13} className="text-success-ink" />
                  ) : (
                    <Link2Icon size={13} />
                  )}
                </Button>
              }
            />
            <TooltipContent>
              {!deepLink
                ? 'This key cannot be represented as a link'
                : copiedLink
                  ? 'Copied'
                  : 'Copy link'}
            </TooltipContent>
          </Tooltip>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Edit ${entry.key}`}
            onClick={onEdit}
          >
            <PencilIcon size={13} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Delete ${entry.key}`}
            disabled={!onDelete}
            onClick={onDelete}
          >
            <Trash2Icon size={13} />
          </Button>
        </div>
      </header>

      {renderStructuredSummary(kind, entry.data)}

      {entry.content && (
        <div className="type-body text-ink">
          <Markdown text={entry.content} />
        </div>
      )}

      {entry.data !== null && (showJson || !entry.content) && (
        <pre className="mt-2 overflow-x-auto rounded-(--radius-control) border border-hairline-soft bg-floor p-2.5 font-mono text-xs text-muted-ink">
          {JSON.stringify(entry.data, null, 2)}
        </pre>
      )}
    </article>
  );
}

function EntryEditorDialog({
  state,
  padId,
  padTitle,
  onClose,
}: {
  state: EntryEditorState;
  padId: string;
  padTitle: string;
  onClose: () => void;
}): ReactNode {
  const mode = state.mode;
  const existing = state.entry;

  const [key, setKey] = useState(() => {
    if (mode === 'edit' && existing) return existing.key;
    const today = new Date().toISOString().slice(0, 10);

    return mode === 'append' ? today : `${today}:`;
  });

  const [content, setContent] = useState(() =>
    mode === 'edit' && existing ? existing.content : '',
  );

  const [jsonText, setJsonText] = useState(() =>
    mode === 'edit' && existing?.data
      ? JSON.stringify(existing.data, null, 2)
      : '',
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (saving) return;
    setSaving(true);

    try {
      let data: ScratchpadData | null = null;

      if (jsonText.trim()) {
        const parsed = ScratchpadBoundedData.safeParse(JSON.parse(jsonText));
        if (!parsed.success)
          throw new Error(
            parsed.error.issues[0]?.message ?? 'Expected a JSON object.',
          );
        data = parsed.data;
      }

      if (!content.trim() && !data)
        throw new Error('Enter markdown content, structured JSON, or both.');
      const input = {padId, content, data, actor: 'user'};

      if (mode === 'append') {
        await host.appendScratchpadEntry({
          ...input,
          keyPrefix: key.trim() || undefined,
        });
      } else {
        if (!key.trim()) throw new Error('Entry key is required.');
        await host.upsertScratchpadEntry({
          ...input,
          key: key.trim(),
          expectedVersion: existing?.version ?? 0,
        });
      }

      onClose();
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={v => !v && !saving && onClose()}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>
            {mode === 'edit'
              ? `Edit ${existing?.key ?? 'entry'}`
              : mode === 'append'
                ? `Append to ${padTitle}`
                : `New entry in ${padTitle}`}
          </DialogTitle>
          <DialogDescription>
            {mode === 'edit' && existing
              ? `Editing v${existing.version}. Saves with optimistic concurrency so concurrent bot updates are never overwritten silently.`
              : mode === 'append'
                ? 'Appends a new timestamped entry without overwriting existing entries.'
                : 'Choose a new key. To update an existing entry, edit it instead.'}
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={e => void handleSubmit(e)}
          className="flex flex-col gap-3"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="scratchpad-entry-key">
              {mode === 'append' ? 'Key prefix (optional)' : 'Key'}
            </Label>
            <Input
              id="scratchpad-entry-key"
              maxLength={mode === 'append' ? 120 : 200}
              value={key}
              onChange={e => setKey(e.target.value)}
              disabled={mode === 'edit'}
              placeholder={
                mode === 'append'
                  ? '2026-11-28:audit'
                  : '2026-11-28:engineering'
              }
              className="font-mono text-sm"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="scratchpad-entry-content">
                Content (Markdown)
              </Label>
              <span
                className={cn(
                  'type-caption tabular-nums',
                  content.length > MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS
                    ? 'text-destructive'
                    : 'text-muted-soft',
                )}
              >
                {content.length.toLocaleString('en-US')} /{' '}
                {MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS.toLocaleString('en-US')}
              </span>
            </div>
            <Textarea
              id="scratchpad-entry-content"
              maxLength={MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS}
              value={content}
              onChange={e => setContent(e.target.value)}
              rows={6}
              placeholder="Write notes, status updates, or audit findings…"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="scratchpad-entry-json">
              Structured data (optional JSON object)
            </Label>
            <Textarea
              id="scratchpad-entry-json"
              dir="ltr"
              value={jsonText}
              onChange={e => setJsonText(e.target.value)}
              rows={4}
              placeholder='{"status": "green", "shipped": ["feature"]}'
              className="font-mono text-xs"
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving
                ? 'Saving…'
                : mode === 'edit'
                  ? 'Save changes'
                  : mode === 'append'
                    ? 'Append entry'
                    : 'Save entry'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NewPadDialog({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: ScratchpadState['upsertPad'];
}): ReactNode {
  const [id, setId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState<ScratchpadPadKind>('general');
  const [ttlMode, setTtlMode] = useState<'preset' | 'custom'>('preset');
  const [presetTtlMs, setPresetTtlMs] = useState<number>(MAX_SCRATCHPAD_TTL_MS);

  const [customValue, setCustomValue] = useState('24');
  const [customUnit, setCustomUnit] = useState<'hours' | 'days'>('hours');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (saving) return;
    const parsed = ScratchpadUpsertPadInput.safeParse({
      id: id.trim().toLowerCase(),
      title: title.trim() || undefined,
      description: description.trim() || undefined,
      kind,
      ttlMs:
        ttlMode === 'preset'
          ? presetTtlMs
          : Math.round(
              Number(customValue) * (customUnit === 'days' ? DAY_MS : HOUR_MS),
            ),
    });

    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Invalid pad.');

      return;
    }

    setSaving(true);

    try {
      await onCreate(parsed.data);

      onClose();
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={v => !v && !saving && onClose()}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>New scratchpad</DialogTitle>
          <DialogDescription>
            Create a shared namespace that any bot or thread can read and write.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={e => void handleSubmit(e)}
          className="flex flex-col gap-3"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-pad-id">Pad id (slug)</Label>
            <Input
              id="new-pad-id"
              maxLength={80}
              value={id}
              onChange={e => setId(e.target.value)}
              placeholder="release-checklist"
              className="font-mono text-sm"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-pad-title">Title (optional)</Label>
            <Input
              id="new-pad-title"
              maxLength={160}
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="Release Checklist"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-pad-kind">Kind</Label>
            <select
              id="new-pad-kind"
              value={kind}
              onChange={e => setKind(e.target.value as ScratchpadPadKind)}
              className="h-9 rounded-(--radius-control) border border-hairline bg-surface px-2.5 text-sm text-ink outline-none focus-visible:border-focus-ring"
            >
              <option value="general">General Pad</option>
              <option value="status-ledger">Status Ledger</option>
              <option value="trace-audit">Trace Audit</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>Retention TTL (max 7 days)</Label>
            <div className="flex flex-wrap items-center gap-1.5">
              {TTL_PRESETS.map(preset => {
                const active =
                  ttlMode === 'preset' && presetTtlMs === preset.ms;

                return (
                  <Button
                    key={preset.label}
                    type="button"
                    size="sm"
                    variant={active ? 'default' : 'outline'}
                    aria-pressed={active}
                    onClick={() => {
                      setTtlMode('preset');
                      setPresetTtlMs(preset.ms);
                      setError(null);
                    }}
                  >
                    {preset.label}
                  </Button>
                );
              })}
              <Button
                type="button"
                size="sm"
                variant={ttlMode === 'custom' ? 'default' : 'outline'}
                aria-pressed={ttlMode === 'custom'}
                onClick={() => {
                  setTtlMode('custom');
                  setError(null);
                }}
              >
                Custom
              </Button>
            </div>
            {ttlMode === 'custom' && (
              <div className="mt-1 flex items-center gap-2">
                <Input
                  id="new-pad-ttl-custom"
                  type="number"
                  min={1}
                  max={customUnit === 'days' ? 7 : 168}
                  step="any"
                  value={customValue}
                  onChange={e => setCustomValue(e.target.value)}
                  aria-label="Custom TTL value"
                  className="w-28 tabular-nums"
                />
                <select
                  aria-label="Custom TTL unit"
                  value={customUnit}
                  onChange={e =>
                    setCustomUnit(e.target.value as 'hours' | 'days')
                  }
                  className="h-9 rounded-(--radius-control) border border-hairline bg-surface px-2.5 text-sm text-ink outline-none focus-visible:border-focus-ring"
                >
                  <option value="hours">hours (max 168)</option>
                  <option value="days">days (max 7)</option>
                </select>
              </div>
            )}
            <p className="type-caption text-muted-ink">
              Entries expire automatically after this window (maximum 7 days /
              168 hours).
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-pad-description">Description (optional)</Label>
            <Textarea
              id="new-pad-description"
              maxLength={1000}
              value={description}
              onChange={e => setDescription(e.target.value)}
              rows={3}
              placeholder="What bots and people should store in this pad."
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Creating…' : 'Create pad'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
