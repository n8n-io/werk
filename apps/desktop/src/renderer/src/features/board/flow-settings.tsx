import type {
  FlowComparison,
  FlowComparisons,
  FlowEvaluatorSettings,
} from '@n8n-werk/protocol/host-api/flows';
import type {Workspace} from '@n8n-werk/protocol/host-api/types';
import {useEffect, useId, useRef, useState} from 'react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {Switch} from '@/components/ui/switch';
import {useSettings} from '@/features/settings/use-settings';
import {host} from '@/lib/host';
import {relativeTime} from '@/lib/relative-time';

import {answerLabel, choiceLabel} from './flow-text';

const OWN = 'own';
const DEFAULTS: FlowEvaluatorSettings = {enabled: false, dailyLimit: 20};
/** Fewer than this and the counts are only anecdotes. */
const ENOUGH = 10;

/** Turns a project's evaluator on, and shows how its answers compare with the decisions people made. */
export function FlowSettings({
  project,
  onClose,
  onOpenItem,
}: {
  project: Workspace;
  onClose: () => void;
  onOpenItem: (itemId: string) => void;
}) {
  const id = useId();
  const settings = useSettings();
  const [evaluator, setEvaluator] = useState(
    project.board?.flow?.evaluator ?? DEFAULTS,
  );

  /** The settings with every edit so far, and the save under way: leaving a field and clicking a switch come together. */
  const edits = useRef({latest: evaluator, saving: Promise.resolve()});
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<FlowComparisons | null>(null);
  const [limit, setLimit] = useState(String(evaluator.dailyLimit));

  useEffect(() => {
    let live = true;
    const load = () =>
      void host.getFlowComparisons(project.id).then(
        next => live && setData(next),
        err => live && setError(String((err as Error).message ?? err)),
      );

    load();
    const off = host.onFlowChanged(load);

    return () => {
      live = false;
      off();
    };
  }, [project.id]);

  function save(change: Partial<FlowEvaluatorSettings>) {
    const next = {...edits.current.latest, ...change};
    edits.current.latest = next;
    setEvaluator(next);
    setError(null);

    edits.current.saving = edits.current.saving
      .then(() =>
        host.configureFlow({workspaceId: project.id, evaluator: next}),
      )
      .catch(err => setError(err instanceof Error ? err.message : String(err)));
  }

  const models = (settings?.models ?? []).map(m => ({
    value: m.id,
    label: m.name,
  }));

  const items = [{value: OWN, label: "The card's own model"}, ...models];

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Evaluator</DialogTitle>
          <DialogDescription>
            A model answers each gate&apos;s question on the same evidence you
            get. You see its answer only after yours, and it never moves a card.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <p role="alert" className="text-[12px] text-danger">
            {error}
          </p>
        )}

        <div className="flex flex-col gap-3 text-[12.5px]">
          <label
            htmlFor={`${id}-on`}
            className="flex items-center justify-between gap-3 text-ink"
          >
            Ask it at every gate
            <Switch
              id={`${id}-on`}
              checked={evaluator.enabled}
              onCheckedChange={enabled => save({enabled})}
            />
          </label>

          {evaluator.enabled && (
            <>
              <div className="flex items-center justify-between gap-3">
                <label htmlFor={`${id}-model`} className="text-ink">
                  Model
                </label>
                <Select
                  value={evaluator.modelId ?? OWN}
                  items={items}
                  onValueChange={v =>
                    save({modelId: !v || v === OWN ? undefined : v})
                  }
                >
                  <SelectTrigger id={`${id}-model`} className="w-60">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {items.map(m => (
                      <SelectItem key={m.value} value={m.value}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center justify-between gap-3">
                <label htmlFor={`${id}-limit`} className="text-ink">
                  At most this many a day
                </label>
                <Input
                  id={`${id}-limit`}
                  type="number"
                  min={1}
                  max={500}
                  value={limit}
                  onChange={e => setLimit(e.target.value)}
                  onBlur={() => {
                    const n = Math.min(
                      500,
                      Math.max(1, Math.round(+limit || 1)),
                    );

                    setLimit(String(n));
                    if (n !== evaluator.dailyLimit) save({dailyLimit: n});
                  }}
                  className="w-20"
                />
              </div>
            </>
          )}
        </div>

        {data && data.decided > 0 && (
          <Comparisons data={data} onOpenItem={onOpenItem} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Comparisons({
  data,
  onOpenItem,
}: {
  data: FlowComparisons;
  onOpenItem: (itemId: string) => void;
}) {
  const compared = data.cohorts.reduce((n, c) => n + c.compared, 0);

  return (
    <div className="flex flex-col gap-2.5 border-t border-hairline-soft pt-3">
      <p className="text-[12.5px] text-ink">
        {data.decided} {data.decided === 1 ? 'decision' : 'decisions'} at gates,{' '}
        {compared} compared.
        {data.without > 0 && ` ${data.without} had no answer to compare.`}
        {compared > 0 &&
          compared < ENOUGH &&
          ' Too few to conclude anything yet.'}
      </p>

      {data.cohorts.map(c => (
        <div
          key={`${c.modelName}|${c.promptVersion}|${c.flowVersion}`}
          className="rounded-[10px] border border-hairline-soft px-3 py-2 text-[12px]"
        >
          <p className="text-muted-ink">
            {c.modelName} · flow v{c.flowVersion}
          </p>
          <p className="text-ink">
            Agreed with you on {c.agreed} of {c.compared}.
            {c.wouldHaveMovedOn > 0 && (
              <span className="text-warning-ink">
                {' '}
                Would have moved on {c.wouldHaveMovedOn} you held back.
              </span>
            )}
            {c.wouldHaveHeld > 0 &&
              ` Would have held ${c.wouldHaveHeld} you moved on.`}
          </p>
        </div>
      ))}

      <ul className="flex max-h-64 flex-col overflow-y-auto">
        {data.rows.slice(0, 50).map(row => (
          <li key={row.decision.id}>
            <button
              type="button"
              onClick={() => onOpenItem(row.itemId)}
              className="flex w-full items-baseline gap-2 rounded-[7px] px-2 py-1 text-left text-[12px] hover:bg-floor-hover/60"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ink">{row.title}</span>
                <span className="block text-[11.5px] text-muted-ink">
                  {summaryOf(row)}
                </span>
              </span>
              <span className="shrink-0 text-[10.5px] text-muted-soft">
                {relativeTime(row.decision.at)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function summaryOf({decision, evaluation, result, stages}: FlowComparison) {
  const you = `You: ${choiceLabel(decision, stages)}`;
  if (result === 'agreed') return `${you}. It agreed.`;
  if (result === 'differed')
    return `${you}. It: ${answerLabel(evaluation?.choiceId, stages)}`;
  if (result === 'pending') return `${you}. It is still looking.`;

  return `${you}. No answer to compare.`;
}
