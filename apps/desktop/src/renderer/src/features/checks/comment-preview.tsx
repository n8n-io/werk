import type {PrComment} from '@n8n-werk/protocol/host-api/checks';
import {useState} from 'react';

import {Markdown} from '@/components/markdown';
import {cn} from '@/lib/utils';

/** Compact author avatar: uses GitHub's avatar image when available, falling back to an initial monogram. */
export function CommentAvatar({
  author,
  avatarUrl,
  size = 18,
}: {
  author: string | null;
  avatarUrl?: string | null;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  const label = author ?? 'Someone';
  const initial = label.slice(0, 1).toUpperCase();

  if (avatarUrl && !failed) {
    return (
      <img
        src={avatarUrl}
        alt={label}
        width={size}
        height={size}
        loading="lazy"
        onError={() => setFailed(true)}
        style={{width: size, height: size}}
        className="shrink-0 rounded-full bg-surface object-cover"
      />
    );
  }

  return (
    <span
      aria-hidden
      style={{width: size, height: size}}
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-floor-hover text-[10px] font-semibold text-muted-ink select-none"
    >
      {initial}
    </span>
  );
}

/**
 * Compact 3-line-max preview of a PR comment body.
 * Markdown is rendered normally (with raw HTML stripped), images are contained within the card,
 * and long bodies clamp cleanly at 3 lines.
 */
export function CommentPreview({
  comment,
  className,
}: {
  comment: Pick<PrComment, 'body'>;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'line-clamp-3 overflow-hidden text-[12px] leading-[1.45] text-ink',
        '[&_p]:mb-1 [&_p:last-child]:mb-0',
        '[&_ul]:mb-1 [&_ul]:pl-4 [&_ol]:mb-1 [&_ol]:pl-4 [&_li]:my-0',
        '[&_pre]:my-1 [&_pre]:max-h-14 [&_pre]:overflow-hidden',
        '[&_img]:my-1 [&_img]:block [&_img]:max-h-24 [&_img]:max-w-full [&_img]:rounded-xs [&_img]:object-contain',
        className,
      )}
    >
      <Markdown text={comment.body} skipHtml />
    </div>
  );
}
