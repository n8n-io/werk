import type {FusionProgress} from '@n8n-loop/protocol';
import {
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  LayersIcon,
  LoaderCircleIcon,
  MinusIcon,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';

const statusIcons = {
  done: CheckIcon,
  failed: CircleAlertIcon,
  running: LoaderCircleIcon,
  stopped: MinusIcon,
};

export function FusionCard({
  progress,
  mode,
  primary,
}: {
  progress: FusionProgress;
  mode?: string;
  primary?: string;
}): React.ReactElement {
  const {phase, entries, completed, failed, total, inputTokens, outputTokens} =
    progress;
  const stopped = entries?.some(e => e.status === 'stopped');
  const label = stopped
    ? 'Stopped'
    : {
        panel: `Asking models · ${completed}/${total}`,
        analysis: 'Comparing drafts',
        drafts: 'Drafts only · comparison unavailable',
        fallback: 'Using primary alone',
        complete: `${completed - failed} of ${total} drafts ready`,
      }[phase];

  return (
    <section
      aria-label="Fusion panel"
      className="my-2 w-full max-w-[72ch] self-start overflow-hidden rounded-xl border border-hairline bg-surface-card type-caption text-muted-ink"
    >
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
        <LayersIcon size={14} />
        <span className="font-medium text-ink">Fusion</span>
        <span className="capitalize">{mode}</span>
        <span role="status" className="ml-auto">
          {label}
        </span>
      </div>
      {!entries?.length && (
        <p className="border-t border-hairline-soft px-3 py-2">
          Individual responses weren’t saved for this turn.
        </p>
      )}
      {entries?.map(entry => {
        const Icon = statusIcons[entry.status];
        const comparison = entry.role === 'analysis';
        const summary = (
          <>
            <Icon
              size={14}
              className={
                entry.status === 'running'
                  ? 'shrink-0 animate-spin'
                  : 'shrink-0'
              }
            />
            <span
              className="min-w-0 truncate font-medium text-ink"
              title={entry.modelId}
            >
              {entry.name}
              {entry.modelId.startsWith('bifrost/') && (
                <span className="font-normal text-muted-ink">
                  {' · '}
                  {entry.modelId.split('/')[1]}
                </span>
              )}
              {entry.attempt && ` · attempt ${entry.attempt}`}
            </span>
            {comparison && (
              <span className="rounded bg-surface-soft px-1.5 py-0.5">
                Comparison
              </span>
            )}
            <span className="ml-auto shrink-0">
              {entry.reason ??
                {
                  done: comparison ? 'View comparison' : 'View draft',
                  running: 'Working…',
                  failed: 'Unavailable',
                  stopped: 'Stopped',
                }[entry.status]}
            </span>
          </>
        );
        const key = `${entry.role}:${entry.modelId}`;
        if (!entry.text)
          return (
            <div
              key={key}
              className="flex items-center gap-2 border-t border-hairline-soft px-3 py-2"
            >
              {summary}
            </div>
          );

        return (
          <details
            key={key}
            className="group/entry border-t border-hairline-soft"
          >
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 hover:bg-floor-hover [&::-webkit-details-marker]:hidden">
              {summary}
              <ChevronRightIcon
                size={14}
                className="shrink-0 group-open/entry:rotate-90"
              />
            </summary>
            <div className="px-4 pb-3 pl-8">
              <div className="space-y-2 select-text type-small leading-relaxed wrap-anywhere text-prose [&_li]:ml-4 [&_ol]:list-decimal [&_pre]:overflow-x-auto [&_ul]:list-disc">
                {/* Panel drafts cannot load remote content or open links. */}
                <ReactMarkdown
                  skipHtml
                  disallowedElements={['img', 'a']}
                  unwrapDisallowed
                >
                  {entry.text}
                </ReactMarkdown>
              </div>
              <div className="mt-2 text-muted-soft tabular-nums">
                {entry.inputTokens?.toLocaleString()} input ·{' '}
                {entry.outputTokens?.toLocaleString()} output tokens
              </div>
            </div>
          </details>
        );
      })}
      <div className="flex flex-wrap justify-between gap-1 border-t border-hairline-soft bg-surface-soft px-3 py-2">
        <span>Final answer: {primary ?? 'Thread model'}</span>
        <span className="tabular-nums">
          {(inputTokens + outputTokens).toLocaleString()} panel tokens
        </span>
      </div>
    </section>
  );
}
