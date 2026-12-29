import {type BoardStage, stageSummary} from '@n8n-werk/protocol/host-api/board';
import type {Bot} from '@n8n-werk/protocol/host-api/bots';
import type {FlowItemView} from '@n8n-werk/protocol/host-api/flows';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {EyeOffIcon, HandIcon, ListChecksIcon, LockIcon} from 'lucide-react';
import {useEffect, useMemo, useState} from 'react';

import {Button} from '@/components/ui/button';
import {BotFace} from '@/features/bots/bot-face';
import {host} from '@/lib/host';
import {cn} from '@/lib/utils';

import {cardStatus, wantsAttention} from './card-status';
import {
  HEAD_HEIGHT,
  layoutSteps,
  pathOf,
  SHOWN_CARDS,
  sideArc,
  STEP_GAP,
  STEP_WIDTH,
} from './flow-layout';
import {pathText, toolsText} from './flow-text';

export interface FlowStepView {
  stage: BoardStage;
  /** The board no longer has it; a task that started earlier still does. */
  removed?: boolean;
  reviewers: Bot[];
  cards: ThreadSummary[];
}

const TONE = {
  good: ['bg-success-ink', 'text-muted-ink'],
  warn: ['bg-warning-ink', 'text-warning-ink'],
  bad: ['bg-danger', 'text-danger'],
  quiet: ['bg-muted-soft', 'text-muted-ink'],
} as const;

/** The tasks of a step, the ones that wait for someone first: they shouldn't hide behind "Show more". */
const inOrder = (cards: ThreadSummary[]) =>
  cards.toSorted(
    (a, b) => Number(wantsAttention(b)) - Number(wantsAttention(a)),
  );

/** The steps a task goes through, with what the board knows of each. One the board no longer has is only a name. */
const stepsOf = (
  stages: FlowItemView['stages'],
  steps: FlowStepView[],
): FlowStepView[] =>
  stages.map(({id, name}) => {
    const step = steps.find(s => s.stage.id === id);

    return step
      ? {...step, stage: {...step.stage, name}}
      : {
          stage: {id, name, prompt: '', gate: 'auto'},
          removed: true,
          reviewers: [],
          cards: [],
        };
  });

/** A board's steps as a drawing: what happens in each one, who reviews it, where a person decides, and where tasks are. */
export function FlowView({
  steps,
  evaluatorName,
  openStepId,
  onOpenStep,
  onOpenThread,
  onReview,
}: {
  steps: FlowStepView[];
  /** The model that answers each gate too, when one is on. */
  evaluatorName?: string;
  openStepId: string | null;
  onOpenStep: (stageId: string) => void;
  onOpenThread: (threadId: string) => void;
  /** Opens the question a task waits on. */
  onReview: (itemId: string) => void;
}) {
  // The task, not its thread: a thread taken off the board and sent again is another task.
  const [itemId, setItemId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<FlowItemView | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [listed, setListed] = useState<ReadonlySet<string>>(new Set());
  const cards = steps.flatMap(s => s.cards);
  const traced = itemId
    ? cards.find(c => c.board?.flow?.itemId === itemId)
    : undefined;

  const tracedId = traced && itemId;
  const revision = traced?.board?.flow?.revision;

  useEffect(() => {
    if (!tracedId) return;
    let stale = false;

    host
      .getFlowItem(tracedId)
      .then(v => {
        if (stale) return;
        setLoaded(v);
        setFailed(false);
      })
      .catch(() => {
        if (!stale) setFailed(true);
      });

    return () => {
      stale = true;
    };
  }, [tracedId, revision, tries]);

  const view = tracedId && loaded?.item.id === tracedId ? loaded : null;
  // A task keeps the steps it started with, whatever the board looks like now.
  const shown = useMemo(
    () => (view ? stepsOf(view.stages, steps) : steps),
    [view, steps],
  );

  const ids = useMemo(() => shown.map(s => s.stage.id), [shown]);
  const {boxes, height} = useMemo(
    () =>
      layoutSteps(
        shown.map(s => ({
          cards: s.cards.length,
          all: listed.has(s.stage.id),
        })),
      ),
    [shown, listed],
  );

  const path = useMemo(
    () => (view ? pathOf(view.decisions, ids) : null),
    [view, ids],
  );

  const moveOf = (from: string, to: string) =>
    path?.find(m => m.from === from && m.to === to);

  // Every move but the one to the next step goes around the side.
  const around = (path ?? []).filter(
    m => ids.indexOf(m.to) !== ids.indexOf(m.from) + 1,
  );

  const tracked = cards.some(c => c.board?.flow);

  const toggleListed = (stageId: string) =>
    setListed(now => {
      const next = new Set(now);
      if (!next.delete(stageId)) next.add(stageId);

      return next;
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto px-6 pt-3 pb-8">
      <div className="mb-4 flex min-h-8 items-center gap-2 type-small text-muted-ink">
        {traced ? (
          <>
            <span className="min-w-0 truncate">
              {failed && !view
                ? 'The whole flow, not the path of'
                : 'The path of'}{' '}
              <span className="text-ink">{traced.title}</span>
            </span>
            {traced.board?.status === 'waiting' && itemId && (
              <Button type="button" size="sm" onClick={() => onReview(itemId)}>
                Review
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onOpenThread(traced.id)}
            >
              Open thread
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setItemId(null)}
            >
              Show the whole flow
            </Button>
            {failed && (
              <span
                role="alert"
                className="flex items-center gap-1 text-danger"
              >
                Couldn’t load its path.
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setFailed(false);
                    setTries(n => n + 1);
                  }}
                >
                  Retry
                </Button>
              </span>
            )}
            {view && (
              <ol
                className="sr-only"
                aria-label={`The path of ${traced.title}`}
              >
                {pathText(view).map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ol>
            )}
          </>
        ) : (
          <span>
            Each task has one agent, which takes it through every step in the
            task’s own thread.
            {tracked && ' Pick a task to see its path.'}
          </span>
        )}
      </div>

      <div
        className="relative shrink-0"
        style={{height, marginLeft: 18 + 16 * ids.length, width: STEP_WIDTH}}
      >
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full overflow-visible"
        >
          <defs>
            <marker
              id="flow-back"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerUnits="userSpaceOnUse"
              markerWidth="8"
              markerHeight="8"
              orient="auto"
            >
              <path d="M0 0L8 4L0 8z" className="fill-danger" />
            </marker>
            <marker
              id="flow-on"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerUnits="userSpaceOnUse"
              markerWidth="8"
              markerHeight="8"
              orient="auto"
            >
              <path d="M0 0L8 4L0 8z" className="fill-muted-soft" />
            </marker>
          </defs>
          {boxes.slice(0, -1).map((box, i) => {
            const taken = moveOf(ids[i]!, ids[i + 1]!);

            return (
              <line
                key={ids[i]}
                x1={STEP_WIDTH / 2}
                x2={STEP_WIDTH / 2}
                y1={box.top + box.height}
                y2={boxes[i + 1]!.top - 2}
                markerEnd="url(#flow-on)"
                className={cn(
                  'stroke-muted-soft',
                  taken ? 'stroke-2' : path && 'opacity-35',
                )}
              />
            );
          })}
          {around.map((m, lane) => (
            <path
              key={`${m.from}>${m.to}`}
              d={sideArc(
                boxes[ids.indexOf(m.from)]!,
                boxes[ids.indexOf(m.to)]!,
                lane,
              )}
              fill="none"
              markerEnd={m.back ? 'url(#flow-back)' : 'url(#flow-on)'}
              className={cn(
                'stroke-2',
                m.back ? 'stroke-danger' : 'stroke-muted-soft',
              )}
            />
          ))}
        </svg>

        {shown.map((step, i) => {
          const box = boxes[i]!;
          const {stage, removed, reviewers} = step;
          const cards = inOrder(step.cards);
          const all = listed.has(stage.id);
          const next = boxes[i + 1];
          const visited =
            !path ||
            stage.id === view?.item.stageId ||
            path.some(m => m.from === stage.id || m.to === stage.id);

          return (
            <div key={stage.id}>
              <div
                className={cn(
                  'absolute left-0 flex w-full flex-col rounded-(--radius-card) border bg-surface-card transition-colors',
                  openStepId === stage.id
                    ? 'border-ink'
                    : 'border-hairline hover:border-muted-soft',
                  !visited && 'opacity-70',
                )}
                style={{top: box.top, height: box.height}}
              >
                <button
                  type="button"
                  disabled={removed}
                  onClick={() => onOpenStep(stage.id)}
                  className="flex w-full shrink-0 flex-col justify-center gap-0.5 px-3.5 text-left"
                  style={{height: HEAD_HEIGHT}}
                >
                  <span className="flex w-full items-center gap-1.5 type-small font-medium text-ink">
                    <span className="truncate">{stage.name}</span>
                    {stage.tools && (
                      <span
                        title={toolsText(stage.tools)}
                        className="flex shrink-0 items-center gap-1 type-caption font-normal text-muted-ink"
                      >
                        <LockIcon size={11} />
                        Limited tools
                      </span>
                    )}
                    {stage.checks && (
                      <span
                        title={`Has to pass first: ${stage.checks.join(', ')}`}
                        className="flex shrink-0 items-center gap-1 type-caption font-normal text-muted-ink"
                      >
                        <ListChecksIcon size={11} />
                        {stage.checks.length === 1
                          ? '1 check'
                          : `${stage.checks.length} checks`}
                      </span>
                    )}
                  </span>
                  <span className="line-clamp-2 type-caption text-muted-ink">
                    {removed ? 'No longer on the board.' : stageSummary(stage)}
                  </span>
                </button>
                {(all ? cards : cards.slice(0, SHOWN_CARDS)).map(card => {
                  const status = cardStatus(card);
                  const [dot, ink] = TONE[status.tone];

                  return (
                    <button
                      key={card.id}
                      type="button"
                      aria-pressed={traced?.id === card.id}
                      title={card.board?.flow?.now?.text}
                      onClick={() => {
                        // Only a tracked task has a path to show.
                        const id = card.board?.flow?.itemId;
                        if (!id) return onOpenThread(card.id);
                        setFailed(false);
                        setItemId(id === itemId ? null : id);
                      }}
                      className={cn(
                        'mx-2 mb-1 flex h-[30px] shrink-0 items-center gap-2 rounded-(--radius-xs) px-2 text-left type-caption text-ink hover:bg-floor-hover',
                        traced?.id === card.id && 'bg-surface',
                      )}
                    >
                      <span
                        className={cn(
                          'size-1.5 shrink-0 rounded-full',
                          dot,
                          status.live && 'animate-pulse',
                        )}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {card.title}
                      </span>
                      <span className={cn('shrink-0', ink)}>
                        {status.label}
                      </span>
                      {(card.board!.flow?.attempt ?? 1) > 1 && (
                        <span className="shrink-0 text-muted-ink">
                          attempt {card.board!.flow!.attempt}
                        </span>
                      )}
                    </button>
                  );
                })}
                {cards.length > SHOWN_CARDS && (
                  <button
                    type="button"
                    aria-expanded={all}
                    onClick={() => toggleListed(stage.id)}
                    className="mx-2 h-[30px] shrink-0 rounded-(--radius-xs) px-2 text-left type-caption text-muted-ink hover:bg-floor-hover hover:text-ink"
                  >
                    {all
                      ? 'Show fewer'
                      : `Show ${cards.length - SHOWN_CARDS} more`}
                  </button>
                )}
              </div>

              {stage.gate === 'you' && next && (
                <span
                  className="absolute left-1/2 flex -translate-1/2 items-center gap-1.5 rounded-full border border-warning-ink/40 bg-surface px-2.5 py-1 type-caption whitespace-nowrap text-warning-ink"
                  style={{top: box.top + box.height + STEP_GAP / 2 - 3}}
                >
                  <HandIcon size={12} />
                  You decide
                  {evaluatorName && (
                    <span
                      title="You see its answer after yours."
                      className="flex items-center gap-1 text-muted-ink"
                    >
                      <EyeOffIcon size={12} />
                      {evaluatorName} answers too
                    </span>
                  )}
                </span>
              )}

              <div
                className={cn(
                  'absolute flex items-center',
                  !visited && 'opacity-70',
                )}
                style={{top: box.top, left: STEP_WIDTH, height: HEAD_HEIGHT}}
              >
                {reviewers.length > 0 && (
                  <>
                    <span className="w-9 border-t border-dashed border-muted-soft" />
                    <span className="flex flex-col gap-1">
                      {reviewers.slice(0, 2).map(bot => (
                        <button
                          key={bot.id}
                          type="button"
                          onClick={() => onOpenThread(bot.threadId)}
                          className="flex items-center gap-2 rounded-full border border-hairline bg-surface-card py-1 pr-3 pl-1.5 type-caption whitespace-nowrap text-ink hover:border-muted-soft"
                        >
                          <BotFace
                            face={bot.face}
                            shape={bot.shape}
                            size={18}
                            seed={bot.name}
                          />
                          {bot.name}
                          <span className="text-muted-ink">reviews</span>
                        </button>
                      ))}
                      {reviewers.length > 2 && (
                        <span className="pl-2 type-caption text-muted-ink">
                          and {reviewers.length - 2} more
                        </span>
                      )}
                    </span>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
