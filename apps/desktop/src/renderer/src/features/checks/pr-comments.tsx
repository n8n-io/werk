import type {PrComment} from '@n8n-werk/protocol/host-api/checks';
import {ChevronRightIcon, ExternalLinkIcon} from 'lucide-react';
import {useState} from 'react';

import {relativeTime} from '@/lib/relative-time';
import {cn} from '@/lib/utils';

import {CommentAvatar, CommentPreview} from './comment-preview';

/** The pull request's top-level comments: compact 3-line previews that open on GitHub. */
export function PrComments({comments}: {comments: PrComment[]}) {
  const [open, setOpen] = useState(true);
  if (comments.length === 0) return null;

  return (
    <div className="flex flex-col gap-2 px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(o => !o)}
          className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-muted-soft hover:text-ink"
        >
          <ChevronRightIcon
            size={12}
            className={cn('shrink-0 transition-transform', open && 'rotate-90')}
          />
          Comments
        </button>
        <span className="font-mono text-[11px] text-muted-soft tabular-nums">
          {comments.length}
        </span>
      </div>
      <ul className={cn('flex flex-col gap-1.5', !open && 'hidden')}>
        {comments.map(c => (
          <li key={c.id}>
            <a
              href={c.url}
              target="_blank"
              rel="noreferrer"
              className="group block rounded-(--radius-sm) bg-surface px-2.5 py-2 text-left transition-colors hover:bg-floor-hover"
            >
              <div className="flex items-center gap-1.5">
                <CommentAvatar
                  author={c.author}
                  avatarUrl={c.authorAvatarUrl}
                  size={18}
                />
                <span className="truncate text-[12px] font-medium text-ink">
                  {c.author ?? 'Someone'}
                </span>
                <span className="text-[11px] text-muted-soft">
                  {relativeTime(new Date(c.createdAt).getTime())}
                </span>
                <ExternalLinkIcon
                  size={11}
                  className="ml-auto shrink-0 text-muted-soft group-hover:text-ink"
                />
              </div>
              <CommentPreview comment={c} className="mt-1 pl-[24px]" />
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
