import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';

import type {FlowQuestion} from '@n8n-werk/core';

import {boardService} from '../src/board/board-service.ts';
import {Rig, settle, until} from './flow-rig.ts';

interface Answer {
  choiceId: string;
  rationale: string;
  gaps: string[];
  reliedOn: string[];
}

const answer = (choiceId: string, more: Partial<Answer> = {}): Answer => ({
  choiceId,
  rationale: 'Because.',
  gaps: [],
  reliedOn: [],
  ...more,
});

const MOVE_ON = 'continue:prepare-pr';
const SEND_BACK = 'send-back:build';
const MORE = 'more-evidence:proof';

/** An evaluator the test answers for, one question at a time. */
class Judge {
  readonly asked: {
    question: FlowQuestion;
    signal: AbortSignal;
    answer: (a: Answer) => void;
    fail: (why: string) => void;
  }[] = [];

  readonly evaluate: Rig['evaluate'] = (_opts, question, signal) =>
    new Promise((resolve, reject) => {
      this.asked.push({
        question,
        signal,
        answer: resolve,
        fail: why => reject(new Error(why)),
      });
    });
}

async function open(
  t: TestContext,
  opts: {evaluator?: boolean; dailyLimit?: number} = {},
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'flow-evidence-')));
  const git = (...args: string[]) =>
    execFileSync('git', args, {cwd: dir, encoding: 'utf8'}).trim();

  const write = (path: string, text: string) => {
    mkdirSync(join(dir, path, '..'), {recursive: true});
    writeFileSync(join(dir, path), text);
  };

  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  write('.gitignore', '.n8n-werk/\n');
  write('export.ts', 'one\ntwo\n');
  git('add', '.');
  git('commit', '-qm', 'start');
  git('switch', '-qc', 'feat/export');

  const rig = await Rig.open();
  const judge = new Judge();
  rig.repo = dir;
  rig.evaluate = judge.evaluate;
  if (opts.evaluator)
    await rig.ctx.flows.configure({
      workspaceId: 'p1',
      evaluator: {enabled: true, dailyLimit: opts.dailyLimit ?? 20},
    });

  t.after(() => {
    rig.close();
    rmSync(dir, {recursive: true, force: true});
  });

  const proof = (id: string, name: string, text: string) =>
    write(`.n8n-werk/pages/${id}/proof/${name}`, text);

  const view = (id: string) => rig.ctx.flows.view(rig.item(id).id);

  return {rig, judge, git, write, proof, view, dir};
}

/** Ends the turn at the gate and waits for the evidence. */
async function present(rig: Rig, id: string) {
  const before = rig.item(id).request?.evidenceId;
  await rig.finish(id);
  await until(
    () => rig.item(id).request?.evidenceId !== before,
    'the evidence',
  );

  await settle();
}

/** Takes a card to the gate, with a change in the checkout. */
async function atGate(ctx: Awaited<ReturnType<typeof open>>, title?: string) {
  const {rig, write} = ctx;
  const id = await rig.card(title);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  write('export.ts', 'one\nTWO\n');
  await rig.tool(id, {action: 'move'});
  assert.equal(rig.board(id).status, 'waiting');
  await present(rig, id);

  return id;
}

test('the evidence is what the turn left behind: committed, uncommitted and new files, and the proof', async t => {
  const ctx = await open(t);
  const {rig, git, write, proof, view} = ctx;
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  write('committed.ts', 'a\nb\n');
  git('add', 'committed.ts');
  git('commit', '-qm', 'work');
  write('export.ts', 'one\nTWO\n');
  await rig.tool(id, {action: 'move'});
  // The agent asked, but its turn goes on: there is nothing to decide on yet.
  assert.equal(rig.item(id).request?.evidenceId, undefined);
  write('new.ts', 'x\n');
  write('.env', 'KEY=1\n');
  proof(id, 'evidence.md', 'It works.');
  await present(rig, id);

  const {evidence, evaluated} = await view(id);
  assert.deepEqual(evidence!.files, [
    {path: 'committed.ts', added: 2, removed: 0},
    {path: 'export.ts', added: 1, removed: 1},
    {path: 'new.ts', added: 1, removed: 0},
  ]);

  assert.deepEqual(
    evidence!.proof.map(p => p.path),
    ['evidence.md'],
  );

  assert.deepEqual(evidence!.missing, []);
  assert.equal(evidence!.changed, undefined);
  assert.equal(evaluated, false);
  // The checkout is as the agent left it.
  assert.match(
    git('status', '--short'),
    /^M export\.ts\n\?\? \.env\n\?\? new\.ts$/,
  );
});

test('the change differs without a new commit while the question is open: the old approval is refused', async t => {
  const ctx = await open(t);
  const {rig, write, view} = ctx;
  const id = await atGate(ctx);
  const seen = rig.item(id).request!.evidenceId;
  write('export.ts', 'one\nsomething else\n');
  await assert.rejects(
    rig.decide(id, MOVE_ON),
    /changed since you looked at it: export\.ts\. Check it again/,
  );

  assert.equal(rig.board(id).stageId, 'proof');
  const {evidence} = await view(id);
  assert.notEqual(evidence!.id, seen);
  assert.deepEqual(evidence!.changed, ['export.ts']);
  await rig.decide(id, MOVE_ON);
  assert.equal(rig.board(id).stageId, 'prepare-pr');
  assert.equal(rig.record(id).decisions.at(-1)!.evidenceId, evidence!.id);
});

test('stopping the agent after it asked for approval leaves a question that can be answered', async t => {
  const ctx = await open(t);
  const {rig} = ctx;
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id, 'cancelled');
  await until(() => rig.item(id).request?.evidenceId, 'the evidence');
  await rig.decide(id, 'continue:prepare-pr');
  assert.equal(rig.board(id).stageId, 'prepare-pr');
});

test('proof that was swapped counts as a change; sending work back never waits for a check', async t => {
  const ctx = await open(t);
  const {rig, proof} = ctx;
  const id = await atGate(ctx);
  proof(id, 'after.txt', 'passes');
  await assert.rejects(rig.decide(id, MOVE_ON), /proof\/after\.txt/);
  proof(id, 'after.txt', 'passes!');
  await rig.decide(id, SEND_BACK, {reason: 'No.'});
  assert.equal(rig.board(id).stageId, 'build');
});

test('nobody approves work the agent is still changing', async t => {
  const ctx = await open(t);
  const {rig, write} = ctx;
  const id = await atGate(ctx);
  rig.say(id, 'One more thing.');
  await assert.rejects(rig.decide(id, MOVE_ON), /working on this again/);
  write('export.ts', 'one\nTHREE\n');
  const before = rig.item(id).request!.evidenceId;
  await present(rig, id);
  assert.notEqual(rig.item(id).request!.evidenceId, before);
  // A turn that changed nothing leaves the question as it was.
  const {revision} = rig.item(id);
  rig.say(id, 'Thanks.');
  await rig.finish(id);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(rig.item(id).revision, revision);
});

test('another attempt says what changed since the person last looked', async t => {
  const ctx = await open(t);
  const {rig, write, view} = ctx;
  const id = await atGate(ctx);
  await rig.decide(id, MORE, {reason: 'Show it.'});
  write('test.ts', 'it works\n');
  await rig.tool(id, {action: 'move'});
  await present(rig, id);
  const {evidence, item} = await view(id);
  assert.equal(item.attempt.number, 2);
  assert.deepEqual(evidence!.changed, ['test.ts']);
  assert.deepEqual(
    evidence!.files.map(f => f.path),
    ['export.ts', 'test.ts'],
  );
});

test('what is missing is said, not passed over', async t => {
  const ctx = await open(t);
  const {rig, view} = ctx;
  const bot = rig.addReviewer('Proof Auditor', 'proof');
  const gone = rig.addReviewer('Leaver', 'proof');
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.finish(id);
  rig.ctx.bots.delete(gone.id);
  await rig.review(bot, id);
  await rig.tool(id, {action: 'move'});
  await present(rig, id);
  const {evidence} = await view(id);
  assert.deepEqual(evidence!.missing, [
    'No files were changed.',
    'The agent saved no proof files (screenshots, recordings, logs).',
    'Leaver stopped reviewing this stage before it answered.',
  ]);
});

test('a person reads what they approve, and the next stage gets exactly that', async t => {
  const ctx = await open(t);
  const {rig, view} = ctx;
  rig.repo = undefined;
  const id = await rig.card('Refund for T-103');
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  assert.doesNotMatch(rig.turnsOf(id)[1]!.text, /for_approval/);
  await rig.finish(id);
  assert.match(rig.turnsOf(id)[2]!.text, /needs the user's approval/);

  // Asking for an OK without saying on what doesn't open a question.
  const bare = await rig.tool(id, {action: 'move', for_approval: undefined});
  assert.equal(bare.ok, false);
  assert.match(bare.output, /exactly what they would approve/);
  assert.equal(rig.board(id).status, 'working');

  await rig.tool(id, {action: 'move', for_approval: 'Hi Ana, no refund.'});
  await present(rig, id);
  assert.equal((await view(id)).item.attempt.handIn, 'Hi Ana, no refund.');
  // No code, so nothing is said to be missing about files or proof.
  assert.deepEqual((await view(id)).evidence!.missing, []);

  // The user talks it over with the agent, which changes the draft: an OK for the old one no longer counts.
  const {revision, request} = rig.item(id);
  rig.say(id, 'Give her the refund.');
  await settle();
  await rig.tool(id, {action: 'move', for_approval: 'Hi Ana, here it is.'});
  await present(rig, id);
  assert.equal((await view(id)).item.attempt.handIn, 'Hi Ana, here it is.');
  assert.notEqual(rig.item(id).request!.evidenceId, request!.evidenceId);
  await assert.rejects(rig.decide(id, MOVE_ON, {revision}), /changed since/);

  await rig.decide(id, MOVE_ON);
  const {text} = rig.turnsOf(id).at(-1)!;
  assert.match(
    text,
    /\[Approved by the user\]\nHi Ana, here it is\.\n\[\/Approved\]/,
  );

  assert.doesNotMatch(text, /no refund/);
});

test('work that was not approved is never passed on as approved', async t => {
  const ctx = await open(t);
  const {rig} = ctx;
  const id = await atGate(ctx);
  await rig.decide(id, MORE, {reason: 'Show it.'});
  assert.doesNotMatch(rig.turnsOf(id).at(-1)!.text, /Approved by the user/);
  await rig.move(id, 'prepare-pr');
  await rig.finish(id);
  assert.doesNotMatch(rig.turnsOf(id).at(-1)!.text, /Approved by the user/);
});

test('files that cannot be read leave a note, and the person can still decide', async t => {
  const ctx = await open(t);
  const {rig, dir, view} = ctx;
  const id = await atGate(ctx);
  rmSync(join(dir, '.git'), {recursive: true});
  await assert.rejects(rig.decide(id, MOVE_ON), /changed since you looked/);
  const {evidence} = await view(id);
  assert.match(evidence!.missing.join(), /no commits yet|could not be read/);
  await rig.decide(id, MOVE_ON);
  assert.equal(rig.board(id).stageId, 'prepare-pr');
});

test('with the evaluator off no model is asked, and nothing is compared', async t => {
  const ctx = await open(t);
  const {rig, judge} = ctx;
  const id = await atGate(ctx);
  await rig.decide(id, MOVE_ON);
  assert.equal(judge.asked.length, 0);
  assert.deepEqual(rig.record(id).evaluations, []);
  const {decided, without, cohorts} = rig.ctx.flows.comparisons('p1');
  assert.deepEqual([decided, without, cohorts], [1, 1, []]);
});

test('the evaluator sees the frozen evidence and no answer; nobody sees its answer before the decision', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge, write, proof, view} = ctx;
  const id = await rig.card('Fix export', 'My key is a-saved-credential.');
  proof(id, 'evidence.md', 'Ran it: passes.');
  proof(id, 'after.png', 'not really a picture');
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  write('export.ts', 'one\nTWO\n');
  await rig.tool(id, {action: 'move'});
  await present(rig, id);
  await until(() => judge.asked.length === 1, 'the question');

  const {question} = judge.asked[0]!;
  assert.deepEqual(
    question.choices.map(c => c.id),
    [MOVE_ON, SEND_BACK, 'send-back:prepare', MORE],
  );

  assert.match(question.diff, /-two\n\+TWO/);
  assert.match(question.proof, /evidence\.md .*\nRan it: passes\./);
  assert.match(question.proof, /after\.png .*it is not text/);
  assert.match(question.objective, /My key is \[secret\]\./);

  const before = {
    item: rig.item(id),
    board: structuredClone(rig.board(id)),
    turns: rig.turns.length,
    events: rig.emitted.length,
  };

  judge.asked[0]!.answer(
    answer(SEND_BACK, {
      rationale: 'The midnight case is not shown.',
      reliedOn: ['export.ts', 'made-up.ts'],
    }),
  );

  await until(() => rig.record(id).evaluations[0]?.status === 'done');
  await settle();

  // It answered, and nothing anyone can see or feel changed.
  assert.equal(rig.item(id), before.item);
  assert.deepEqual(rig.board(id), before.board);
  assert.equal(rig.turns.length, before.turns);
  assert.equal(rig.emitted.length, before.events);
  assert.deepEqual(rig.pushed, []);
  const open_ = await view(id);
  assert.equal(open_.evaluated, true);
  assert.deepEqual(open_.comparisons, []);
  assert.doesNotMatch(JSON.stringify(open_), /midnight case|made-up/);
  assert.equal(rig.ctx.flows.comparisons('p1').rows.length, 0);
  const told = await rig.tool(id, {action: 'status'});
  assert.doesNotMatch(told.output, /midnight case/);

  // The person disagrees, and it's their answer that counts.
  await rig.decide(id, MOVE_ON);
  assert.equal(rig.board(id).stageId, 'prepare-pr');
  const [row] = (await view(id)).comparisons;
  assert.equal(row!.result, 'differed');
  assert.equal(row!.evaluation!.rationale, 'The midnight case is not shown.');
  assert.deepEqual(row!.evaluation!.reliedOn, ['export.ts']);
});

test('a slow evaluator holds nobody up, and its late answer is still compared', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge, view} = ctx;
  const id = await atGate(ctx);
  await until(() => judge.asked.length === 1);
  await rig.decide(id, MOVE_ON);
  assert.equal(rig.board(id).stageId, 'prepare-pr');
  assert.equal((await view(id)).comparisons[0]!.result, 'pending');
  const {item} = rig.record(id);
  const turns = rig.turns.length;
  judge.asked[0]!.answer(answer(MOVE_ON));
  await until(() => rig.pushed.length === 1, 'the news');
  assert.deepEqual(rig.pushed, [
    {name: 'flowChanged', value: {itemId: item.id}},
  ]);

  assert.equal(rig.item(id), item);
  assert.equal(rig.turns.length, turns);
  assert.equal((await view(id)).comparisons[0]!.result, 'agreed');
});

test('an evaluator that fails or answers nonsense is counted as no answer', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge} = ctx;
  const a = await atGate(ctx, 'A');
  await until(() => judge.asked.length === 1);
  judge.asked[0]!.fail('rate limited');
  await until(() => rig.record(a).evaluations[0]!.status === 'failed');
  await rig.decide(a, MOVE_ON);

  const b = await atGate(ctx, 'B');
  await until(() => judge.asked.length === 2);
  judge.asked[1]!.answer(answer('merge-it'));
  await until(() => rig.record(b).evaluations[0]!.status === 'failed');
  await rig.decide(b, MOVE_ON);
  const all = rig.ctx.flows.comparisons('p1');
  assert.deepEqual([all.decided, all.without, all.cohorts], [2, 2, []]);
  assert.deepEqual(
    all.rows.map(r => r.evaluation!.error),
    ['It gave an answer that is not one of the choices.', 'rate limited'],
  );
});

test('work that changed gets a new evaluation, and the old one is dropped whatever it says', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge, write} = ctx;
  const id = await atGate(ctx);
  await until(() => judge.asked.length === 1);
  write('export.ts', 'one\nother\n');
  await assert.rejects(rig.decide(id, MOVE_ON), /changed since/);
  await until(() => judge.asked.length === 2);
  assert.ok(judge.asked[0]!.signal.aborted);
  // A provider that doesn't listen to the signal answers anyway.
  judge.asked[0]!.answer(answer(SEND_BACK));
  judge.asked[1]!.answer(answer(MOVE_ON));
  await until(() => rig.record(id).evaluations.every(v => v.finishedAt));
  assert.deepEqual(
    rig.record(id).evaluations.map(v => v.status),
    ['stopped', 'done'],
  );

  await rig.decide(id, MOVE_ON);
  const {rows} = rig.ctx.flows.comparisons('p1');
  assert.deepEqual(
    rows.map(r => r.result),
    ['agreed'],
  );
});

test('a late answer survives the next question about the same card', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge, write} = ctx;
  const id = await atGate(ctx);
  await until(() => judge.asked.length === 1);
  await rig.decide(id, MORE);
  write('test.ts', 'it works\n');
  await rig.tool(id, {action: 'move'});
  await present(rig, id);
  await until(() => judge.asked.length === 2);
  assert.equal(judge.asked[0]!.signal.aborted, false);
  judge.asked[0]!.answer(answer(MORE));
  await until(() => rig.record(id).evaluations[0]!.status === 'done');
  assert.deepEqual(
    rig.ctx.flows.comparisons('p1').rows.map(r => r.result),
    ['agreed'],
  );
});

test('turning the evaluator off stops it at once, and the work carries on', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge} = ctx;
  const id = await atGate(ctx);
  await until(() => judge.asked.length === 1);
  await rig.ctx.flows.configure({
    workspaceId: 'p1',
    evaluator: {enabled: false, dailyLimit: 20},
  });

  assert.ok(judge.asked[0]!.signal.aborted);
  judge.asked[0]!.answer(answer(MOVE_ON));
  await until(() => rig.record(id).evaluations[0]!.status === 'stopped');
  await rig.decide(id, MOVE_ON);
  assert.equal(rig.board(id).stageId, 'prepare-pr');
});

test("past the day's limit questions go without an evaluation, and that's on record", async t => {
  const ctx = await open(t, {evaluator: true, dailyLimit: 1});
  const {rig, judge} = ctx;
  const a = await atGate(ctx, 'A');
  await until(() => judge.asked.length === 1);
  judge.asked[0]!.answer(answer(MOVE_ON));
  await until(() => rig.record(a).evaluations[0]!.status === 'done');
  const b = await atGate(ctx, 'B');
  assert.equal(rig.record(b).evaluations[0]!.status, 'skipped');
  assert.equal(judge.asked.length, 1);
});

test('an evaluation cut off by a restart is not made again', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge} = ctx;
  const id = await atGate(ctx);
  await until(() => judge.asked.length === 1);
  await rig.decide(id, MOVE_ON);
  await rig.restart();
  assert.equal(rig.record(id).evaluations[0]!.status, 'failed');
  assert.equal(judge.asked.length, 1);
});

test('a question whose evidence was lost in a restart gets it on the next start', async t => {
  const ctx = await open(t);
  const {rig} = ctx;
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  assert.equal(rig.item(id).request!.evidenceId, undefined);
  await rig.restart();
  await until(() => rig.item(id).request!.evidenceId);
});

test('nothing of the code, the proof or the conversation is copied into the record', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge, write, proof} = ctx;
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  write('export.ts', 'one\nCODE-MARKER\n');
  proof(id, 'evidence.md', 'PROOF-MARKER');
  await rig.tool(id, {action: 'move'});
  (rig.history.get(id) as any[]).push({
    type: 'assistant.delta',
    text: 'SAID-MARKER',
    seq: rig.history.get(id)!.length,
  });

  await present(rig, id);
  await until(() => judge.asked.length === 1);
  assert.match(judge.asked[0]!.question.said, /SAID-MARKER/);
  const log = JSON.stringify(
    await rig.storage.logs.read(`flows/${rig.item(id).id}.jsonl`),
  );

  assert.doesNotMatch(log, /CODE-MARKER|PROOF-MARKER|SAID-MARKER/);
});

test('comparisons count by flow, model and instructions, and name the risky misses', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge} = ctx;

  const play = async (title: string, person: string, evaluator: string) => {
    const id = await atGate(ctx, title);
    await until(() => judge.asked.at(-1)?.question.objective === title);
    judge.asked.at(-1)!.answer(answer(evaluator));
    await until(() => rig.record(id).evaluations[0]!.status === 'done');
    await rig.decide(id, person);
  };

  await play('A', MOVE_ON, MOVE_ON);
  await play('B', SEND_BACK, MOVE_ON);
  await play('C', MOVE_ON, MORE);
  boardService(rig.ctx).updateBoardConfig({
    workspaceId: 'p1',
    board: {
      stages: rig.project.board.stages.map((s: any) => ({
        ...s,
        prompt: `${s.prompt} Changed.`,
      })),
    },
  });

  await play('D', SEND_BACK, SEND_BACK);
  const {cohorts, decided, without} = rig.ctx.flows.comparisons('p1');
  assert.deepEqual([decided, without], [4, 0]);
  assert.deepEqual(
    cohorts
      .sort((a, b) => a.flowVersion - b.flowVersion)
      .map(c => [
        c.flowVersion,
        c.compared,
        c.agreed,
        c.wouldHaveMovedOn,
        c.wouldHaveHeld,
      ]),
    [
      [1, 3, 1, 1, 1],
      [2, 1, 1, 0, 0],
    ],
  );
});

test('files that may hold secrets are named, never shown, committed or not', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge, git, write, view} = ctx;
  write('app/.npmrc', 'token=NPM-MARKER\n');
  git('add', '-f', 'app/.npmrc');
  git('commit', '-qm', 'oops');
  const id = await atGate(ctx);
  await until(() => judge.asked.length === 1);
  const {evidence} = await view(id);
  assert.deepEqual(
    evidence!.files.map(f => f.path),
    ['export.ts'],
  );

  assert.match(evidence!.missing.join(), /may hold secrets[^,]*: app\/\.npmrc/);
  assert.doesNotMatch(JSON.stringify(judge.asked[0]!.question), /NPM-MARKER/);
  assert.match(judge.asked[0]!.question.missing.join(), /app\/\.npmrc/);
  await rig.decide(id, MOVE_ON);
});

test("another branch's work isn't taken for the card's when the local main is behind", async t => {
  const ctx = await open(t);
  const {git, write, view} = ctx;
  const start = git('rev-parse', 'main');
  write('theirs.ts', 'theirs\n');
  git('add', 'theirs.ts');
  git('commit', '-qm', 'theirs');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.equal(git('rev-parse', 'main'), start);
  const id = await atGate(ctx);
  assert.deepEqual(
    (await view(id)).evidence!.files.map(f => f.path),
    ['export.ts'],
  );
});

test("when git can't tell where the branch began, the evidence says so instead of 'nothing changed'", async t => {
  const ctx = await open(t);
  const {rig, git, write, view} = ctx;
  git('branch', '-q', '-D', 'main');
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  write('export.ts', 'one\nTWO\n');
  git('commit', '-qam', 'work');
  await rig.tool(id, {action: 'move'});
  await present(rig, id);
  const missing = (await view(id)).evidence!.missing.join();
  assert.match(missing, /can't tell where this branch began/);
  assert.doesNotMatch(missing, /No files were changed/);
});

test('two questions at once cannot both take the last evaluation of the day', async t => {
  const ctx = await open(t, {evaluator: true, dailyLimit: 1});
  const {rig, judge, write} = ctx;
  const ids = [await rig.card('A'), await rig.card('B')];

  for (const id of ids) {
    await rig.tool(id, {action: 'move'});
    await rig.finish(id);
    await rig.tool(id, {action: 'move'});
    await rig.finish(id);
    await rig.tool(id, {action: 'move'});
  }

  // Saving takes a while, so both are counting before either is written down.
  const {logs} = rig.storage;
  const append = logs.append.bind(logs);

  logs.append = async (stream, entries) => {
    if ((entries[0] as any).evaluation)
      await new Promise(resolve => setTimeout(resolve, 400));
    await append(stream, entries);
  };

  write('export.ts', 'one\nTWO\n');
  await Promise.all(ids.map(id => present(rig, id)));
  await until(() => ids.every(id => rig.record(id).evaluations.length === 1));
  assert.deepEqual(
    ids.map(id => rig.record(id).evaluations[0]!.status).sort(),
    ['running', 'skipped'],
  );

  await until(() => judge.asked.length > 0);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(judge.asked.length, 1);
});

test('turned off while an evaluation is being set up, no model is asked', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge} = ctx;
  const {logs} = rig.storage;
  const append = logs.append.bind(logs);

  logs.append = async (stream, entries) => {
    await append(stream, entries);
    if ((entries[0] as any).evaluation?.status === 'running')
      await rig.ctx.flows.configure({
        workspaceId: 'p1',
        evaluator: {enabled: false, dailyLimit: 20},
      });
  };

  const id = await atGate(ctx);
  await until(() => rig.record(id).evaluations[0]?.finishedAt);
  assert.equal(rig.record(id).evaluations[0]!.status, 'stopped');
  assert.equal(judge.asked.length, 0);
});

test('proof too big for the evaluator is named without being read', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge, proof} = ctx;
  const id = await rig.card();
  proof(id, 'a-huge.log', 'x'.repeat(40_000));
  proof(id, 'b-small.log', 'It passes.');
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await present(rig, id);
  await until(() => judge.asked.length === 1);
  const text = judge.asked[0]!.question.proof;
  assert.match(text, /a-huge\.log \(40000 bytes\) not shown: it is too long/);
  assert.match(text, /It passes\./);
});

test('proof in a nested project folder is captured, read by the evaluator, and checked on approval', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge, write, view, dir} = ctx;
  const nested = join(dir, 'apps/web');
  mkdirSync(nested, {recursive: true});
  rig.repo = nested;
  rig.projectDir = nested;

  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  write('apps/web/index.ts', 'export const ok = true;\n');
  write(`apps/web/.n8n-werk/pages/${id}/proof/check.md`, 'Nested proof v1.');
  await rig.tool(id, {action: 'move'});
  await present(rig, id);
  await until(() => judge.asked.length === 1);

  assert.deepEqual(
    (await view(id)).evidence!.proof.map(p => p.path),
    ['check.md'],
  );

  assert.match(judge.asked[0]!.question.proof, /Nested proof v1\./);

  // Replacing the proof in the nested project folder invalidates approval.
  write(`apps/web/.n8n-werk/pages/${id}/proof/check.md`, 'Nested proof v2.');
  await assert.rejects(() => rig.decide(id, MOVE_ON), /proof\/check\.md/);
});

test('proof in a non-git project folder is captured, read by the evaluator, and checked on approval', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'flow-evidence-nogit-')));
  const rig = await Rig.open();
  const judge = new Judge();
  rig.repo = undefined;
  rig.projectDir = dir;
  rig.evaluate = judge.evaluate;
  await rig.ctx.flows.configure({
    workspaceId: 'p1',
    evaluator: {enabled: true, dailyLimit: 20},
  });

  t.after(() => {
    rig.close();
    rmSync(dir, {recursive: true, force: true});
  });

  const writeProof = (id: string, name: string, text: string) => {
    const file = join(dir, `.n8n-werk/pages/${id}/proof/${name}`);
    mkdirSync(join(file, '..'), {recursive: true});
    writeFileSync(file, text);
  };

  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  writeProof(id, 'notes.md', 'Non-git proof v1.');
  await rig.tool(id, {action: 'move'});
  await present(rig, id);
  await until(() => judge.asked.length === 1);

  const v = await rig.ctx.flows.view(rig.item(id).id);
  assert.deepEqual(
    v.evidence!.proof.map(p => p.path),
    ['notes.md'],
  );

  assert.match(judge.asked[0]!.question.proof, /Non-git proof v1\./);

  // Replacing the proof without git still invalidates approval.
  writeProof(id, 'notes.md', 'Non-git proof v2.');
  await assert.rejects(() => rig.decide(id, MOVE_ON), /proof\/notes\.md/);
});

const checkBuild = (ctx: Awaited<ReturnType<typeof open>>) => {
  const {project} = ctx.rig;
  project.board = {
    ...project.board,
    stages: project.board.stages.map((s: {id: string}) =>
      s.id === 'build' ? {...s, checks: ['pnpm test']} : s,
    ),
  };
};

test('checks run again after a review only when the agent changed something', async t => {
  const ctx = await open(t);
  const {rig, write, git} = ctx;
  checkBuild(ctx);
  const bot = rig.addReviewer('Build Reviewer', 'build');

  const reviewed = async (title: string) => {
    const before = rig.checked.length;
    const id = await rig.card(title);
    await rig.tool(id, {action: 'move'});
    await rig.finish(id);
    write('export.ts', `${title}\n`);
    await rig.finish(id);
    await until(() => rig.isRunning(bot.threadId), 'the review');
    assert.equal(rig.checked.length, before + 1);
    await rig.review(bot, id, 'changes', 'Name it better.');

    return id;
  };

  // Committing what passed leaves the files as they were.
  const same = await reviewed('Same');
  git('add', '.');
  git('commit', '-qm', 'Same');
  await rig.tool(same, {action: 'move'});
  assert.equal(rig.board(same).stageId, 'proof');
  assert.equal(rig.checked.length, 1);
  await rig.finish(same);

  const changed = await reviewed('Changed');
  write('export.ts', 'a better name\n');
  const res = await rig.tool(changed, {action: 'move'});
  assert.match(res.output, /Not moved yet/);
  await rig.finish(changed);
  await until(() => rig.board(changed).stageId === 'proof', 'the move');
  assert.equal(rig.checked.length, 3);
});

test('edits made while a slow check runs are checked too, also when the agent finished them first', async t => {
  const ctx = await open(t);
  const {rig, write} = ctx;
  checkBuild(ctx);
  const running: (() => void)[] = [];
  rig.check = command =>
    new Promise(resolve =>
      running.push(() => resolve({command, ok: true, exitCode: 0, ms: 1})),
    );

  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await until(() => running.length === 1, 'the check');

  // The user asks for one more thing, and the agent does it before the check is through.
  rig.say(id, 'Rename it as well.');
  await settle();
  write('export.ts', 'renamed\n');
  await rig.finish(id);
  running[0]!();
  await until(() => running.length === 2, 'the check on what changed');
  assert.equal(rig.board(id).stageId, 'build');
  running[1]!();
  await until(() => rig.board(id).stageId === 'proof', 'the move');
});

test('later steps know what passed on these files, and stop counting it once they change', async t => {
  const ctx = await open(t);
  const {rig, write, git, view} = ctx;
  checkBuild(ctx);
  const auditor = rig.addReviewer('Proof Auditor', 'proof');
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  write('export.ts', 'fixed\n');
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await until(() => rig.board(id).stageId === 'proof', 'the move');
  git('add', '.');
  git('commit', '-qm', 'Fix it');
  await rig.finish(id);
  await until(() => rig.isRunning(auditor.threadId), 'the review');
  assert.match(
    rig.turnsOf(auditor.threadId)[0]!.text,
    /already ran `pnpm test` on the files as they are now/,
  );

  await rig.review(auditor, id);
  await rig.tool(id, {action: 'move'});
  await present(rig, id);
  assert.deepEqual((await view(id)).evidence!.checks, ['pnpm test']);

  write('export.ts', 'changed again\n');
  await assert.rejects(() => rig.decide(id, MOVE_ON), /changed since/);
  assert.equal((await view(id)).evidence!.checks, undefined);
});

test('what a check writes itself does not make it run forever, or count as a later change', async t => {
  const ctx = await open(t);
  const {rig, write, view} = ctx;
  const {project} = rig;
  project.board = {
    ...project.board,
    stages: project.board.stages.map((s: {id: string}) =>
      s.id === 'proof' ? {...s, checks: ['pnpm test']} : s,
    ),
  };

  rig.check = async command => {
    write('report.txt', String(Math.random()));

    return {command, ok: true, exitCode: 0, ms: 1};
  };

  const id = await atGateWithChecks(rig);
  assert.equal(rig.checked.length, 1);
  assert.deepEqual((await view(id)).evidence!.checks, ['pnpm test']);
  assert.ok(!(await view(id)).evidence!.missing.some(m => /checks/.test(m)));

  // Someone edits the files while the question is open.
  write('export.ts', 'edited\n');
  await assert.rejects(() => rig.decide(id, MOVE_ON), /changed since/);
  assert.ok(
    (await view(id)).evidence!.missing.includes(
      'The files changed after the checks ran.',
    ),
  );
});

test('something that keeps writing in the folder does not keep the checks going', async t => {
  const ctx = await open(t);
  const {rig, write, view} = ctx;
  const {project} = rig;
  project.board = {
    ...project.board,
    stages: project.board.stages.map((s: {id: string}) =>
      s.id === 'proof' ? {...s, checks: ['pnpm test']} : s,
    ),
  };

  const timer = setInterval(() => write('dev.log.txt', `${Date.now()}`), 1);
  t.after(() => clearInterval(timer));
  const id = await atGateWithChecks(rig);
  assert.equal(rig.checked.length, 1);
  assert.ok(
    (await view(id)).evidence!.missing.includes(
      'The files changed after the checks ran.',
    ),
  );
});

async function atGateWithChecks(rig: Rig): Promise<string> {
  const id = await rig.card();
  await rig.move(id, 'proof');
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await until(() => rig.item(id).request?.evidenceId, 'the evidence');

  return id;
}

test('the evaluator knows what the user said before, and never what they answer now', async t => {
  const ctx = await open(t, {evaluator: true});
  const {rig, judge} = ctx;
  const id = await atGate(ctx);
  await until(() => judge.asked.length === 1);
  assert.equal(judge.asked[0]!.question.notes, '');
  await rig.decide(id, MORE, {reason: 'Try it in UTC.'});
  await rig.tool(id, {action: 'move'});
  await present(rig, id);
  await until(() => judge.asked.length === 2);
  assert.equal(judge.asked[1]!.question.notes, '- At Proof: Try it in UTC.');
});
