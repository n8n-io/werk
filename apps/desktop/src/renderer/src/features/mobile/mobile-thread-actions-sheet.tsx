import type {Workspace, ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {ArchiveIcon, CopyIcon, InfoIcon, Trash2Icon} from 'lucide-react';
import {type ReactNode, useState} from 'react';

import {showNotice} from '@/lib/notify';
import {cn} from '@/lib/utils';

import {MobileSheet} from './mobile-sheet';

interface MobileThreadActionsSheetProps {
  open: boolean;
  thread: ThreadSummary | null;
  project?: Workspace;
  worktreeName?: string;
  onClose: () => void;
  onOpenContext?: () => void;
  onArchive: (thread: ThreadSummary) => Promise<void>;
  onDelete: (thread: ThreadSummary) => Promise<void>;
}

/**
 * Touch-first bottom sheet for thread actions (context, copy ID, archive, delete)
 * shared by mobile thread lists and the mobile thread view header.
 */
export function MobileThreadActionsSheet(
  props: MobileThreadActionsSheetProps,
): ReactNode {
  if (!props.thread) return null;

  return (
    <MobileThreadActionsSheetInner
      key={props.thread.id}
      {...props}
      thread={props.thread}
    />
  );
}

function MobileThreadActionsSheetInner({
  open,
  thread,
  project,
  worktreeName,
  onClose,
  onOpenContext,
  onArchive,
  onDelete,
}: Omit<MobileThreadActionsSheetProps, 'thread'> & {
  thread: ThreadSummary;
}): ReactNode {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [busy, setBusy] = useState<'archive' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const title =
    thread.title && thread.title !== 'New thread' ? thread.title : 'New thread';

  const subtitle = [
    project?.name,
    worktreeName ?? (thread.placement === 'cloud' ? 'Cloud' : 'Local'),
  ]
    .filter(Boolean)
    .join(' · ');

  const closeSheet = () => {
    if (busy) return;
    setConfirmingDelete(false);
    setError(null);
    onClose();
  };

  const handleCopyId = () => {
    void navigator.clipboard.writeText(thread.id);
    showNotice({tone: 'done', title: 'Thread ID copied', duration: 2000});
    closeSheet();
  };

  const handleArchive = async () => {
    if (busy) return;
    setBusy('archive');
    setError(null);

    try {
      await onArchive(thread);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Couldn't archive this thread.",
      );
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (busy) return;
    setBusy('delete');
    setError(null);

    try {
      await onDelete(thread);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Couldn't delete this thread.",
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <MobileSheet
      open={open}
      onClose={closeSheet}
      title={confirmingDelete ? 'Delete thread?' : title}
      subtitle={confirmingDelete ? title : subtitle || undefined}
    >
      {confirmingDelete ? (
        <div className="flex flex-col gap-4 px-4 py-4">
          <p className="text-[13.5px] leading-[1.45] text-muted-ink">
            This permanently deletes this thread and its conversation history.
            This can&apos;t be undone.
          </p>

          {error && (
            <p className="rounded-lg bg-error-soft px-3 py-2 text-[12.5px] text-error-ink">
              {error}
            </p>
          )}

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setConfirmingDelete(false);
                setError(null);
              }}
              className="flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-floor px-4 text-[14px] font-medium text-ink transition-colors hover:bg-floor-hover active:bg-floor-hover disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleConfirmDelete()}
              className="flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-danger px-4 text-[14px] font-semibold text-on-danger transition-opacity active:opacity-85 disabled:opacity-50"
            >
              {busy === 'delete' ? 'Deleting…' : 'Delete thread'}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col py-1.5">
          {error && (
            <p className="mx-4 mb-2 rounded-lg bg-error-soft px-3 py-2 text-[12.5px] text-error-ink">
              {error}
            </p>
          )}

          {onOpenContext && (
            <SheetActionRow
              icon={<InfoIcon size={16} />}
              label="Inspect context"
              subtitle="View prompt, tools, and token usage"
              disabled={busy !== null}
              onClick={onOpenContext}
            />
          )}

          <SheetActionRow
            icon={<CopyIcon size={15} />}
            label="Copy thread ID"
            disabled={busy !== null}
            onClick={handleCopyId}
          />

          <SheetActionRow
            icon={<ArchiveIcon size={15} />}
            label={busy === 'archive' ? 'Archiving…' : 'Archive thread'}
            subtitle="Hide from your lists (can be undone)"
            disabled={busy !== null}
            onClick={() => void handleArchive()}
          />

          <div className="mx-4 my-1 h-px bg-hairline-soft" />

          <SheetActionRow
            icon={<Trash2Icon size={15} />}
            label="Delete thread"
            subtitle="Permanently remove thread and history"
            destructive
            disabled={busy !== null}
            onClick={() => {
              setError(null);
              setConfirmingDelete(true);
            }}
          />
        </div>
      )}
    </MobileSheet>
  );
}

function SheetActionRow({
  icon,
  label,
  subtitle,
  destructive = false,
  disabled = false,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  subtitle?: string;
  destructive?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-floor-hover active:bg-floor-hover disabled:opacity-50"
    >
      <span
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-[8px]',
          destructive ? 'bg-error-soft text-danger' : 'bg-floor text-muted-ink',
        )}
      >
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            'truncate text-[14px] font-medium',
            destructive ? 'text-danger' : 'text-ink',
          )}
        >
          {label}
        </span>
        {subtitle && (
          <span className="truncate text-[12px] text-muted-ink">
            {subtitle}
          </span>
        )}
      </span>
    </button>
  );
}
