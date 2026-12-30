import type {StageTools} from '@n8n-werk/protocol/host-api/board';
import {BROWSER_APP} from '@n8n-werk/protocol/host-api/bots';
import type {
  FlowAttempt,
  FlowChecks,
  FlowChoice,
  FlowDecision,
  FlowItemView,
} from '@n8n-werk/protocol/host-api/flows';

type Stages = FlowItemView['stages'];

const nameOf = (stages: Stages, id: string | null | undefined) =>
  stages.find(s => s.id === id)?.name ?? id ?? 'Done';

/** The question a person is asked, naming what a yes leads to. */
export function questionOf({item, stages}: FlowItemView): string {
  if (!item.request) return item.title;
  if (item.request.kind === 'limit') return 'Where should this go next?';
  const next = item.request.choices.find(c => c.outcome === 'continue');

  return next?.to
    ? `Is this ready for ${nameOf(stages, next.to)}?`
    : 'Is this done?';
}

/** What a choice does, on its button. */
export function choiceLabel(
  {outcome, to}: Pick<FlowChoice, 'outcome' | 'to'>,
  stages: Stages,
): string {
  if (outcome === 'more-evidence') return 'Ask for more evidence';
  if (outcome === 'send-back') return `Send back to ${nameOf(stages, to)}`;
  if (outcome === 'go-on') return `Finish ${nameOf(stages, to)}`;

  return to ? `Continue to ${nameOf(stages, to)}` : 'Mark as done';
}

/** The choice with this id, as its button says it, for one that was made earlier. */
export function answerLabel(
  choiceId: string | undefined,
  stages: Stages,
): string {
  const [outcome, to] = (choiceId ?? '').split(/:(.*)/);

  return choiceLabel(
    {
      outcome: outcome as FlowChoice['outcome'],
      to: !to || to === 'done' ? null : to,
    },
    stages,
  );
}

/** What a stage's agent may use, in a line. */
export function toolsText({apps, files}: StageTools): string {
  const each = Object.entries(apps).map(([app, {access, only}]) => {
    const name = app === BROWSER_APP ? 'the browser' : app;
    if (access === 'read' || only?.length === 0) return `${name} (reads only)`;
    const what = only ? `only ${only.join(', ')}` : undefined;
    const how = access === 'ask' ? 'asks first' : undefined;
    const limits = [what, how].filter(Boolean).join(', ');

    return limits ? `${name} (${limits})` : name;
  });

  return [
    each.length ? `May use ${each.join('; ')}.` : 'May use no apps.',
    ...(files ? ['Only reads files.'] : []),
  ].join(' ');
}

export interface TimelineEntry {
  key: string;
  at: number;
  text: string;
  detail?: string;
  /** Didn't go as it should have. */
  problem?: boolean;
}

function decisionText(d: FlowDecision, stages: Stages): string {
  const you = d.actor.kind === 'person';
  const to = nameOf(stages, d.to);
  if (d.outcome === 'more-evidence') return 'You asked for more evidence';
  if (d.outcome === 'go-on')
    return `You handed it back for the agent to finish ${to}`;
  if (d.override && d.to === null) return 'You said it is all done';
  if (d.override) return `You moved it to ${to} by hand`;
  if (d.outcome === 'send-back')
    return `${you ? 'You' : 'The agent'} sent it back to ${to}`;
  if (d.to === null) return `${you ? 'You' : 'The agent'} marked it as done`;

  return `${you ? 'You' : 'The agent'} moved it on to ${to}`;
}

function checksEntry(
  id: string,
  {state, round, at, results}: FlowChecks,
): TimelineEntry {
  const entry = {key: `${id}:checks`, at};
  const failed = results.filter(r => !r.ok);
  const names = (rows: typeof results) => rows.map(r => r.command).join(', ');

  return state === 'passed'
    ? {
        ...entry,
        text: `The checks passed${round > 1 ? ` on try ${round}` : ''}`,
        detail: names(results),
      }
    : {
        ...entry,
        problem: true,
        text: `${failed.length} of ${results.length} checks failed${round > 1 ? ` on try ${round}` : ''}`,
        detail: names(failed),
      };
}

function attemptEntries(
  a: FlowAttempt,
  stages: Stages,
  sentBy?: string,
): TimelineEntry[] {
  const stage = nameOf(stages, a.stageId);

  return [
    // Every other attempt starts with a decision, which is told as one.
    ...(a.fromStageId === undefined
      ? [
          {
            key: a.id,
            at: a.startedAt,
            text: sentBy
              ? `The mod ${sentBy} sent it to ${stage}`
              : `Started in ${stage}`,
          },
        ]
      : []),
    ...(a.checks ? [checksEntry(a.id, a.checks)] : []),
    ...(a.review?.reviewers ?? []).flatMap((r): TimelineEntry[] => {
      if (r.status === 'pending' || !r.at) return [];
      const entry = {key: `${a.id}:${r.botId}`, at: r.at};

      if (r.status === 'checked')
        return [
          {
            ...entry,
            text:
              r.verdict === 'changes'
                ? `${r.name} asked for changes`
                : r.verdict === 'pass'
                  ? `${r.name} checked it and found nothing to change`
                  : `${r.name} checked it`,
            ...(r.feedback && {detail: r.feedback}),
          },
        ];

      return [
        {
          ...entry,
          problem: true,
          text:
            r.status === 'failed'
              ? `${r.name} couldn't finish its review`
              : r.status === 'skipped'
                ? `You went on without ${r.name}'s review`
                : `${r.name} stopped reviewing this stage, so it never answered`,
          ...(r.problem && {detail: r.problem}),
        },
      ];
    }),
    ...(a.yours
      ? [
          {
            key: `${a.id}:yours`,
            // Just before it ended: when it was taken over isn't what matters.
            at: (a.endedAt ?? a.startedAt) - (a.endedAt ? 1 : 0),
            text: `You worked on ${stage} yourself`,
          },
        ]
      : []),
    ...(a.lateReviews ?? []).map(r => ({
      key: `${a.id}:${r.botId}:late`,
      at: r.at,
      text: `${r.name} answered about attempt ${a.number} at ${stage} after the card had moved on. It didn't count`,
      ...(r.feedback && {detail: r.feedback}),
    })),
  ];
}

/** What happened to a card, oldest first. */
export function timelineOf(view: FlowItemView): TimelineEntry[] {
  const {item, stages, attempts, decisions} = view;
  const all = [
    ...new Map([...attempts, item.attempt].map(a => [a.id, a])).values(),
  ];

  const attemptText = (d: FlowDecision) => {
    const started = all.find(a => a.startedAt === d.at && a.stageId === d.to);

    return started && started.number > 1 ? ` (attempt ${started.number})` : '';
  };

  return [
    ...all.flatMap(a => attemptEntries(a, stages, item.origin?.name)),
    ...decisions.map(d => {
      const approved =
        d.requestId && d.outcome === 'continue'
          ? all.find(a => a.id === d.attemptId)?.handIn
          : undefined;

      const detail = [d.reason, approved && `What you approved: ${approved}`]
        .filter(Boolean)
        .join('\n');

      return {
        key: d.id,
        at: d.at,
        text: decisionText(d, stages) + attemptText(d),
        ...(detail && {detail}),
      };
    }),
  ].sort((a, b) => a.at - b.at);
}

/** The path a task took, in words and in order, for people who can't see it drawn. */
export function pathText({
  decisions,
  stages,
  item,
}: Pick<FlowItemView, 'decisions' | 'stages'> & {
  item: Pick<FlowItemView['item'], 'stageId'>;
}): string[] {
  const at = (id: string) => stages.findIndex(s => s.id === id);

  return [
    ...decisions.map(({from, to, outcome}) => {
      const name = nameOf(stages, from);
      if (to === null) return `Finished after ${name}`;
      if (to === from)
        return outcome === 'go-on'
          ? `Stayed in ${name} after you worked on it`
          : `Stayed in ${name} for more evidence`;

      return at(to) < at(from)
        ? `Sent back from ${name} to ${nameOf(stages, to)}`
        : `Moved from ${name} to ${nameOf(stages, to)}`;
    }),
    `Now in ${nameOf(stages, item.stageId)}`,
  ];
}
