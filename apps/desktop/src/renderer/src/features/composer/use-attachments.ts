import {MAX_ATTACHMENTS} from '@n8n-werk/protocol';
import {
  type AttachmentInput,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_MEDIA_TYPE_LENGTH,
} from '@n8n-werk/protocol/host-api/inputs';
import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';

import {local} from '@/lib/host';
import {notify} from '@/lib/notify';

import {
  formatOversizedFileError,
  normalizeAttachmentName,
  validateIncomingAttachments,
} from './attachment-validation';
import {joinDrafts, joinFiles} from './join-drafts';
import {keptDrafts, onResetDraft, resetNewThread} from './kept-drafts';

export interface PendingAttachment {
  key: string;
  file: File;
  /** A data URL for images, once read. */
  preview?: string;
}

export interface AddAttachmentsOptions {
  isDirectory?: (file: File, index: number) => boolean;
  silent?: boolean;
}

/** Maps each incoming file to its newly added attachment (or `null` when skipped by validation). */
export function mapAcceptedAttachments(
  incoming: readonly File[],
  added: readonly PendingAttachment[],
): Array<PendingAttachment | null> {
  let cursor = 0;

  return incoming.map(file => {
    const match = added[cursor];

    if (match && match.file === file) {
      cursor += 1;

      return match;
    }

    return null;
  });
}

export type Attachments = ReturnType<typeof useAttachments>;

let nextKey = 0;
const EMPTY: PendingAttachment[] = [];

/**
 * Files waiting to go out with the next message, kept per thread (`draftKey`) so switching threads and back keeps
 * them.
 */
export function useAttachments(draftKey: string) {
  const [byDraft, setByDraft] = useState<Record<string, PendingAttachment[]>>(
    {},
  );

  const byDraftRef = useRef(byDraft);
  useLayoutEffect(() => {
    byDraftRef.current = byDraft;
  }, [byDraft]);

  const items = byDraft[draftKey] ?? EMPTY;

  // A new thread's page archived from the sidebar drops what was attached there.
  useEffect(
    () =>
      onResetDraft(key =>
        setByDraft(all => {
          if (!(key in all)) return all;
          const {[key]: _, ...rest} = all;
          byDraftRef.current = rest;

          return rest;
        }),
      ),
    [],
  );

  const update = useCallback(
    (fn: (prev: PendingAttachment[]) => PendingAttachment[]) =>
      setByDraft(all => {
        const next = fn(all[draftKey] ?? EMPTY);
        keptDrafts.setAttachments(draftKey, next.length);
        const {[draftKey]: _, ...rest} = all;
        const updated = next.length ? {...rest, [draftKey]: next} : rest;
        byDraftRef.current = updated;

        return updated;
      }),
    [draftKey],
  );

  const add = useCallback(
    (files: Iterable<File>, options?: AddAttachmentsOptions) => {
      const incoming = [...files];
      if (incoming.length === 0) return [];

      const existingCount = (byDraftRef.current[draftKey] ?? EMPTY).length;
      const {accepted, notice} = validateIncomingAttachments(
        incoming,
        existingCount,
        {isDirectory: options?.isDirectory},
      );

      if (notice && !options?.silent) {
        notify(notice, 'error');
      }

      if (accepted.length === 0) return [];

      const added = accepted.map(file => ({key: `a${nextKey++}`, file}));
      update(prev => [...prev, ...added].slice(0, MAX_ATTACHMENTS));

      for (const {key, file} of added) {
        if (!file.type.startsWith('image/')) continue;
        const reader = new FileReader();

        reader.onload = () => {
          const preview = reader.result as string;
          update(prev => prev.map(a => (a.key === key ? {...a, preview} : a)));
        };

        reader.readAsDataURL(file);
      }

      return added;
    },
    [draftKey, update],
  );

  const remove = useCallback(
    (key: string) => update(prev => prev.filter(a => a.key !== key)),
    [update],
  );

  const clear = useCallback(() => update(() => []), [update]);

  /**
   * Takes this page's unsent text and files to another new thread's page, for a thread that changes where it starts.
   * False, with both pages left as they were, when the two have more files than a message takes.
   */
  const moveDraft = useCallback(
    (to: string): boolean => {
      if (to === draftKey) return true;
      const text = keptDrafts.get(draftKey) ?? [];
      const files = byDraft[draftKey] ?? EMPTY;
      if (!text.length && !files.length) return true;

      const moved = joinFiles(files, byDraft[to] ?? EMPTY, MAX_ATTACHMENTS);
      if (!moved) return false;

      // Empties the box too: left with its image chips, it would take them out and keep the rest as a draft again.
      resetNewThread(draftKey);
      keptDrafts.set(to, joinDrafts(text, keptDrafts.get(to) ?? []));
      keptDrafts.setAttachments(to, moved.length);

      setByDraft(all => {
        const {[draftKey]: _, ...rest} = all;
        const updated = moved.length ? {...rest, [to]: moved} : rest;
        byDraftRef.current = updated;

        return updated;
      });

      return true;
    },
    [draftKey, byDraft],
  );

  return {items, add, remove, clear, moveDraft};
}

/** What main needs to store the files: a path when there is one, otherwise the bytes (e.g. a pasted image). */
export async function toAttachmentInputs(
  items: readonly PendingAttachment[],
): Promise<AttachmentInput[]> {
  return Promise.all(
    items.map(async ({file}) => {
      // A path only means something to a host on this machine; any other host gets the file's contents.
      const path = local()?.pathForFile(file);
      if (path) return {path};

      const name = normalizeAttachmentName(file.name);

      if (file.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(formatOversizedFileError(name, file.size));
      }

      const data = new Uint8Array(await file.arrayBuffer());

      if (data.byteLength > MAX_ATTACHMENT_BYTES) {
        throw new Error(formatOversizedFileError(name, data.byteLength));
      }

      return {
        name,
        mediaType: file.type.slice(0, MAX_ATTACHMENT_MEDIA_TYPE_LENGTH),
        data,
      };
    }),
  );
}

/** Extracts dropped files along with a directory detector from `dataTransfer.items` when available. */
function extractDroppedFiles(dt: DataTransfer): {
  files: File[];
  isDirectory?: (file: File, index: number) => boolean;
} {
  if (dt.items && dt.items.length > 0) {
    const files: File[] = [];
    const directories = new Set<number>();

    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (!item || item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (!file) continue;
      const entry = (
        item as DataTransferItem & {
          webkitGetAsEntry?: () => {isDirectory?: boolean} | null;
        }
      ).webkitGetAsEntry?.();

      if (entry?.isDirectory) directories.add(files.length);
      files.push(file);
    }

    if (files.length > 0) {
      return {
        files,
        isDirectory: directories.size
          ? (_file, idx) => directories.has(idx)
          : undefined,
      };
    }
  }

  return {files: [...dt.files]};
}

/** Lets an area take dropped files. `dragging` is true while files are held over it. */
export function useFileDrop(
  onFiles: (files: Iterable<File>, options?: AddAttachmentsOptions) => void,
) {
  const [dragging, setDragging] = useState(false);
  const hasFiles = (e: React.DragEvent) =>
    e.dataTransfer.types.includes('Files');

  const handlers = {
    onDragOver: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null))
        setDragging(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      const {files, isDirectory} = extractDroppedFiles(e.dataTransfer);
      onFiles(files, {isDirectory});
    },
  };

  return {dragging, handlers};
}
