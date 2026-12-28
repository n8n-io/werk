import type {BoardStage} from '@n8n-werk/protocol/host-api/board';
import type {Bot} from '@n8n-werk/protocol/host-api/bots';
import type {FlowItemView} from '@n8n-werk/protocol/host-api/flows';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {BotIcon, EyeOffIcon, HandIcon} from 'lucide-react';
import {useEffect, useMemo, useState} from 'react';

import {Button} from '@/components/ui/button';
import {BotFace} from '@/features/bots/bot-face';
import {host} from '@/lib/host';
import {cn} from '@/lib/utils';

import {
  backArc,
  layoutSteps,
  type PathMove,
  pathOf,
  SHOWN_CARDS,
  STEP_GAP,
  STEP_WIDTH,
} from './flow-layout';
import type {StepWorker} from './step-worker';

export interface FlowStepView {
  stage: BoardStage;
  worker: StepWorker;
  reviewers: Bot[];
  cards: ThreadSummary[];
}

const CARD_TONE = {
  working: 'bg-success-ink',
  waiting: 'bg-warning-ink',
  'sent-back': 'bg-danger',
  done: 'bg-muted-soft',
} as const;

/** A project's steps as a drawing: who does each one, who reviews it, where a person decides, and how work goes back. */
export function FlowView({
  steps,
  evaluatorName,
  runningThreadIds,
  openStepId,
  onOpenStep,
  onOpenThread,
}: {
  steps: FlowStepView[];
  /** The model that answers each gate too, when one is on. */
  evaluatorName?: string;
  runningThreadIds?: ReadonlySet<string>;
  openStepId: string | null;
  onOpenStep: (stageId: string) => void;
  onOpenThread: (threadId: string) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [traced, setTraced] = useState<ThreadSummary | null>(null);
  const [view, setView] = useState<FlowItemView | null>(null);
  const itemId = traced?.board?.flow?.itemId;
  const revision = steps.flatMap(s => s.cards).find(c => c.id === traced?.id)
    ?.board?.flow?.revision;

  useEffect(() => {
    if (!itemId) return;
    let stale = false;

    host
      .getFlowItem(itemId)
      .then(v => {
        if (!stale) setView(v);
      })
      .catch(() => {
        if (!stale) setView(null);
      });

    return () => {
      stale = true;
    };
  }, [itemId, revision]);

  const ids = useMemo(() => steps.map(s => s.stage.id), [steps]);
  const {boxes, height} = useMemo(
    () => layoutSteps(steps.map(s => s.cards.length)),
    [steps],
  );

  const path = useMemo(
    () =>
      traced && view?.item.id === itemId ? pathOf(view!.decisions, ids) : null,
    [traced, view, itemId, ids],
  );

  const moveOf = (from: string, to: string) =>
    path?.find(m => m.from === from && m.to === to);

  const focus = hovered ?? (traced ? null : openStepId);
  const focusIndex = focus ? ids.indexOf(focus) : -1;
  // Work may go back from a step to any earlier one: drawn for the step in focus, or for the moves a task made.
  const arcs: (PathMove & {lane: number; made: boolean})[] =
    focusIndex > 0
      ? ids
          .slice(0, focusIndex)
          .reverse()
          .map((to, lane) => ({
            from: ids[focusIndex]!,
            to,
            back: true,
            times: 0,
            lane,
            made: false,
          }))
      : (path ?? [])
          .filter(m => m.back)
          .map((m, lane) => ({...m, lane, made: true}));

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto px-6 pt-3 pb-8">
      <div className="mb-4 flex min-h-8 items-center gap-2 type-small text-muted-ink">
        {traced ? (
          <>
            <span className="min-w-0 truncate">
              The path of <span className="text-ink">{traced.title}</span>
            </span>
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
              onClick={() => setTraced(null)}
            >
              Show the whole flow
            </Button>
          </>
        ) : (
          <span>
            Work can go back to any earlier step. Point at a step to see where,
            or pick a task to see its path.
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
          {arcs.map(a => (
            <path
              key={`${a.from}>${a.to}`}
              d={backArc(
                boxes[ids.indexOf(a.from)]!,
                boxes[ids.indexOf(a.to)]!,
                a.lane,
              )}
              fill="none"
              strokeDasharray={a.made ? undefined : '4 4'}
              markerEnd="url(#flow-back)"
              className={cn('stroke-danger', a.made && 'stroke-2')}
            />
          ))}
        </svg>

        {steps.map((step, i) => {
          const box = boxes[i]!;
          const {stage, worker, reviewers, cards} = step;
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
                  !visited && 'opacity-45',
                )}
                style={{top: box.top, height: box.height}}
                onMouseEnter={() => setHovered(stage.id)}
                onMouseLeave={() => setHovered(null)}
              >
                <button
                  type="button"
                  onClick={() => onOpenStep(stage.id)}
                  onFocus={() => setHovered(stage.id)}
                  onBlur={() => setHovered(null)}
                  aria-label={`${stage.name} settings`}
                  className="flex h-16 w-full shrink-0 items-center gap-3 px-3.5 text-left"
                >
                  {worker.face ? (
                    <BotFace
                      face={worker.face}
                      shape={worker.shape}
                      size={28}
                      seed={worker.name}
                    />
                  ) : (
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface text-muted-ink">
                      <BotIcon size={15} />
                    </span>
                  )}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate type-small font-medium text-ink">
                      {stage.name}
                    </span>
                    <span className="truncate type-caption text-muted-ink">
                      {[worker.name, worker.detail].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  {worker.tools.length > 0 && (
                    <span
                      title={worker.tools.join(', ')}
                      className="shrink-0 rounded-full bg-surface px-2 py-0.5 type-caption text-muted-ink"
                    >
                      {worker.tools.length === 1
                        ? worker.tools[0]
                        : `${worker.tools[0]} +${worker.tools.length - 1}`}
                    </span>
                  )}
                </button>
                {cards.slice(0, SHOWN_CARDS).map(card => (
                  <button
                    key={card.id}
                    type="button"
                    aria-pressed={traced?.id === card.id}
                    onClick={() =>
                      setTraced(traced?.id === card.id ? null : card)
                    }
                    className={cn(
                      'mx-2 mb-1 flex h-[30px] shrink-0 items-center gap-2 rounded-(--radius-xs) px-2 text-left type-caption text-ink hover:bg-floor-hover',
                      traced?.id === card.id && 'bg-surface',
                    )}
                  >
                    <span
                      className={cn(
                        'size-1.5 shrink-0 rounded-full',
                        CARD_TONE[card.board!.status],
                        runningThreadIds?.has(card.id) && 'animate-pulse',
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {card.title}
                    </span>
                    {(card.board!.flow?.attempt ?? 1) > 1 && (
                      <span className="shrink-0 text-muted-ink">
                        attempt {card.board!.flow!.attempt}
                      </span>
                    )}
                  </button>
                ))}
                {cards.length > SHOWN_CARDS && (
                  <span className="px-4 type-caption text-muted-ink">
                    and {cards.length - SHOWN_CARDS} more
                  </span>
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
                  'absolute flex h-16 items-center',
                  !visited && 'opacity-45',
                )}
                style={{top: box.top, left: STEP_WIDTH}}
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
