import type {
  LinkPreview,
  LinkPreviewKind,
  LinkPreviewMatch,
  LinkPreviewOf,
  LinkPreviewResult,
  LinkPreviewSource,
} from '@n8n-werk/protocol/host-api/link-preview';
import {
  type ComponentProps,
  Fragment,
  type ReactElement,
  type ReactNode,
  useRef,
  useState,
} from 'react';

import {SpinnerIcon} from '@/components/icons';
import {SourceIcon} from '@/components/source-icons';
import {
  PreviewCard,
  PreviewCardContent,
  PreviewCardTrigger,
} from '@/components/ui/preview-card';
import {host} from '@/lib/host';
import {cn} from '@/lib/utils';

import {githubPresenter} from './github';
import {linearPresenter} from './linear';
import {plainPresenter} from './plain';

/**
 * How one connector's items show on the card. Every card has the same layout (the app's logo and the item's key, the
 * status at the top right, the title, then a line of details); the connector picks what goes in it.
 */
export interface LinkPreviewPresenter<P extends LinkPreview> {
  /** The app's name, as the card's notes say it: "Linear can't find this issue". */
  app: string;
  /** The status at the top right: its icon and the words beside it. */
  status(item: P): {icon: ReactElement; label: string} | undefined;
  /** The facts under the title, shown joined with " · "; empty ones are left out. */
  details(item: P): ReactNode[];
}

/** One per connector, in its own file; a connector without one doesn't typecheck. */
const PRESENTERS: {
  [S in LinkPreviewSource]: LinkPreviewPresenter<LinkPreviewOf<S>>;
} = {
  linear: linearPresenter,
  github: githubPresenter,
  plain: plainPresenter,
};

/** The presenter for an item's connector. TypeScript can't tie the registry's entry to the item's own type. */
const presenterFor = <P extends LinkPreview>(item: P) =>
  PRESENTERS[item.source] as unknown as LinkPreviewPresenter<P>;

const NOUN: Record<LinkPreviewKind, string> = {
  issue: 'issue',
  'pull-request': 'pull request',
  thread: 'support thread',
};

const OPEN_DELAY_MS = 400;
/** The card waits this long for a quick answer, so a cached issue or an app that isn't connected never flashes "Loading". */
const QUICK_ANSWER_MS = 150;

/**
 * A link to an item in a connected app (a Linear issue, a GitHub issue or pull request) that shows the item's details
 * on hover. The details are only fetched once the card opens. When the host has no way to read the item (the app isn't
 * connected or signed in, and for GitHub no `gh` sign-in either) no card shows, and the link works as any other.
 *
 * `open` always follows Base UI's own choice, so its hover-out and Escape handling stay in charge; the card is held
 * back while the answer loads by hiding it, not by keeping it closed.
 */
export function PreviewLink({
  match,
  href,
  children,
  ...props
}: ComponentProps<'a'> & {
  match: LinkPreviewMatch;
  href: string;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<LinkPreviewResult>();
  // Hidden just after a first opening, so a quick answer shows without a "Loading" flash before it.
  const [held, setHeld] = useState(false);
  const reveal = useRef<ReturnType<typeof setTimeout>>(undefined);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    clearTimeout(reveal.current);
    if (!next) return;

    // An issue shown last time shows at once, and is refreshed when the answer comes; a failure is tried afresh. A link
    // with no card stays without one unless the answer brings one, so signing in to its app later shows its card.
    if (
      result?.state !== 'ok' &&
      result?.state !== 'not-found' &&
      result?.state !== 'unsupported'
    ) {
      setResult(undefined);
      setHeld(true);
      reveal.current = setTimeout(() => setHeld(false), QUICK_ANSWER_MS);
    }

    void host
      .linkPreview(href)
      .catch((err: unknown): LinkPreviewResult => ({
        state: 'error',
        ...match,
        error: err instanceof Error ? err.message : String(err),
      }))
      .then(answer => {
        clearTimeout(reveal.current);
        setResult(answer);
        setHeld(false);
      });
  };

  return (
    <PreviewCard open={open} onOpenChange={onOpenChange}>
      <PreviewCardTrigger {...props} href={href} delay={OPEN_DELAY_MS}>
        {children}
      </PreviewCardTrigger>
      {result?.state !== 'unsupported' && (
        <PreviewCardContent className={cn(held && 'invisible')}>
          <PreviewBody match={match} result={result} />
        </PreviewCardContent>
      )}
    </PreviewCard>
  );
}

function PreviewBody({
  match,
  result,
}: {
  match: LinkPreviewMatch;
  result: LinkPreviewResult | undefined;
}) {
  const app = PRESENTERS[match.source].app;
  const noun = NOUN[match.kind];

  switch (result?.state) {
    case undefined:
      return (
        <Note match={match}>
          <SpinnerIcon size={12} className="text-muted-ink" />
          Loading from {app}…
        </Note>
      );
    case 'ok':
      return <ItemCard item={result.preview} />;
    case 'not-found':
      return (
        <Note match={match}>
          {app} can't find this {noun}. It may be private or deleted.
        </Note>
      );
    default:
      return (
        <Note match={match}>
          Couldn't load this {noun} from {app}.
        </Note>
      );
  }
}

function Heading({
  source,
  label,
  children,
}: {
  source: LinkPreviewSource;
  label: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 type-caption text-muted-ink">
      <SourceIcon source={source} size={13} className="shrink-0" />
      <span className="truncate font-mono">{label}</span>
      {children}
    </div>
  );
}

function Note({
  match,
  children,
}: {
  match: LinkPreviewMatch;
  children: ReactNode;
}) {
  return (
    <>
      <Heading source={match.source} label={match.key} />
      <div className="flex items-center gap-1.5 text-muted-ink">{children}</div>
    </>
  );
}

function ItemCard({item}: {item: LinkPreview}) {
  const presenter = presenterFor(item);
  const status = presenter.status(item);
  const details = presenter.details(item).filter(Boolean);

  return (
    <>
      <Heading source={item.source} label={item.key}>
        {status && (
          <span className="ml-auto flex min-w-0 items-center gap-1 text-body">
            {status.icon}
            <span className="truncate">{status.label}</span>
          </span>
        )}
      </Heading>
      <div className="line-clamp-2 type-body-strong text-ink">{item.title}</div>
      <div className="truncate type-caption text-muted-ink">
        {details.map((detail, i) => (
          <Fragment key={i}>
            {i > 0 && ' · '}
            {detail}
          </Fragment>
        ))}
      </div>
    </>
  );
}
