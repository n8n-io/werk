import {CheckIcon, CopyIcon} from 'lucide-react';
import {useEffect, useState} from 'react';

import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {writeClipboard} from '@/lib/clipboard';
import {cn} from '@/lib/utils';

/**
 * An icon button that copies `text` (and optional `html`) and shows a tick for a moment. Hidden until hovered or
 * focused: pass the parent group's hover class in `className` (e.g. `group-hover/header:opacity-100`) to reveal it.
 * Always shown on touch screens, which have no hover.
 */
export function CopyButton({
  text,
  html,
  label,
  className,
}: {
  text: string;
  /** Optional rich HTML representation written alongside `text/plain` (e.g. `<pre><code>` for code blocks). */
  html?: string;
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);

    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            className={cn(
              'shrink-0 cursor-pointer rounded-(--radius-xs) p-1 text-muted-ink transition-opacity hover:bg-floor-hover hover:text-ink focus-visible:opacity-100',
              copied
                ? 'opacity-100'
                : 'opacity-0 [@media(hover:none)]:opacity-100',
              className,
            )}
            onClick={() =>
              void writeClipboard(text, html)
                .then(() => setCopied(true))
                .catch(() => {})
            }
          />
        }
      >
        {copied ? (
          <CheckIcon size={14} className="text-success-ink" />
        ) : (
          <CopyIcon size={14} />
        )}
      </TooltipTrigger>
      <TooltipContent>{copied ? 'Copied' : label}</TooltipContent>
    </Tooltip>
  );
}
