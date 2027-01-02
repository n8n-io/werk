import {GitForkIcon, PlusIcon} from 'lucide-react';
import {type FormEvent, useEffect, useRef, useState} from 'react';

import {ArrowUpIcon, SpinnerIcon} from '@/components/icons';
import {Button} from '@/components/ui/button';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {isSubmitEnter, useEnterSubmits} from '@/lib/send-key';
import {cn} from '@/lib/utils';

const MAX_TEXTAREA_HEIGHT = 192;

/**
 * Toolbar button + chat-box-styled popover for starting a new task on the board
 * (creates a worktree + thread in the first stage).
 */
export function NewTaskPopover({
  stageName,
  onSend,
}: {
  stageName: string;
  onSend: (title: string) => Promise<boolean>;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const enterSubmits = useEnterSubmits();
  const sendingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const canSend = text.trim().length > 0;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`;
  }, [text, open]);

  async function submit() {
    const trimmed = text.trim();
    if (!trimmed || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);

    try {
      const ok = await onSend(trimmed);

      if (ok) {
        setText('');
        setOpen(false);
      }
    } catch {
      // Caller handles displaying the error; keep draft and popover open.
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void submit();
  }

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        if (sendingRef.current) return;
        setOpen(next);
      }}
    >
      <PopoverTrigger
        render={<Button type="button" size="sm" className="h-8 gap-1.5 px-3" />}
      >
        <PlusIcon size={13} />
        New task
      </PopoverTrigger>
      <PopoverContent
        aria-label="New task"
        align="end"
        sideOffset={8}
        className="w-[440px] max-w-[calc(100vw-2rem)] gap-1 rounded-[16px] border border-hairline bg-surface pt-3 pr-3 pb-2 pl-4 shadow-(--shadow-md) transition-[border-color,box-shadow] duration-(--duration-fast) ease-(--ease-out) focus-within:border-hairline-strong/30"
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            if (!sendingRef.current) setOpen(false);
          }
        }}
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-1.5">
          <textarea
            dir="auto"
            ref={textareaRef}
            autoFocus
            rows={2}
            maxLength={20_000}
            value={text}
            disabled={sending}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => {
              if (isSubmitEnter(e)) {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder="What should the agent work on?"
            aria-label="New board task"
            className="max-h-48 min-h-[44px] w-full resize-none bg-transparent text-[13.5px] leading-[1.55] text-ink placeholder:text-muted-soft focus:outline-none disabled:opacity-60"
          />

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="inline-flex min-w-0 items-center gap-1.5 type-caption text-muted-soft">
              <GitForkIcon size={11.5} className="shrink-0" />
              <span className="truncate">
                Starts a worktree + thread in {stageName}
              </span>
            </span>

            <Button
              type="submit"
              size="icon-sm"
              disabled={sending || !canSend}
              title={enterSubmits ? 'Send to board (Enter)' : 'Send to board'}
              aria-label="Send to board"
              className={cn(
                'shrink-0 rounded-full transition-colors duration-(--duration-fast) disabled:opacity-100',
                canSend && !sending
                  ? 'bg-accent-3 text-on-accent-3 hover:bg-accent-3 active:bg-accent-3'
                  : 'border border-hairline bg-surface-soft text-muted-soft',
              )}
            >
              {sending ? <SpinnerIcon size={13} /> : <ArrowUpIcon />}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
