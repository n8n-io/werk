import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_NAME_LENGTH,
} from '@n8n-werk/protocol/host-api/inputs';
import {CopyIcon, DownloadIcon} from 'lucide-react';
import {useEffect, type ReactElement} from 'react';

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {useLatest} from '@/lib/hooks';
import {local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';
import {type ShortcutId, isShortcut, shortcutHint} from '@/lib/shortcuts';

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

/**
 * Right-clicking `children` (an image the user is viewing) opens a menu to copy the image to the clipboard or save it
 * as a file, and while it's shown Cmd+C and Cmd+S (Ctrl elsewhere) do the same.
 */
export function ImageMenu({
  name,
  src,
  children,
}: {
  name: string;
  src: string;
  children: ReactElement;
}): ReactElement {
  const {copy, save} = useImageActions(name, src);

  return (
    <ContextMenu>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent>
        <ContextMenuItem
          icon={<CopyIcon />}
          rightContent={<Shortcut id="image-copy" />}
          onClick={() => void copy()}
        >
          Copy image
        </ContextMenuItem>
        <ContextMenuItem
          icon={<DownloadIcon />}
          rightContent={<Shortcut id="image-save" />}
          onClick={() => void save()}
        >
          Save image as…
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function Shortcut({id}: {id: ShortcutId}) {
  return (
    <span className="ml-auto pl-4 text-xs tracking-widest text-muted-ink">
      {shortcutHint(id)}
    </span>
  );
}

/** Copy and Save for the image, and their keys while the component using it is mounted. */
function useImageActions(name: string, src: string) {
  const api = local();

  const copy = async () => {
    try {
      const png = await asPng(await imageBlob(src));
      await navigator.clipboard.write([new ClipboardItem({'image/png': png})]);

      notify('Copied image');
    } catch (err) {
      notify(`Couldn't copy the image: ${ipcErrorMessage(err)}`, 'error');
    }
  };

  const save = async () => {
    try {
      const blob = await imageBlob(src);
      const suggested = fileName(name, blob.type);

      if (api && blob.size <= MAX_ATTACHMENT_BYTES) {
        const path = await api.saveImage(
          suggested,
          new Uint8Array(await blob.arrayBuffer()),
        );

        if (path) notify('Saved image');
      } else {
        downloadBlob(blob, suggested);
        notify('Saved image');
      }
    } catch (err) {
      notify(`Couldn't save the image: ${ipcErrorMessage(err)}`, 'error');
    }
  };

  const keys = useLatest({copy, save});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isShortcut('image-copy', e)) {
        // Selected text (the image's name) copies as text, as usual.
        if (window.getSelection()?.toString()) return;
        e.preventDefault();
        e.stopPropagation();
        void keys.current.copy();
      } else if (isShortcut('image-save', e)) {
        e.preventDefault();
        e.stopPropagation();
        void keys.current.save();
      }
    };

    // Captured, so the viewer gets them before the app's own keys.
    window.addEventListener('keydown', onKey, true);

    return () => window.removeEventListener('keydown', onKey, true);
  }, [keys]);

  return {copy, save};
}

/** The image's bytes, from a data URL or the host's preview scheme (both allowed by the page's connect-src). */
async function imageBlob(src: string): Promise<Blob> {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`the image didn't load (${res.status})`);

  return res.blob();
}

/** The clipboard takes images only as PNG; anything else is drawn onto a canvas and read back as one. */
async function asPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  // Drawn from a data URL: the page may load those as images, and they never taint the canvas.
  const img = new Image();
  img.src = await dataUrl(blob);
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || 1024;
  canvas.height = img.naturalHeight || 1024;
  canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);

  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      b => (b ? resolve(b) : reject(new Error("it isn't a readable image"))),
      'image/png',
    ),
  );
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
    reader.readAsDataURL(blob);
  });
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The name to suggest when saving: the attachment's, with the extension of what the bytes really are. */
function fileName(name: string, type: string): string {
  const ext = EXTENSIONS[type];
  if (!ext) return name.slice(0, MAX_ATTACHMENT_NAME_LENGTH);
  const dot = name.lastIndexOf('.');
  const current = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (current === ext || (ext === 'jpg' && current === 'jpeg')) return name;
  const base =
    dot > 0 && Object.values(EXTENSIONS).includes(current)
      ? name.slice(0, dot)
      : name;

  const maxBase = Math.max(1, MAX_ATTACHMENT_NAME_LENGTH - ext.length - 1);

  return `${(base || 'image').slice(0, maxBase)}.${ext}`;
}
