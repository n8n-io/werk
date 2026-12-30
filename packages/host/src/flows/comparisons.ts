import type {
  FlowCohort,
  FlowComparison,
  FlowComparisons,
} from '@n8n-werk/protocol/host-api/flows';

import {choiceOf} from './engine';
import type {FlowRecord} from './store';

/**
 * Each decision a person made at a gate, next to the evaluator's answer on the very same evidence. A question that isn't
 * decided yet has no line here, so nothing about its evaluation gets out early.
 */
export function comparisonsOf(record: FlowRecord): FlowComparison[] {
  const {item, decisions, evaluations} = record;

  return decisions.flatMap((decision): FlowComparison[] => {
    if (!decision.evidenceId || decision.actor.kind !== 'person') return [];
    const evaluation = evaluations.find(
      v => v.evidenceId === decision.evidenceId,
    );

    return [
      {
        itemId: item.id,
        threadId: item.threadId,
        title: item.title,
        stages: item.flow.stages.map(({id, name}) => ({id, name})),
        decision,
        result:
          evaluation?.status === 'done'
            ? evaluation.choiceId === choiceOf(decision).id
              ? 'agreed'
              : 'differed'
            : evaluation?.status === 'running'
              ? 'pending'
              : 'none',
        ...(evaluation && {evaluation}),
      },
    ];
  });
}

const movesOn = (choiceId: string | undefined) =>
  Boolean(choiceId?.startsWith('continue:'));

/** Counts with what they're out of. Agreeing with a person isn't being right, so the misses are counted by kind. */
export function summarize(records: readonly FlowRecord[]): FlowComparisons {
  const rows = records
    .flatMap(comparisonsOf)
    .sort((a, b) => b.decision.at - a.decision.at);

  const cohorts = new Map<string, FlowCohort>();

  for (const {decision, evaluation, result} of rows) {
    if (!evaluation || (result !== 'agreed' && result !== 'differed')) continue;
    const {modelId, modelName, promptVersion, flowVersion} = evaluation;
    const key = `${modelId}|${promptVersion}|${flowVersion}`;
    const c = cohorts.get(key) ?? {
      modelName,
      promptVersion,
      flowVersion,
      compared: 0,
      agreed: 0,
      wouldHaveMovedOn: 0,
      wouldHaveHeld: 0,
    };

    const personMoved = decision.outcome === 'continue';
    const evaluatorMoved = movesOn(evaluation.choiceId);
    c.compared++;
    if (result === 'agreed') c.agreed++;
    if (evaluatorMoved && !personMoved) c.wouldHaveMovedOn++;
    if (!evaluatorMoved && personMoved) c.wouldHaveHeld++;
    cohorts.set(key, c);
  }

  return {
    decided: rows.length,
    without: rows.filter(r => r.result === 'none').length,
    cohorts: [...cohorts.values()],
    rows,
  };
}
