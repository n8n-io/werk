import {isFollowUrl, type McpUpdateCard} from '@n8n-loop/protocol';
import {BellIcon, ExternalLinkIcon} from 'lucide-react';
import {type ReactNode, useRef} from 'react';

import {copyWithUrls, useChipSelection} from '@/components/link-chips';
import {LinkMenu} from '@/components/link-menu';
import {cn} from '@/lib/utils';

import {NoticeText} from './user-message-text';

export function McpUpdate({
  update,
  text,
}: {
  update: McpUpdateCard | true;
  text: string;
}): ReactNode {
  const card = update === true ? undefined : update;
  const ref = useRef<HTMLDivElement>(null);
  useChipSelection(ref);
  const action = card?.link;
  const source = card?.subjectUrl;
  const body = card ? card.detail : text;

  return (
    <div
      ref={ref}
      onCopy={copyWithUrls}
      className="flex w-fit max-w-[min(100%,540px)] items-start gap-2.5 rounded-[12px] border border-hairline-soft bg-surface-card px-3.5 py-2.5 type-small text-ink wrap-anywhere"
    >
      <BellIcon
        aria-hidden
        size={14}
        className={cn(
          'mt-0.5 shrink-0',
          card?.category === 'attention'
            ? 'text-warning-ink'
            : 'text-muted-ink',
        )}
      />
      {/* copyWithUrls reads textContent. Keep line breaks between the flex rows. */}
      <div className="flex min-w-0 flex-col gap-1">
        {card && (
          <>
            <div className="font-medium">{card.label}</div>
            {'\n'}
            <div className="type-caption text-muted-ink">
              {card.server} · {card.subject}
            </div>
          </>
        )}
        {card && body && '\n'}
        {body && (
          <div className="whitespace-pre-wrap">
            <NoticeText text={body} />
          </div>
        )}
        {(action || source) && '\n'}
        {(action || source) && (
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {action && (
              <UpdateLink url={action.url} label={action.label} showPath />
            )}
            {action && source && source !== action.url && '\n'}
            {source && source !== action?.url && (
              <UpdateLink url={source} label="View source" />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function UpdateLink({
  url,
  label,
  showPath,
}: {
  url: string;
  label: string;
  showPath?: boolean;
}) {
  if (!isFollowUrl(url)) return null;
  const {host, pathname} = new URL(url);

  return (
    <LinkMenu href={url}>
      <a
        className="inline-flex min-w-0 items-center gap-1 font-medium text-blue-600 hover:underline dark:text-blue-400"
        href={url}
        data-link-url={url}
        target="_blank"
        rel="noreferrer"
        title={url}
      >
        {label}{' '}
        <span className="type-caption text-muted-ink">
          {host}
          {showPath && pathname.length <= 48 && pathname !== '/'
            ? pathname
            : ''}
        </span>
        <ExternalLinkIcon aria-hidden size={12} className="shrink-0" />
      </a>
    </LinkMenu>
  );
}
