import {LinkIcon} from 'lucide-react';

import {cn} from '@/lib/utils';

import {linkChipClass, linkLabel} from './link-chips';

/** An "L2" link chip in a sent message: icon, underlined short label and ↗; hover shows the URL, click opens it. */
export function LinkChip({url, title}: {url: string; title?: string}) {
  return (
    <a
      dir="ltr"
      href={url}
      target="_blank"
      rel="noreferrer"
      title={url}
      data-link-url={url}
      className={linkChipClass.root}
    >
      <LinkIcon size={12} className={linkChipClass.icon} aria-hidden />
      <span className={cn(linkChipClass.label)}>{linkLabel(url, title)}</span>
      <span className={linkChipClass.arrow} aria-hidden>
        ↗
      </span>
    </a>
  );
}
