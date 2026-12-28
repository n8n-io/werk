import {isFollowUrl} from '@n8n-werk/protocol';
import {ChevronDownIcon} from 'lucide-react';
import {
  Fragment,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import {LinkChip} from '@/components/link-chip';
import {copyWithUrls, useChipSelection} from '@/components/link-chips';
import {MENTION_RE, MentionChip, mentionOf} from '@/features/mentions';
import {cn} from '@/lib/utils';

/** Height a user message is cut to before it fades out behind "Show more" (about 10 lines). */
const COLLAPSED_PX = 240;

const URL_RE = /https?:\/\/[^\s<>"'`]+/g;
const CHIP_RE = /https?:\/\/[^\s<>"'`]+|\[Image (\d+)\]/g;

/** Draws the chip for `[Image n]` (1-based), or null when the message has no such image. */
export type RenderImageChip = (n: number) => ReactNode | null;

/** Splits text into plain runs, `@` mentions, clickable links (opened in the system browser) and `[Image n]` chips. */
function linkify(text: string, renderImage?: RenderImageChip): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;

  for (const match of text.matchAll(MENTION_RE)) {
    if (match.index > last)
      out.push(...links(text.slice(last, match.index), last, renderImage));
    out.push(<MentionChip key={`m${match.index}`} m={mentionOf(match)} />);
    last = match.index + match[0].length;
  }

  if (last < text.length)
    out.push(...links(text.slice(last), last, renderImage));

  return out;
}

/** Keep balanced parentheses in paths, but not a closing delimiter from the surrounding prose. */
function trimUrl(value: string): string {
  let extra = 0;

  for (const char of value) {
    if (char === '(') extra--;
    if (char === ')') extra++;
  }

  let end = value.length;

  while (end > 0) {
    const last = value.charAt(end - 1);
    if (last === ')' && extra > 0) extra--;
    else if (!'.,;:!?]}'.includes(last)) break;
    end--;
  }

  return value.slice(0, end);
}

/** A run of text between mentions, its links and image chips keyed by where they are in the whole message. */
function links(
  text: string,
  offset: number,
  renderImage?: RenderImageChip,
  allowUrl?: (url: string) => boolean,
): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;

  for (const match of text.matchAll(renderImage ? CHIP_RE : URL_RE)) {
    const start = match.index ?? 0;

    if (match[1]) {
      const chip = renderImage?.(Number(match[1]));
      if (!chip) continue;
      if (start > last) out.push(text.slice(last, start));
      out.push(<Fragment key={offset + start}>{chip}</Fragment>);
      last = start + match[0].length;
      continue;
    }

    const url = trimUrl(match[0]);
    if (start > last) out.push(text.slice(last, start));
    if (allowUrl && !allowUrl(url)) out.push(url);
    else out.push(<LinkChip key={offset + start} url={url} />);

    last = start + url.length;
  }

  if (last < text.length) out.push(text.slice(last));

  return out;
}

/** Remote notices are plain text, not Markdown, mentions or attachments. */
export function NoticeText({text}: {text: string}): ReactNode {
  return <>{links(text, 0, undefined, isFollowUrl)}</>;
}

/** A sent user message's text bubble; long ones collapse behind a fade that is itself the "Show more" toggle. */
export function UserMessageText({
  text,
  renderImage,
  tint,
}: {
  text: string;
  renderImage?: RenderImageChip;
  /** A color (hex) to wash the bubble with, as in a bot's conversation, where it's the bot's color. */
  tint?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [open, setOpen] = useState(false);
  useChipSelection(ref);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Measure the full text height, so the bubble's width changes (window resize) re-decide it. The observer's first
    // report comes after layout and before paint, so the bubble never shows uncollapsed, and opening a thread doesn't
    // force a layout per message.
    const measure = () => setOverflows(el.scrollHeight > COLLAPSED_PX + 24);
    const observer = new ResizeObserver(measure);
    observer.observe(el);

    return () => observer.disconnect();
  }, []);

  const collapsed = overflows && !open;

  return (
    <div className="flex max-w-full flex-col items-end">
      <div
        ref={ref}
        dir="auto"
        className={cn(
          'relative max-w-full overflow-hidden rounded-[20px] rounded-br-[6px] px-4 py-2.5 whitespace-pre-wrap wrap-anywhere text-ink [unicode-bidi:plaintext]',
          tint ? 'bg-(--bubble)' : 'bg-surface-card dark:bg-surface-strong',
          overflows && 'pb-10',
        )}
        style={{
          ...(collapsed && {maxHeight: COLLAPSED_PX}),
          ...(tint && {
            '--bubble': `color-mix(in srgb, ${tint} 20%, var(--color-surface))`,
          }),
        }}
        onCopy={copyWithUrls}
      >
        {linkify(text, renderImage)}
        {overflows && (
          // The faded bottom edge is the toggle, so the whole strip is clickable.
          <button
            type="button"
            dir="ltr"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className={cn(
              'absolute inset-x-0 bottom-0 flex cursor-pointer items-end justify-end px-4 pb-2.5 type-small font-medium text-muted-ink transition-[color] duration-(--duration-fast) hover:text-ink',
              collapsed
                ? cn(
                    'h-20 bg-gradient-to-t from-40% to-transparent',
                    tint
                      ? 'from-(--bubble)'
                      : 'from-surface-card dark:from-surface-strong',
                  )
                : 'h-10',
            )}
          >
            <span className="flex items-center gap-1">
              {open ? 'Show less' : 'Show more'}
              <ChevronDownIcon size={14} className={cn(open && 'rotate-180')} />
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
