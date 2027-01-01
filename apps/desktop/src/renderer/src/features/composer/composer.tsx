import {
  MessageReferenceList,
  type MessageReference,
  type MessageWhileRunning,
  type SkillInfo,
} from '@n8n-werk/protocol';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_MB,
} from '@n8n-werk/protocol/host-api/inputs';
import {fileView} from '@n8n-werk/protocol/host-api/preview';
import {Maximize2Icon, Minimize2Icon} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useLayoutEffect,
} from 'react';

import {
  AttachmentChip,
  type AttachmentView,
} from '@/components/attachment-chip';
import {BOT_GUTTER, COLUMN_GUTTER} from '@/components/bot-row';
import {
  ArrowUpIcon,
  PaperclipIcon,
  SpinnerIcon,
  StopIcon,
} from '@/components/icons';
import {ReferenceChipList} from '@/components/reference-chip';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent} from '@/components/ui/dialog';
import {
  Tooltip,
  TooltipContent,
  TooltipShortcut,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import type {MentionScope} from '@/features/mentions';
import {
  COMPOSER_INPUT,
  dismissFocusedPopup,
  hasFocusProtectedOverlay,
} from '@/lib/focus';
import {host, previewSrc} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify, showNotice} from '@/lib/notify';
import {sendKeyLabel, useSendKey} from '@/lib/send-key';
import {isShortcut, shortcutHint} from '@/lib/shortcuts';
import {cn} from '@/lib/utils';

import {
  formatOversizedFileError,
  isUnreadableFileError,
  normalizeAttachmentName,
} from './attachment-validation';
import {ComposerInput, type ComposerInputHandle} from './composer-input';
import {keptDrafts, onFillDraft, onResetDraft} from './kept-drafts';
import {keepSentPast, shownPromptSuggestion} from './prompt-suggestion';
import {imageTokensToSegments, type Segment, segmentsToText} from './segments';
import {
  type Attachments,
  mapAcceptedAttachments,
  type PendingAttachment,
} from './use-attachments';
import {parseBtw} from './use-btw';
import {useDoubleEscape} from './use-double-escape';

/** The strip under the transcript that holds the composer, or an error in its place. */
export function ComposerDock({
  className,
  bot,
  ...props
}: React.ComponentProps<'div'> & {
  /** In a bot's conversation: its sides match the transcript's, which leave room for the bot's face (BOT_GUTTER). */
  bot?: boolean;
}) {
  // The page above always reserves its scrollbar's width on both sides (so its left and right insets match), so the
  // dock reserves it too and both centre alike.
  return (
    <div className="@container/chat w-full shrink-0 overflow-hidden md:[scrollbar-gutter:stable_both-edges]">
      <div
        className={cn(
          'mx-auto flex w-full max-w-(--content-width) flex-col gap-2 pt-2 pb-4 max-md:gap-1.5 max-md:pt-1.5 max-md:pb-[max(0.625rem,env(safe-area-inset-bottom))]',
          COLUMN_GUTTER,
          bot && BOT_GUTTER,
          className,
        )}
        {...props}
      />
    </div>
  );
}

/**
 * A file waiting to be sent. An HTML page, PDF, video or audio file is handed to main, which serves it like a sent
 * one, so it can be viewed (a page with its scripts running, sandboxed) before it's stored; a text file is read here.
 * Images, SVGs included, show their thumbnail.
 */
function PendingChip({
  attachment,
  onRemove,
}: {
  attachment: PendingAttachment;
  onRemove: () => void;
}) {
  const {file} = attachment;
  const normalizedName = normalizeAttachmentName(file.name);
  const kind = fileView(normalizedName)?.kind;
  const served =
    kind === 'page' || kind === 'pdf' || kind === 'video' || kind === 'audio';

  const [url, setUrl] = useState<string | null>();
  const removeRef = useRef(onRemove);
  useLayoutEffect(() => {
    removeRef.current = onRemove;
  });

  useEffect(() => {
    if (!served) return;
    let live = true;
    const label = normalizedName || 'file';

    const stage = async (): Promise<string | null> => {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(formatOversizedFileError(label, file.size));
      }

      if (kind === 'page') {
        const html = await file.text();

        if (html.length > MAX_ATTACHMENT_BYTES) {
          throw new Error(
            `${label} is too large. Files must be under ${MAX_ATTACHMENT_MB} MB.`,
          );
        }

        return host.stagePendingPage(html);
      }

      const bytes = new Uint8Array(await file.arrayBuffer());

      if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
        throw new Error(formatOversizedFileError(label, bytes.byteLength));
      }

      return host.stagePendingFile(normalizedName, bytes);
    };

    stage()
      .then(staged => live && setUrl(staged))
      .catch(err => {
        if (!live) return;
        const message = isUnreadableFileError(err)
          ? `Couldn't read ${label}. Check that the file still exists and is readable.`
          : ipcErrorMessage(err);

        notify(
          message.includes(label)
            ? message
            : `Couldn't attach ${label}: ${message}`,
          'error',
        );

        removeRef.current();
      });

    return () => {
      live = false;
    };
  }, [file, kind, normalizedName, served]);

  const loadText = useCallback(() => file.text(), [file]);
  const view: AttachmentView | undefined =
    served && url
      ? {kind, src: previewSrc(url)}
      : kind === 'text'
        ? {kind, load: loadText}
        : undefined;

  return (
    <AttachmentChip
      name={normalizedName || 'Pasted image'}
      preview={attachment.preview}
      view={view}
      onRemove={onRemove}
    />
  );
}

/** What sending does while the agent works, per the user's setting: the box's hint and the send button's label. */
const WHILE_RUNNING: Record<
  MessageWhileRunning,
  {placeholder: string; later: string; label: string}
> = {
  steer: {
    placeholder: 'Steer the agent while it works…',
    later: 'or steer the agent',
    label: 'Steer',
  },
  queue: {
    placeholder: 'Queue a message for when the agent is done…',
    later: 'or queue a message for later',
    label: 'Queue',
  },
  interrupt: {
    placeholder: 'Interrupt the agent with a new message…',
    later: 'or interrupt with a new message',
    label: 'Interrupt',
  },
};

/** Images that already got their chip in the text, so deleting the chip doesn't bring it back. */
const placedImages = new Set<string>();

const isImage = (a: PendingAttachment) => a.file.type.startsWith('image/');

export function Composer({
  draftKey,
  disabled,
  running,
  turnStartedAt,
  sending = false,
  restored,
  onRestored,
  attachments,
  onSend,
  onQueue,
  onBtw,
  onStop,
  left,
  above,
  right,
  below,
  docked = true,
  focusOnMount = !docked,
  awaiting = null,
  whileRunning = 'steer',
  skills,
  mentions,
  placeholder = 'Describe a task…',
  sameHint = false,
  bot = false,
  tray,
  comments = 0,
  pinned = false,
  onComposingChange,
  suggestion = null,
}: {
  /** The agent's guess at the next message, offered in the box while it's idle and empty; Tab puts it in. */
  suggestion?: string | null;
  /** Inside the box above the text, e.g. the thread's comments waiting to go out. */
  tray?: React.ReactNode;
  /** How many comments wait in the tray: the box can send with no text, which is then their note. */
  comments?: number;
  /** True when a pinned item (e.g. a task) waits in the tray and can be sent with or without extra instructions. */
  pinned?: boolean;
  /** In a bot's conversation, where the dock lines up with its chat (see ComposerDock). */
  bot?: boolean;
  /** The hint in an idle, empty box; e.g. a bot's conversation says who the message goes to. */
  placeholder?: string;
  /** Keep that hint while the agent works too, as a chat does, instead of saying what sending would do to the run. */
  sameHint?: boolean;
  /** What a message sent while the agent works does, so the hints say so. */
  whileRunning?: MessageWhileRunning;
  /** Skills offered when the user types `/`. */
  skills?: SkillInfo[];
  /** Where the message is written, which decides what `@` offers: files, threads, projects, bots and apps. */
  mentions?: MentionScope;
  /** Which thread's draft the box shows; each keeps its own unsent text. */
  draftKey: string;
  /** When the running turn started, which tells it from the thread's next one. */
  turnStartedAt?: number;
  disabled: boolean;
  running: boolean;
  /** A message is on its way to starting a turn; stopping then brings it back into the box. */
  sending?: boolean;
  /** A message the user stopped before the agent did anything, to put back in the box; taken once, then `onRestored`. */
  restored?: {
    text: string;
    files: PendingAttachment[];
    references?: MessageReference[];
    draftKey?: string;
  } | null;
  onRestored?: () => void;
  /** Files to send with the message; the composer adds pasted and picked files to them. */
  attachments: Attachments;
  /**
   * `typed`: the text is what the user wrote in the box, rather than the suggested prompt taken as it was. It lets
   * the turn act on the user's word (see `typed` on `turn.started`).
   */
  onSend: (
    text: string,
    attachments: PendingAttachment[],
    typed: boolean,
    references?: MessageReference[],
  ) => void;
  /** Takes a message sent while the agent works, to go out after it; without it, sending waits for the agent. */
  onQueue?: (
    text: string,
    attachments: PendingAttachment[],
    typed: boolean,
    references?: MessageReference[],
  ) => void;
  /** Handles a `/btw <question>` ephemeral side question without interrupting or queueing on the thread. */
  onBtw?: (question: string) => void;
  onStop: () => void;
  /** Controls in the bottom-left of the composer, e.g. model and policy. */
  left?: React.ReactNode;
  /** Shown directly above the text box, e.g. context usage. */
  above?: React.ReactNode;
  /** Status shown just before the send button, e.g. the context ring. */
  right?: React.ReactNode;
  /** Shown under the box, e.g. where the thread works. */
  below?: React.ReactNode;
  /** False when the composer sits in the page instead of the bottom dock. */
  docked?: boolean;
  /** Focus the box when it mounts; defaults to true only when not docked. */
  focusOnMount?: boolean;
  /** What the agent is stopped on in the transcript, waiting for the user; changes the hint in the box. */
  awaiting?: 'answers' | 'approval' | null;
  /** Called when the input box transitions between empty and non-empty (e.g. to pause/resume a thread's bot queue). */
  onComposingChange?: (composing: boolean, draftKey: string) => void;
}) {
  const [draft, setDraft] = useState(() => ({
    key: draftKey,
    segments: keptDrafts.get(draftKey) ?? [],
    references: keptDrafts.getReferences(draftKey),
  }));

  // Another thread opened: show its draft instead (the input remounts on the key).
  if (draft.key !== draftKey)
    setDraft({
      key: draftKey,
      segments: keptDrafts.get(draftKey) ?? [],
      references: keptDrafts.getReferences(draftKey),
    });
  const segments =
    draft.key === draftKey ? draft.segments : (keptDrafts.get(draftKey) ?? []);

  const references =
    draft.key === draftKey
      ? draft.references
      : keptDrafts.getReferences(draftKey);

  // Archiving this new thread's page from the sidebar empties the box: a fresh input, as on another page.
  const [resets, setResets] = useState(0);
  useEffect(
    () =>
      onResetDraft(key => {
        if (key !== draftKey) return;
        setDraft({key, segments: [], references: []});
        setResets(n => n + 1);
      }),
    [draftKey],
  );

  // A mod filled this page's box while it was open: show what's kept now, in a fresh input.
  useEffect(
    () =>
      onFillDraft(key => {
        if (key !== draftKey) return;
        setDraft({
          key,
          segments: keptDrafts.get(key) ?? [],
          references: keptDrafts.getReferences(key),
        });

        setResets(n => n + 1);
      }),
    [draftKey],
  );

  // The attached images, in the strip's order; their chips in the text are numbered by it.
  const images = useMemo(
    () =>
      attachments.items
        .filter(isImage)
        .map(a => ({key: a.key, preview: a.preview})),
    [attachments.items],
  );

  // Chips are only how links and images are shown: the full URL and `[Image n]` are what's sent.
  const text = segmentsToText(segments, images);
  const composing = Boolean(
    text.trim() || attachments.items.length || references.length,
  );

  const lastReported = useRef<{key: string; composing: boolean} | null>(null);

  useEffect(() => {
    const prev = lastReported.current;

    if (prev && prev.key !== draftKey && prev.composing) {
      onComposingChange?.(false, prev.key);
    }

    if (!prev || prev.key !== draftKey || prev.composing !== composing) {
      lastReported.current = {key: draftKey, composing};
      onComposingChange?.(composing, draftKey);
    }
  }, [draftKey, composing, onComposingChange]);

  useEffect(() => {
    return () => {
      const prev = lastReported.current;

      if (prev?.composing) {
        onComposingChange?.(false, prev.key);
      }

      lastReported.current = null;
    };
  }, [onComposingChange]);

  const onInputChange = useCallback(
    (next: Segment[]) =>
      setDraft(d => {
        keptDrafts.set(d.key, next);

        return {...d, segments: next};
      }),
    [],
  );

  const removeReference = useCallback(
    (id: string) =>
      setDraft(d => {
        const next = d.references.filter(r => r.id !== id);
        keptDrafts.setReferences(d.key, next);

        return {...d, references: next};
      }),
    [],
  );

  const input = useRef<ComposerInputHandle>(null);
  const picker = useRef<HTMLInputElement>(null);
  const btwQuestion = onBtw ? parseBtw(text) : null;
  const canSend = Boolean(
    text.trim() ||
    attachments.items.length ||
    references.length ||
    comments > 0 ||
    pinned,
  );

  const box = useRef<HTMLDivElement>(null);
  const stopArmed = useDoubleEscape({
    box,
    run: running || sending ? `${draftKey} ${turnStartedAt ?? ''}` : null,
    onStop,
  });

  const escapeHint = stopArmed ? 'Press Esc again to stop' : '';

  const queueing = running && onQueue !== undefined;
  const mode = WHILE_RUNNING[whileRunning];
  const sendKey = useSendKey();
  const modSubmit = sendKey === 'mod-enter';
  const submitShortcut = sendKeyLabel(sendKey);
  const focusShortcut = shortcutHint('focus-composer');
  const stopShortcut = shortcutHint('stop-agent');
  const sendLabel = btwQuestion
    ? 'Ask side question'
    : running
      ? mode.label
      : 'Send';

  const [focusKey, setFocusKey] = useState<string | null>(null);
  const focused = !disabled && focusKey === draftKey;
  const wasFocused = useRef(false);
  useEffect(() => {
    if (wasFocused.current && !focused && !hasFocusProtectedOverlay()) {
      input.current?.focus();
    }

    wasFocused.current = focused;
  }, [focused]);

  const setFocused = useCallback(
    (next: boolean | ((v: boolean) => boolean)) => {
      setFocusKey(prev => {
        const current = prev === draftKey;
        const open = typeof next === 'function' ? next(current) : next;

        return open ? draftKey : null;
      });
    },
    [draftKey],
  );

  useEffect(() => {
    if (disabled) return;

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      if (e.key === 'Escape' && focused) {
        e.preventDefault();
        setFocused(false);
      } else if (isShortcut('focus-composer', e)) {
        const target = e.target as HTMLElement | null;
        if (!focused && target?.closest?.('.xterm, [role="dialog"]')) return;
        e.preventDefault();
        dismissFocusedPopup();
        setFocused(v => !v);
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [disabled, focused, setFocused]);

  // The suggestion the user sent past stays hidden until the host's push that clears it arrives.
  const [sentPast, setSentPast] = useState<string | null>(null);
  // Once the host has cleared it, the next guess shows even when it says the same thing.
  const keptSentPast = keepSentPast(sentPast, suggestion);
  if (keptSentPast !== sentPast) setSentPast(keptSentPast);
  const shownSuggestion = shownPromptSuggestion({
    suggestion,
    text,
    attachments: attachments.items.length,
    comments,
    running,
    sending,
    disabled,
    dismissed: keptSentPast,
  });

  const submit = () => {
    if (!canSend || disabled) return;

    if (btwQuestion && onBtw) {
      onBtw(btwQuestion);
      input.current?.set([]);
      setFocused(false);

      return;
    }

    if (running && !onQueue) return;
    setSentPast(suggestion);
    // The agent's suggestion sent unchanged is the agent's wording, not the user's.
    const typed = text.trim() !== suggestion?.trim();
    const outgoingReferences = references.length ? references : undefined;
    if (running)
      onQueue?.(text.trim(), attachments.items, typed, outgoingReferences);
    else onSend(text.trim(), attachments.items, typed, outgoingReferences);
    input.current?.set([]);
    attachments.clear();

    if (references.length) {
      keptDrafts.setReferences(draftKey, []);
      setDraft(d => ({...d, references: []}));
    }

    setFocused(false);
  };

  // A newly attached image gets a chip where the caret is, once there's something typed for it to sit in; on an
  // empty box it only goes in the strip. Deleting the chip later leaves the image attached.
  useEffect(() => {
    const fresh = images.filter(i => !placedImages.has(i.key)).map(i => i.key);
    if (!fresh.length) return;
    for (const key of fresh) placedImages.add(key);
    const typed = (input.current?.get() ?? []).some(s =>
      typeof s === 'string' ? s.trim() !== '' : !('image' in s),
    );

    if (typed) input.current?.insertImages(fresh);
  }, [images]);

  // Put a stopped message back, ahead of anything typed since, its `[Image n]` as chips again.
  const {add} = attachments;
  const warnedRestoreRef = useRef<typeof restored>(null);
  useEffect(() => {
    if (!restored) {
      warnedRestoreRef.current = null;

      return;
    }

    if (restored.draftKey && restored.draftKey !== draftKey) return;

    // Validate the complete merged reference list before mutating the draft so a failed
    // message never silently drops references or corrupts the current draft.
    let nextRefs = keptDrafts.getReferences(draftKey);

    if (restored.references?.length) {
      const seen = new Set(nextRefs.map(r => r.id));
      const merged = [...nextRefs];

      for (const ref of restored.references) {
        if (seen.has(ref.id)) continue;
        seen.add(ref.id);
        merged.push(ref);
      }

      const parsed = MessageReferenceList.safeParse(merged);

      if (!parsed.success) {
        if (warnedRestoreRef.current !== restored) {
          warnedRestoreRef.current = restored;
          const reason =
            parsed.error.issues[0]?.message ??
            'Combined references exceed the per-message limit.';

          showNotice({
            id: 'composer-restore-overflow',
            tone: 'error',
            title: 'Could not restore failed message into this draft',
            lines: [
              reason,
              'Remove some attached references or clear the draft to recover it.',
            ],
          });
        }

        return;
      }

      nextRefs = parsed.data;
    }

    const originalFiles = restored.files.map(a => a.file);
    const added = add(originalFiles);
    const byPosition = mapAcceptedAttachments(originalFiles, added);

    // Preserve each original image's 1-based slot so [Image n] always maps to the same image;
    // null slots strip tokens whose image was rejected (e.g. draft already at the 10-file cap).
    const imageKeys: Array<string | null> = [];
    const addedImages: PendingAttachment[] = [];

    for (let i = 0; i < restored.files.length; i++) {
      const original = restored.files[i];
      if (!original || !isImage(original)) continue;
      const accepted = byPosition[i] ?? null;

      if (accepted) {
        imageKeys.push(accepted.key);
        addedImages.push(accepted);
        placedImages.add(accepted.key);
      } else {
        imageKeys.push(null);
      }
    }

    const current = input.current?.get() ?? keptDrafts.get(draftKey) ?? [];
    const message = imageTokensToSegments(restored.text, imageKeys);
    const next = segmentsToText(current).trim()
      ? [...message, '\n', ...current]
      : message;

    if (restored.references?.length) {
      keptDrafts.setReferences(draftKey, nextRefs);
    }

    if (input.current) {
      input.current.set(next, addedImages);

      if (restored.references?.length) {
        queueMicrotask(() => setDraft(d => ({...d, references: nextRefs})));
      }
    } else {
      keptDrafts.set(draftKey, next);
      setDraft({key: draftKey, segments: next, references: nextRefs});
    }

    warnedRestoreRef.current = null;
    onRestored?.();
  }, [restored, onRestored, add, draftKey, draft.references]);

  const Stack = docked ? ComposerDock : 'div';

  const inputElement = (fill: boolean) => (
    <ComposerInput
      key={`${draftKey}:${resets}:${fill ? 'focus' : 'dock'}`}
      ref={input}
      initial={segments}
      autoFocus={focusOnMount || fill}
      disabled={disabled}
      suggestion={shownSuggestion}
      placeholder={
        shownSuggestion ??
        (disabled
          ? 'Starting the agent…'
          : comments > 0
            ? 'Add a note for these comments…'
            : pinned
              ? 'Add instructions for this task, or send as is…'
              : sameHint
                ? placeholder
                : queueing && awaiting
                  ? `${awaiting === 'answers' ? 'Answer the questions above' : 'Respond above'}, ${mode.later}…`
                  : queueing
                    ? mode.placeholder
                    : sending
                      ? 'Starting…'
                      : placeholder)
      }
      onChange={onInputChange}
      onSubmit={submit}
      submitWithMod={modSubmit}
      fill={fill}
      onPasteFiles={files => attachments.add(files)}
      skills={skills}
      allowBtw={Boolean(onBtw)}
      mentions={mentions}
      images={images}
    />
  );

  const attachmentStrip = attachments.items.length > 0 && (
    <div className="flex gap-2 overflow-x-auto pb-1">
      {attachments.items.map(a => (
        <PendingChip
          key={a.key}
          attachment={a}
          onRemove={() => attachments.remove(a.key)}
        />
      ))}
    </div>
  );

  const referenceStrip = references.length > 0 && (
    <ReferenceChipList
      references={references}
      onRemove={disabled ? undefined : removeReference}
      className="pb-1 pr-7"
    />
  );

  const toolbar = (
    <div className="flex items-center justify-between gap-2">
      {/* Pulled left so the chips' text lines up with the text box. In a narrow window or a narrow pane the chips
          scroll under the send button rather than run into it. */}
      <div className="-ml-2 flex min-w-0 flex-1 items-center gap-0 max-md:overflow-x-auto max-md:[scrollbar-width:none] @max-[440px]/chat:overflow-x-auto @max-[440px]/chat:[scrollbar-width:none]">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="shrink-0 rounded-full text-muted-ink"
                onClick={() => picker.current?.click()}
                disabled={disabled}
                aria-label="Attach files"
              />
            }
          >
            <PaperclipIcon />
          </TooltipTrigger>
          <TooltipContent side="top">Attach files</TooltipContent>
        </Tooltip>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={e => {
            if (e.target.files) attachments.add(e.target.files);
            e.target.value = '';
          }}
        />
        {left}
      </div>
      <span role="status" className="sr-only">
        {escapeHint}
      </span>
      <div className="flex shrink-0 items-center justify-end gap-1.5">
        {escapeHint && (
          <span
            aria-hidden
            className="type-caption whitespace-nowrap text-muted-ink"
          >
            {escapeHint}
          </span>
        )}
        {right}
        {/* While the agent works, typing something brings back the send button, which queues it (or sends /btw). */}
        {(!running || ((queueing || Boolean(btwQuestion)) && canSend)) && (
          <Tooltip>
            {/* Span wrapper lets the tooltip open even while the empty send button is disabled. */}
            <TooltipTrigger render={<span className="inline-flex" />}>
              <Button
                size="icon-sm"
                className={cn(
                  'rounded-full transition-colors duration-(--duration-fast) disabled:opacity-100',
                  // Neutral until there's something to send, so the empty state doesn't look broken.
                  canSend && !disabled
                    ? 'bg-accent-3 text-on-accent-3 hover:bg-accent-3 active:bg-accent-3'
                    : 'border border-hairline bg-surface-soft text-muted-soft',
                )}
                onClick={submit}
                disabled={disabled || !canSend}
                aria-label={sendLabel}
              >
                {/* Sent, and no turn runs yet: the thread, and the worktree it may start in, are being made. */}
                {sending && !canSend ? (
                  <SpinnerIcon size={13} />
                ) : (
                  <ArrowUpIcon />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">
              <span>{sendLabel}</span>
              <TooltipShortcut>{submitShortcut}</TooltipShortcut>
            </TooltipContent>
          </Tooltip>
        )}
        {(running || sending) && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  className="rounded-full"
                  onClick={onStop}
                  aria-label="Stop"
                />
              }
            >
              <StopIcon size={18} />
            </TooltipTrigger>
            <TooltipContent side="top">
              <span>Stop</span>
              {stopShortcut && (
                <TooltipShortcut>{stopShortcut}</TooltipShortcut>
              )}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );

  const focusSheet = focused && (
    <Dialog open onOpenChange={setFocused}>
      <DialogContent
        aria-label="Focus prompt editor"
        showCloseButton={false}
        initialFocus={() =>
          document.querySelector<HTMLElement>(
            `[role="dialog"] ${COMPOSER_INPUT}`,
          )
        }
        overlayClassName="bg-canvas/80 backdrop-blur-md"
        className="flex h-[min(80vh,720px)] w-[min(92vw,820px)] flex-col overflow-hidden rounded-[20px] pt-5 pr-5 pb-3.5 pl-6 sm:max-w-none max-md:h-[85dvh] max-md:w-full max-md:pt-4 max-md:pr-4 max-md:pb-3 max-md:pl-4"
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute top-3 right-3 z-10 rounded-full text-muted-soft transition-colors duration-(--duration-fast) hover:text-ink"
                onMouseDown={e => e.preventDefault()}
                onClick={() => setFocused(false)}
                aria-label="Exit focus mode"
              />
            }
          >
            <Minimize2Icon className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end">
            <span>Exit focus mode</span>
            <TooltipShortcut>Esc</TooltipShortcut>
          </TooltipContent>
        </Tooltip>
        <div className="flex min-h-0 flex-1 flex-col gap-2 pr-8 pb-2">
          {tray}
          {attachmentStrip}
          {referenceStrip}
          {inputElement(true)}
        </div>
        <div className="shrink-0 pt-2">{toolbar}</div>
      </DialogContent>
    </Dialog>
  );

  return (
    <>
      <Stack {...(docked ? {bot} : {className: 'flex flex-col gap-2.5'})}>
        {above}
        <div
          ref={box}
          data-composer-box=""
          className={cn(
            // Relative so it sits over anything above that tucks under its top edge, like the changes bar.
            'relative flex flex-col gap-1 rounded-[16px] border border-hairline bg-surface pt-3 pr-3 pb-2 pl-4 max-md:pt-2.5 max-md:pr-2.5 max-md:pb-2 max-md:pl-3 shadow-(--shadow-md) transition-[border-color,box-shadow] duration-(--duration-fast) ease-(--ease-out) has-[[data-composer-input]:focus]:border-hairline-strong/30',
            disabled && 'bg-surface-soft shadow-none',
          )}
        >
          {!disabled && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="absolute top-2 right-2 z-10 rounded-full text-muted-soft transition-colors duration-(--duration-fast) hover:text-ink"
                    onClick={() => setFocused(true)}
                    aria-label="Open focus editor"
                  />
                }
              >
                <Maximize2Icon className="size-3.5" />
              </TooltipTrigger>
              <TooltipContent side="top" align="end">
                <span>Focus editor</span>
                {focusShortcut && (
                  <TooltipShortcut>{focusShortcut}</TooltipShortcut>
                )}
              </TooltipContent>
            </Tooltip>
          )}
          {tray}
          {!focused && attachmentStrip}
          {!focused && referenceStrip}
          {!focused && <div className="pr-7">{inputElement(false)}</div>}
          {!focused && toolbar}
        </div>
        {below}
      </Stack>
      {focusSheet}
    </>
  );
}
