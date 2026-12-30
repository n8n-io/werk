import {randomUUID} from 'node:crypto';

import {
  evaluateFlowQuestion,
  FLOW_EVALUATOR_VERSION,
  type FlowQuestion,
} from '@n8n-werk/core';
import type {
  FlowChoice,
  FlowEvaluation,
  FlowEvidence,
  FlowItem,
} from '@n8n-werk/protocol/host-api/flows';

import type {AppContext} from '../app-context';
import {redactSecrets} from '../secret-scan';
import {modelById} from '../thread-model';
import {flowStage, notesOf} from './engine';
import {frozenDiff, frozenProof, saidThen} from './evidence';
import type {FlowRecord, FlowStore} from './store';

const DAY = 24 * 60 * 60_000;
const DIFF_BUDGET = 120_000;
const PROOF_BUDGET = 30_000;

export type Evaluate = (
  opts: {ctx: AppContext; item: FlowItem; modelId: string},
  question: FlowQuestion,
  signal: AbortSignal,
) => ReturnType<typeof evaluateFlowQuestion>;

const withModel: Evaluate = ({ctx, item, modelId}, question, abortSignal) => {
  const {model, providerOptions} = modelById(ctx, modelId, item.threadId);

  return evaluateFlowQuestion({model, providerOptions, question, abortSignal});
};

const labelOf = (item: FlowItem, {outcome, to}: FlowChoice) =>
  outcome === 'more-evidence'
    ? 'ask for more evidence before deciding'
    : outcome === 'send-back'
      ? `send the work back to ${flowStage(item, to!).name}`
      : to
        ? `move on to ${flowStage(item, to).name}`
        : 'finish the work';

/**
 * Answers a gate's question beside the person, to compare later. It only ever adds to an item's evaluations: it has no
 * way to decide, to message anyone or to hold anything up, and a person's answer is never part of what it reads.
 */
export class Shadow {
  /** Evaluations being made, by their id. */
  private readonly running = new Map<
    string,
    {item: FlowItem; evidenceId: string; abort: AbortController}
  >();

  constructor(
    private readonly ctx: AppContext,
    private readonly store: FlowStore,
    private readonly evaluate: Evaluate = withModel,
  ) {}

  private settings(workspaceId: string) {
    const flow = this.ctx.store.workspace(workspaceId)?.board?.flow;

    return flow?.evaluator?.enabled && !flow.paused
      ? flow.evaluator
      : undefined;
  }

  /** Whether the question an item has open is, or was, put to the evaluator. */
  watches({item, evaluations}: FlowRecord): boolean {
    const id = item.request?.evidenceId;

    return Boolean(id) && evaluations.some(v => v.evidenceId === id);
  }

  /** Starts on a question that was just asked. Runs inside the item's lock, and returns before the model answers. */
  async consider(record: FlowRecord): Promise<void> {
    const {item, evidence, evaluations, decisions} = record;
    // Taken before anyone can decide: the evaluator never gets the answer it's compared with.
    const notes = notesOf(record);
    const settings = this.settings(item.workspaceId);
    const about = evidence.find(e => e.id === item.request?.evidenceId);

    // The work changed before anyone decided on it, so there will be nothing to compare that answer with. One that was
    // decided on carries on: a late answer still counts for the evidence it's about.
    this.stop(
      run =>
        run.item.id === item.id &&
        !decisions.some(d => d.evidenceId === run.evidenceId),
    );

    if (!settings || !about || item.request?.kind !== 'gate') return;
    if (evaluations.some(v => v.evidenceId === about.id)) return;

    const model =
      (settings.modelId
        ? this.ctx.settings.model(settings.modelId)
        : undefined) ??
      this.ctx.settings.modelFor(this.ctx.store.thread(item.threadId)?.modelId);

    if (!model) return;

    // Counted and written down as one step for the project, so two cards can't both take the day's last one.
    const evaluation = await this.store.exclusive(
      `evaluator:${item.workspaceId}`,
      async () => {
        const now = Date.now();
        const today = this.store
          .all()
          .filter(r => r.item.workspaceId === item.workspaceId)
          .flatMap(r => r.evaluations)
          .filter(
            v => v.status !== 'skipped' && v.startedAt > now - DAY,
          ).length;

        const next: FlowEvaluation = {
          id: randomUUID(),
          evidenceId: about.id,
          flowVersion: item.flow.version,
          modelId: model.id,
          modelName: model.name ?? model.id,
          promptVersion: FLOW_EVALUATOR_VERSION,
          status: today >= settings.dailyLimit ? 'skipped' : 'running',
          startedAt: now,
        };

        await this.store.addEvaluation(item.id, next);

        return next;
      },
    );

    if (evaluation.status !== 'running') return;

    // Turned off while that was being saved: nothing is sent.
    if (!this.settings(item.workspaceId))
      await this.store.addEvaluation(item.id, {
        ...evaluation,
        status: 'stopped',
        finishedAt: Date.now(),
      });
    else void this.run(item, about, evaluation, notes);
  }

  private async run(
    item: FlowItem,
    evidence: FlowEvidence,
    evaluation: FlowEvaluation,
    notes: readonly string[],
  ): Promise<void> {
    const abort = new AbortController();
    this.running.set(evaluation.id, {item, evidenceId: evidence.id, abort});

    let result: Partial<FlowEvaluation>;

    try {
      const question = await this.question(item, evidence, notes);
      abort.signal.throwIfAborted();
      const answer = await this.evaluate(
        {ctx: this.ctx, item, modelId: evaluation.modelId},
        question,
        abort.signal,
      );

      abort.signal.throwIfAborted();
      if (!question.choices.some(c => c.id === answer.choiceId))
        throw new Error('It gave an answer that is not one of the choices.');

      // What it can't have read, it didn't rely on.
      const real = new Set([
        ...evidence.files.map(f => f.path),
        ...evidence.proof.map(p => p.path),
      ]);

      result = {
        status: 'done',
        choiceId: answer.choiceId,
        rationale: answer.rationale.slice(0, 2000),
        gaps: answer.gaps.slice(0, 12).map(g => g.slice(0, 500)),
        reliedOn: answer.reliedOn.filter(p => real.has(p)).slice(0, 50),
      };
    } catch (err) {
      result = abort.signal.aborted
        ? {status: 'stopped'}
        : {status: 'failed', error: (err as Error).message.slice(0, 500)};
    }

    this.running.delete(evaluation.id);
    await this.finish(item.id, {...evaluation, ...result}).catch(err =>
      console.error('[flows] could not save an evaluation:', err),
    );
  }

  private async finish(itemId: string, evaluation: FlowEvaluation) {
    const record = await this.store.exclusive(itemId, () =>
      this.store.addEvaluation(itemId, {...evaluation, finishedAt: Date.now()}),
    );

    // Only once the person has decided does anyone get to know there's an answer.
    if (record?.decisions.some(d => d.evidenceId === evaluation.evidenceId))
      this.ctx.events.push('flowChanged', {itemId});
  }

  /** What the evaluator gets to see: the frozen evidence and nothing that came after it. */
  private async question(
    item: FlowItem,
    evidence: FlowEvidence,
    notes: readonly string[],
  ): Promise<FlowQuestion> {
    const {ctx} = this;
    const [events, diff, proof] = await Promise.all([
      ctx.threads.events(item.threadId),
      frozenDiff(ctx, item, evidence),
      frozenProof(ctx, item, evidence, PROOF_BUDGET),
    ]);

    const known = [...ctx.settings.secretValues()];
    const clean = (text: string) => redactSecrets(text, known, '[secret]').text;
    const missing = [...evidence.missing];

    if (diff.length > DIFF_BUDGET)
      missing.push(
        `The diff is cut short: you see ${DIFF_BUDGET} of its ${diff.length} characters.`,
      );

    return {
      objective: clean(item.objective ?? item.title),
      stage: flowStage(item).name,
      choices: item.request!.choices.map(c => ({
        id: c.id,
        label: labelOf(item, c),
      })),
      handIn: clean(item.attempt.handIn ?? ''),
      said: clean(saidThen(events, evidence)).slice(0, 12_000),
      reviews: clean(
        (item.attempt.review?.reviewers ?? [])
          .map(r => {
            const said = r.feedback ? ` It said:\n${r.feedback}` : '';

            return r.status === 'checked'
              ? `- ${r.name} checked the work${r.verdict === 'changes' ? ' and wanted changes' : ''}.${said || ' It raised nothing.'}`
              : `- ${r.name} did not check the work (${r.status}).${said}`;
          })
          .join('\n'),
      ),
      notes: clean(notes.map(n => `- ${n}`).join('\n')),
      checks: clean((evidence.checks ?? []).map(c => `- ${c}`).join('\n')),
      files: evidence.files
        .map(f => `${f.path} (+${f.added ?? '?'} -${f.removed ?? '?'})`)
        .join('\n'),
      diff: clean(diff.slice(0, DIFF_BUDGET)),
      proof: clean(proof),
      missing,
    };
  }

  private stop(
    which: (run: {item: FlowItem; evidenceId: string}) => boolean,
  ): void {
    for (const run of this.running.values()) if (which(run)) run.abort.abort();
  }

  /** Lets go of what's running for a project, e.g. because the user turned the evaluator off. */
  stopProject(workspaceId: string): void {
    this.stop(run => run.item.workspaceId === workspaceId);
  }

  /** An evaluation the last run of the app didn't finish is over. It isn't made again: the person may have decided. */
  async closeInterrupted({item, evaluations}: FlowRecord): Promise<void> {
    for (const v of evaluations)
      if (v.status === 'running' && !this.running.has(v.id))
        await this.store.exclusive(item.id, () =>
          this.store.addEvaluation(item.id, {
            ...v,
            status: 'failed',
            error: 'The app was closed while it was looking.',
            finishedAt: Date.now(),
          }),
        );
  }
}
