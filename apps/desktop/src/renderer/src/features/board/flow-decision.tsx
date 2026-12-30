import type {
  FlowChoice,
  FlowComparison,
  FlowItemView,
} from '@n8n-werk/protocol/host-api/flows';
import {CheckIcon, CircleAlertIcon, EyeOffIcon} from 'lucide-react';
import {type ReactNode, useEffect, useRef, useState} from 'react';

import {Markdown} from '@/components/markdown';
import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Textarea} from '@/components/ui/textarea';
import {host} from '@/lib/host';
import {relativeTime} from '@/lib/relative-time';

import {
  initialFlowDecisionState,
  receiveFlowView,
  reloadFlowEvidence,
} from './flow-decision-state';
import {answerLabel, choiceLabel, questionOf, timelineOf} from './flow-text';

const SHOWN_FILES = 8;

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/**
 * A tracked card's question with what there is to decide it on, and its history. With no question open it's the history
 * alone. Once the person has answered, it shows what the evaluator said about the same evidence, if it was asked.
 */
export function FlowDecision({
  itemId,
  revision,
  onClose,
  onOpenThread,
}: {
  itemId: string;
  /** The card's revision: a new one means there's something else to see. */
  revision: number;
  onClose: () => void;
  onOpenThread: (threadId: string) => void;
}) {
  const [state, setState] = useState(initialFlowDecisionState);
  const [busy, setBusy] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  const {view, error, reason, pendingView, decided} = state;

  useEffect(() => {
    let live = true;

    const load = () =>
      void host.getFlowItem(itemId).then(
        next => {
          if (!live) return;
          setState(was => receiveFlowView(was, next));
        },
        err =>
          live &&
          setState(was => ({
            ...was,
            error: messageOf(err),
          })),
      );

    load();
    const off = host.onFlowChanged(e => {
      if (e.itemId === itemId) load();
    });

    return () => {
      live = false;
      off();
    };
  }, [itemId, revision]);

  function reloadEvidence() {
    setState(reloadFlowEvidence);
    contentRef.current?.scrollTo({top: 0});
  }

  async function decide(choice: FlowChoice) {
    const request = view?.item.request;
    if (!view || !request || busy || pendingView) return;
    setBusy(true);
    setState(was => ({...was, error: null}));
    // Named after what they saw and chose, so trying again after a lost answer gets that answer.
    const commandId = `${itemId}:${view.item.revision}:${choice.id}`;

    try {
      await host.decideFlow({
        itemId,
        requestId: request.id,
        expectedRevision: view.item.revision,
        choiceId: choice.id,
        ...(reason.trim() && {reason: reason.trim()}),
        commandId,
      });

      if (!view.evaluated) return onClose();
      const next = await host.getFlowItem(itemId);
      setState(was => receiveFlowView({...was, decided: commandId}, next));
    } catch (err) {
      setState(was => ({...was, error: messageOf(err)}));
    } finally {
      setBusy(false);
    }
  }

  async function takeOver() {
    if (!view || busy) return;
    setBusy(true);
    setState(was => ({...was, error: null}));

    try {
      await host.takeOverFlowItem({itemId});
      onClose();
      onOpenThread(view.item.threadId);
    } catch (err) {
      setState(was => ({...was, error: messageOf(err)}));
      setBusy(false);
    }
  }

  const comparison = view?.comparisons.find(
    c => c.decision.commandId === decided,
  );

  const request = decided ? undefined : view?.item.request;
  /** Saying yes ends the task, so nobody is left to read a note with it. */
  const last = request?.choices.some(
    c => c.outcome === 'continue' && c.to === null,
  );

  const stale = Boolean(request && pendingView);
  const stage = view?.stages.find(s => s.id === view.item.stageId)?.name;

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent ref={contentRef} className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {comparison
              ? 'You decided. Here is what the evaluator said'
              : view
                ? questionOf(view)
                : 'Loading…'}
          </DialogTitle>
          {view && (
            <DialogDescription>
              {request ? `${view.item.title} · ` : ''}
              {stage}
              {view.item.attempt.number > 1 &&
                `, attempt ${view.item.attempt.number}`}
              {' · '}
              <button
                type="button"
                className="underline underline-offset-3 hover:text-ink"
                onClick={() => {
                  onClose();
                  onOpenThread(view.item.threadId);
                }}
              >
                Open thread
              </button>
            </DialogDescription>
          )}
        </DialogHeader>

        {stale && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-[8px] bg-warning-ink/10 px-2.5 py-2 text-[12px] leading-snug text-warning-ink"
          >
            <span>
              New evidence arrived while you had this open. Reload to review it
              from the top before continuing.
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={reloadEvidence}
            >
              Reload evidence
            </Button>
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="flex items-start gap-1.5 rounded-[8px] bg-danger/8 px-2.5 py-2 text-[12px] leading-snug text-danger"
          >
            <CircleAlertIcon size={13} className="mt-px shrink-0" />
            {error}
          </p>
        )}

        {comparison ? (
          <Reveal comparison={comparison} />
        ) : (
          view && (
            <>
              {request?.kind === 'gate' && <Evidence view={view} />}
              {request?.kind === 'limit' && (
                <p className="text-[12.5px] text-muted-ink">
                  The agents sent this back and forth {view.item.attempt.number}{' '}
                  times and stopped to ask.
                  {request.reason && ` The last reason: ${request.reason}`}
                </p>
              )}
              <Timeline view={view} open={!request} />
              {!request &&
                view.comparisons
                  .filter(c => c.evaluation)
                  .map(c => (
                    <Section
                      key={c.decision.id}
                      title={`Compared with the evaluator, ${relativeTime(c.decision.at)}`}
                    >
                      <Reveal comparison={c} />
                    </Section>
                  ))}
            </>
          )
        )}

        {view && request && (
          <>
            <Textarea
              aria-label="Reason"
              value={reason}
              disabled={stale}
              onChange={e =>
                setState(was => ({...was, reason: e.target.value}))
              }
              rows={2}
              placeholder={
                last
                  ? "What's missing, if you send it back (optional)."
                  : 'Anything the agent should do differently, or what is missing (optional). It gets this whatever you choose.'
              }
              className="text-[12.5px]"
            />
            {view.evaluated && (
              <p className="flex items-center gap-1.5 text-[11.5px] text-muted-soft">
                <EyeOffIcon size={12} className="shrink-0" />
                An evaluator answers this too. You see its answer after yours.
              </p>
            )}
            {stale && (
              <p
                role="alert"
                className="rounded-[8px] bg-warning-ink/10 px-2.5 py-2 text-[12px] leading-snug text-warning-ink"
              >
                New evidence arrived while you had this open. Reload to review
                it from the top before continuing.
              </p>
            )}
            <DialogFooter className="sm:flex-wrap">
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                className="sm:mr-auto"
                onClick={() => void takeOver()}
              >
                Work on it myself
              </Button>
              {stale && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={reloadEvidence}
                >
                  Reload evidence
                </Button>
              )}
              <Choices
                view={view}
                choices={request.choices}
                busy={busy || stale}
                ready={
                  (request.kind !== 'gate' || Boolean(view.evidence)) && !stale
                }
                onDecide={c => void decide(c)}
              />
            </DialogFooter>
          </>
        )}

        {view && !request && (
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Close
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Choices({
  view,
  choices,
  busy,
  ready,
  onDecide,
}: {
  view: FlowItemView;
  choices: FlowChoice[];
  busy: boolean;
  /** There's evidence to move on with. Sending work back never waits for it. */
  ready: boolean;
  onDecide: (choice: FlowChoice) => void;
}) {
  const back = choices.filter(c => c.outcome === 'send-back');
  const more = choices.find(c => c.outcome === 'more-evidence');
  const next = choices.find(c => c.outcome === 'continue');
  const label = (c: FlowChoice) => choiceLabel(c, view.stages);

  return (
    <>
      {more && (
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => onDecide(more)}
        >
          {label(more)}
        </Button>
      )}
      {back.length === 1 && (
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => onDecide(back[0]!)}
        >
          {label(back[0]!)}
        </Button>
      )}
      {back.length > 1 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button type="button" variant="outline" disabled={busy} />}
          >
            Send back…
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {back.map(c => (
              <DropdownMenuItem key={c.id} onClick={() => onDecide(c)}>
                {label(c)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {next && (
        <Button
          type="button"
          disabled={busy || !ready}
          onClick={() => onDecide(next)}
        >
          {label(next)}
        </Button>
      )}
    </>
  );
}

function Section({title, children}: {title: string; children: ReactNode}) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-[11.5px] font-medium text-muted-ink">{title}</h3>
      {children}
    </section>
  );
}

function Evidence({view}: {view: FlowItemView}) {
  const {evidence, item} = view;
  const [all, setAll] = useState(false);

  if (!evidence)
    return (
      <p className="text-[12.5px] text-muted-ink">
        Collecting the evidence. This takes a moment once the agent is done.
      </p>
    );

  const files = all ? evidence.files : evidence.files.slice(0, SHOWN_FILES);
  const hidden = evidence.fileCount - files.length;

  const {handIn} = item.attempt;

  return (
    <div className="flex flex-col gap-3.5">
      {handIn && (
        <Section title="What you approve">
          <div className="max-h-[45vh] overflow-y-auto rounded-[8px] border border-hairline bg-surface-card px-3 py-2.5 text-[13px]">
            <Markdown text={handIn} />
          </div>
        </Section>
      )}

      {evidence.missing.length > 0 && (
        <Section title="Missing">
          <ul className="flex flex-col gap-0.5 rounded-[8px] bg-warning-ink/10 px-2.5 py-2 text-[12px] leading-snug text-warning-ink">
            {evidence.missing.map(m => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </Section>
      )}

      {item.objective && (
        <Section
          title={
            item.origin
              ? `Asked for by the mod ${item.origin.name}`
              : 'Asked for'
          }
        >
          <p className="max-h-32 overflow-y-auto text-[12.5px] break-words whitespace-pre-line text-ink">
            {item.objective}
          </p>
        </Section>
      )}

      {evidence.said && (
        <Section title="What the agent says">
          <div className="max-h-44 overflow-y-auto rounded-[8px] border border-hairline-soft px-2.5 py-2 text-[12.5px]">
            <Markdown text={evidence.said} />
          </div>
        </Section>
      )}

      {evidence.checks && (
        <Section title="Checks n8n Werk ran, all passed">
          <ul className="flex flex-col gap-0.5 text-[12px] text-ink">
            {evidence.checks.map(c => (
              <li key={c} className="flex items-baseline gap-1.5">
                <CheckIcon
                  size={12}
                  aria-hidden
                  className="shrink-0 translate-y-px text-success-ink"
                />
                <span className="min-w-0 font-mono text-[11.5px] break-words">
                  {c}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {evidence.changed && (
        <Section title="Changed since you last looked">
          <p className="text-[12px] break-words text-ink">
            {evidence.changed.length === 0
              ? 'Nothing. The files are the same.'
              : evidence.changed.slice(0, 12).join(', ') +
                (evidence.changed.length > 12
                  ? ` and ${evidence.changed.length - 12} more`
                  : '')}
          </p>
        </Section>
      )}

      {evidence.fileCount > 0 && (
        <Section title={`Changed files (${evidence.fileCount})`}>
          <ul className="flex flex-col text-[12px]">
            {files.map(f => (
              <li key={f.path} className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink">
                  {f.path}
                </span>
                <span className="shrink-0 text-[11px] text-muted-soft tabular-nums">
                  {f.added === null
                    ? 'binary'
                    : `+${f.added} −${f.removed ?? 0}`}
                </span>
              </li>
            ))}
          </ul>
          {hidden > 0 && (
            <button
              type="button"
              disabled={all}
              onClick={() => setAll(true)}
              className="self-start text-[11.5px] text-muted-ink enabled:hover:text-ink"
            >
              {hidden} more
            </button>
          )}
        </Section>
      )}

      {evidence.proof.length > 0 && (
        <Section title="Proof the agent saved">
          <p className="font-mono text-[11.5px] break-words text-ink">
            {evidence.proof.map(p => p.path).join(', ')}
          </p>
        </Section>
      )}
    </div>
  );
}

function Timeline({view, open}: {view: FlowItemView; open: boolean}) {
  return (
    <details open={open} className="text-[12px]">
      <summary className="cursor-pointer text-[11.5px] font-medium text-muted-ink hover:text-ink">
        History
      </summary>
      <ol className="mt-1.5 flex flex-col gap-1.5 border-l border-hairline-soft pl-3">
        {timelineOf(view).map(e => (
          <li key={e.key} className="flex flex-col">
            <span className="flex items-baseline gap-2">
              <span
                className={
                  e.problem
                    ? 'min-w-0 flex-1 text-warning-ink'
                    : 'min-w-0 flex-1 text-ink'
                }
              >
                {e.text}
              </span>
              <span className="shrink-0 text-[10.5px] text-muted-soft">
                {relativeTime(e.at)}
              </span>
            </span>
            {e.detail && (
              <span className="line-clamp-3 text-muted-ink">{e.detail}</span>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

const NO_ANSWER = {
  skipped: "It wasn't asked: the day's limit was reached.",
  stopped: 'It was stopped before it answered.',
  failed: "It couldn't answer.",
};

/** The person's answer and the evaluator's, side by side. */
function Reveal({comparison}: {comparison: FlowComparison}) {
  const {decision, evaluation, result, stages} = comparison;

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="rounded-[10px] border border-hairline-soft p-3">
          <p className="text-[11.5px] text-muted-ink">You</p>
          <p className="text-[13px] font-medium text-ink">
            {choiceLabel(decision, stages)}
          </p>
          {decision.reason && (
            <p className="mt-1 text-[12px] text-muted-ink">{decision.reason}</p>
          )}
        </div>
        <div className="rounded-[10px] border border-hairline-soft p-3">
          <p className="text-[11.5px] text-muted-ink">
            {evaluation?.modelName ?? 'Evaluator'}
          </p>
          {evaluation?.status === 'done' ? (
            <>
              <p className="text-[13px] font-medium text-ink">
                {answerLabel(evaluation.choiceId, stages)}
              </p>
              <p className="mt-1 text-[12px] text-muted-ink">
                {evaluation.rationale}
              </p>
            </>
          ) : (
            <p className="text-[12.5px] text-ink">
              {evaluation && evaluation.status !== 'running'
                ? `${NO_ANSWER[evaluation.status]} ${evaluation.error ?? ''}`
                : 'Still looking. Its answer shows here, and in the comparisons, when it is done.'}
            </p>
          )}
        </div>
      </div>

      {evaluation?.gaps && evaluation.gaps.length > 0 && (
        <Section title="What it found missing">
          <ul className="list-disc pl-4 text-[12px] text-ink">
            {evaluation.gaps.map(g => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </Section>
      )}

      <p className="text-[11.5px] text-muted-soft">
        {result === 'pending' || result === 'none'
          ? 'Your decision stands and the work goes on.'
          : 'Your decision stands. This is only kept to compare.'}
      </p>
    </div>
  );
}
