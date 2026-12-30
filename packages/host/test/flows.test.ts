import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';

import {DEFAULT_BOARD_STAGES} from '@n8n-werk/protocol/host-api/board';

import {boardService} from '../src/board/board-service.ts';
import {FileEntryLog} from '../src/data/file-documents.ts';
import {
  checkFlow,
  type EngineClock,
  flowFromStages,
  MAX_AGENT_ATTEMPTS,
  MAX_CHECK_ROUNDS,
  startItem,
} from '../src/flows/engine.ts';
import {FlowStore} from '../src/flows/store.ts';
import {Rig, settle} from './flow-rig.ts';

async function open(
  t: TestContext,
  opts?: Parameters<typeof Rig.open>[0],
): Promise<Rig> {
  const rig = await Rig.open(opts);
  t.after(() => rig.close());

  return rig;
}

test('the board preset becomes a flow that can always finish', () => {
  const flow = flowFromStages(DEFAULT_BOARD_STAGES, 3);
  assert.equal(flow.version, 3);
  assert.deepEqual(flow.stages.find(s => s.id === 'proof')!.transitions, [
    {outcome: 'continue', to: 'prepare-pr', decidedBy: 'person'},
    {outcome: 'send-back', to: 'build', decidedBy: 'worker'},
    {outcome: 'send-back', to: 'prepare', decidedBy: 'worker'},
    {outcome: 'more-evidence', to: 'proof', decidedBy: 'person'},
  ]);

  assert.deepEqual(flow.stages.at(-1)!.transitions[0], {
    outcome: 'continue',
    to: null,
    decidedBy: 'worker',
  });
});

test('a flow with a missing destination, a trap or no limit is refused', () => {
  const stage = {id: 'a', name: 'A', prompt: '', maxAttempts: 5};
  const on = (to: string | null) => [
    {outcome: 'continue' as const, to, decidedBy: 'worker' as const},
  ];

  assert.throws(
    () => checkFlow({version: 1, stages: [{...stage, transitions: on('b')}]}),
    /isn't there/,
  );

  assert.throws(
    () => checkFlow({version: 1, stages: [{...stage, transitions: on('a')}]}),
    /can never finish/,
  );

  assert.throws(
    () =>
      checkFlow({
        version: 1,
        stages: [{...stage, maxAttempts: Infinity, transitions: on(null)}],
      }),
    /limit/,
  );
});

/** Plays the same work through the board, with the person's buttons doing what they do in each. */
async function playThrough(t: TestContext, flow: boolean) {
  const rig = await open(t, {flow});
  const {ctx} = rig;
  const legacy = boardService(ctx);
  const bot = rig.addReviewer('Prepare Challenger', 'prepare');
  const id = await rig.card('Fix export', 'It drops events.');
  const seen: unknown[] = [];

  const look = (step: string) => {
    const {flow: _tracked, updatedAt: _at, ...board} = rig.board(id);
    seen.push({step, board});
  };

  look('sent');
  await rig.finish(id);
  // The board's own check runs before the session has stopped (see below), so the test plays that part for it.
  if (!flow) await legacy.onTurnFinished(id);
  await settle();
  look('bots asked');
  seen.push(await rig.tool(id, {action: 'move'}));
  rig.feedback(bot, id, 'You missed the leap year.');
  await rig.finish(bot.threadId);
  look('bots checked in');
  seen.push(await rig.tool(id, {action: 'move'}));
  look('build');
  await rig.finish(id);
  seen.push(await rig.tool(id, {action: 'move', stage: 'Proof'}));
  await rig.finish(id);
  look('proof');

  const back = 'The UTC case is missing.';
  if (flow) await rig.move(id, 'build', back);
  else
    await legacy.moveBoardCard({
      threadId: id,
      toStageId: 'build',
      reason: back,
      force: true,
    });

  await settle();
  look('sent back');
  await rig.finish(id);
  seen.push(await rig.tool(id, {action: 'move'}));
  await rig.finish(id);
  seen.push(await rig.tool(id, {action: 'move'}));
  look('waiting');
  await rig.finish(id);
  if (flow) await rig.decide(id, 'continue:prepare-pr');
  else await legacy.approveBoardCard({threadId: id});
  await settle();
  look('approved');
  seen.push(await rig.tool(id, {action: 'move'}));
  look('done');

  // The bot's id is made up anew each time.
  const plain = <T>(value: T): T =>
    JSON.parse(JSON.stringify(value).replaceAll(bot.id, 'bot'));

  return plain({
    seen,
    turns: rig.turns.map(turn => {
      const intent: any = {...turn.intent};
      delete intent.flow;
      delete intent.attemptIds;
      delete intent.triggerId;

      // What a flow asks of its reviewers on top: an answer it can hold them to.
      const text = turn.text
        .replace(/\n\nBefore you end this turn.*/, '')
        // And of an agent that needs approval: what it is for, which the next stage then gets.
        .replace(/\n\nMoving on from .* for_approval, in full\./, '')
        .replace(/\[Approved by the user\][^]*approve it again\.\n\n/, '');

      return {...turn, text, intent};
    }),
    events: rig.emitted.map(({at: _at, botIds: _bots, ...event}) => {
      const {attempt: _attempt, ...fields} = event.fields;
      const {ask: _ask, ...rest} = event;

      return {...rest, fields};
    }),
  });
}

test('a tracked card goes through the board exactly as an untracked one does', async t => {
  const [legacy, flow] = [
    await playThrough(t, false),
    await playThrough(t, true),
  ];

  assert.deepEqual(flow.seen, legacy.seen);
  // Only a tracked card's agent is told that the card is its own to move.
  const OWN = /\n\nNobody else moves this card on\. .+$/;
  assert.deepEqual(
    flow.turns.map(turn => ({...turn, text: turn.text.replace(OWN, '')})),
    legacy.turns,
  );

  assert.deepEqual(flow.events, legacy.events);
  assert.ok(flow.turns.length > 7);
});

test('projects that did not opt in, and cards already on the board, stay on the old path', async t => {
  const rig = await open(t, {flow: false});
  const old = await rig.card('Old');
  assert.equal(rig.board(old).flow, undefined);
  await rig.ctx.flows.configure({workspaceId: 'p1', enabled: true});
  const fresh = await rig.card('New');
  assert.ok(rig.board(fresh).flow);
  await rig.tool(old, {action: 'move'});
  assert.equal(rig.board(old).stageId, 'build');
  assert.equal(rig.board(old).flow, undefined);

  // Turned off again, what's tracked stays tracked and new cards don't.
  await rig.ctx.flows.configure({workspaceId: 'p1', enabled: false});
  assert.ok(rig.board(fresh).flow);
  assert.equal(rig.board(await rig.card('Later')).flow, undefined);
  assert.deepEqual(await rig.storage.logs.streams('flows/'), [
    `flows/${rig.item(fresh).id}.jsonl`,
  ]);
});

test('a card has one authority: the old commands and other agents cannot move it', async t => {
  const rig = await open(t);
  const svc = boardService(rig.ctx);
  const id = await rig.card();
  const other = await rig.card('Another');
  const before = rig.item(id);

  await assert.rejects(
    svc.moveBoardCard({threadId: id, toStageId: 'prepare-pr', force: true}),
    /tracked by a flow/,
  );

  await assert.rejects(
    svc.approveBoardCard({threadId: id}),
    /tracked by a flow/,
  );

  await assert.rejects(
    svc.sendToBoard({threadId: id, stageId: 'proof'}),
    /tracked by a flow/,
  );

  for (const [from, input, why] of [
    [other, {action: 'move', thread_id: id}, /Only the thread doing this work/],
    [id, {action: 'move', stage: 'Prepare PR'}, /can only move on to Build/],
    [id, {action: 'remove'}, /Only the user can take this card off/],
  ] as const) {
    const res = await rig.tool(from, input);
    assert.equal(res.ok, false);
    assert.match(res.output, why);
  }

  assert.equal(rig.item(id), before);
});

test('a person sends work back, then the old reviewer reports success: nothing advances', async t => {
  const rig = await open(t);
  const reviewer = rig.addReviewer('Build Reviewer', 'build');
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.finish(id);
  const first = rig.item(id).attempt;
  assert.equal(first.review?.phase, 'waiting');
  assert.ok(rig.isRunning(reviewer.threadId));

  // Back to Prepare and forward again: the same stage and the same bot, but another attempt.
  await rig.move(id, 'prepare', 'Wrong cause.');
  await rig.finish(id);
  await rig.tool(id, {action: 'move'}).catch(() => {});
  if (rig.item(id).stageId !== 'build') await rig.move(id, 'build');
  const second = rig.item(id).attempt;
  assert.notEqual(second.id, first.id);
  assert.equal(second.number, 2);

  const revision = rig.item(id).revision;
  await rig.review(reviewer, id);
  assert.equal(rig.item(id).attempt.id, second.id);
  assert.equal(rig.item(id).revision, revision);
  assert.equal(rig.item(id).attempt.review, undefined);

  const kept = rig.record(id).attempts.find(a => a.id === first.id)!;
  assert.deepEqual(
    kept.lateReviews?.map(r => r.name),
    ['Build Reviewer'],
  );

  // Only the first attempt was reviewed, so the second still can't move on.
  if (rig.isRunning(id)) {
    const res = await rig.tool(id, {action: 'move'});
    assert.equal(res.ok, false);
  }

  assert.equal(rig.item(id).stageId, 'build');
});

test('a turn that was running when the card moved cannot report on the new attempt', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  assert.equal(rig.item(id).stageId, 'build');

  // The agent is still building when the person sends the card back.
  await rig.move(id, 'prepare', 'Start over.');
  const res = await rig.tool(id, {action: 'move'});
  assert.equal(res.ok, false);
  assert.match(res.output, /earlier attempt/);
  assert.equal(rig.item(id).stageId, 'prepare');

  // Its instructions are next in line; once it has read them, its word counts again.
  await rig.finish(id);
  assert.match(rig.turnsOf(id).at(-1)!.text, /sent back from Build to Prepare/);
  assert.ok((await rig.tool(id, {action: 'move'})).ok);
});

test("messages of an attempt that's over are taken back before the agent reads them", async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.move(id, 'proof');
  await rig.move(id, 'prepare', 'Never mind.');
  await rig.finish(id);
  assert.deepEqual(
    rig.turnsOf(id).map(turn => (turn.intent as any).stageId),
    ['prepare', 'prepare'],
  );
});

test('two people approve at once: one decision, one next step', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.toGate(id);
  const {revision} = rig.item(id);
  const turns = rig.turnsOf(id).length;

  const results = await Promise.allSettled([
    rig.decide(id, 'continue:prepare-pr', {revision}),
    rig.decide(id, 'send-back:build', {revision}),
  ]);

  assert.deepEqual(
    results.map(r => r.status),
    ['fulfilled', 'rejected'],
  );

  assert.match(
    String((results[1] as PromiseRejectedResult).reason),
    /already answered/,
  );

  assert.equal(rig.item(id).stageId, 'prepare-pr');
  assert.equal(rig.turnsOf(id).length, turns + 1);
  assert.equal(rig.record(id).decisions.filter(d => d.requestId).length, 1);
});

test('a retry after a timeout gets the first answer, even after a restart', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.toGate(id);
  const item = rig.item(id);
  const input = {
    itemId: item.id,
    requestId: item.request!.id,
    expectedRevision: item.revision,
    choiceId: 'continue:prepare-pr',
    commandId: 'the-same-command',
  };

  const first = await rig.ctx.flows.decide(input);
  await settle();
  const turns = rig.turnsOf(id).length;
  assert.deepEqual(await rig.ctx.flows.decide(input), first);
  await rig.restart();
  assert.deepEqual(await rig.ctx.flows.decide(input), first);
  await settle();
  assert.equal(rig.turnsOf(id).length, turns);
});

test('a decision made on an older revision is refused', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.toGate(id);
  const {revision} = rig.item(id);
  await rig.ctx.flows.pause({itemId: rig.item(id).id, paused: true});
  await assert.rejects(
    rig.decide(id, 'continue:prepare-pr', {revision}),
    /changed since you looked/,
  );
});

test('the app stops after saving a move and before sending it: it goes out once', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.toGate(id);
  const turns = rig.turnsOf(id).length;
  rig.dead = true;
  await rig.decide(id, 'continue:prepare-pr');
  assert.equal(rig.turnsOf(id).length, turns);
  await rig.restart();
  assert.equal(rig.board(id).stageId, 'prepare-pr');
  assert.equal(rig.turnsOf(id).length, turns + 1);
  // It arrived this time, so the next start has nothing to do.
  await rig.restart();
  assert.equal(rig.turnsOf(id).length, turns + 1);
});

test('a move that could not be saved never happened', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.toGate(id);
  const before = {item: rig.item(id), board: structuredClone(rig.board(id))};
  const turns = rig.turns.length;
  const {logs} = rig.storage;
  const append = logs.append.bind(logs);

  logs.append = async () => {
    throw new Error('disk full');
  };

  await assert.rejects(rig.decide(id, 'continue:prepare-pr'), /disk full/);
  assert.equal(rig.item(id), before.item);
  assert.deepEqual(rig.board(id), before.board);
  assert.equal(rig.turns.length, turns);
  logs.append = append;
  await rig.decide(id, 'continue:prepare-pr');
  assert.equal(rig.item(id).stageId, 'prepare-pr');
});

test('a review lost in a restart is asked for again, only from the bots that did not answer', async t => {
  const rig = await open(t);
  const [a, b] = [
    rig.addReviewer('First', 'prepare'),
    rig.addReviewer('Second', 'prepare'),
  ];

  const id = await rig.card();
  await rig.finish(id);
  rig.feedback(a, id, 'Add a test.');
  await rig.finish(a.threadId);
  assert.deepEqual(rig.board(id).botReview.pendingBotIds, [b.id]);

  // The second bot's turn ended, but the app was gone before its answer was saved.
  rig.history.get(b.threadId)!.push({
    type: 'turn.finished',
    status: 'completed',
    seq: 99,
  } as any);

  await rig.restart();
  assert.equal(rig.turnsOf(a.threadId).length, 1);
  assert.equal(rig.turnsOf(b.threadId).length, 2);
  await rig.review(b, id);
  assert.match(rig.turnsOf(id).at(-1)!.text, /all stage bots have checked in/);
  // What the first one said was saved with its review, though the queue it waited in is gone.
  assert.match(rig.turnsOf(id).at(-1)!.text, /Add a test\./);
});

test("a reviewer's turn cut short is left to carry on, and its answer still counts", async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const id = await rig.card();
  await rig.finish(id);
  await rig.restart();
  assert.equal(rig.turnsOf(bot.threadId).length, 1);
  rig.ctx.queue.add(bot.threadId, {
    text: 'Continue.',
    attachments: [],
    intent: {kind: 'resume'},
  });

  await rig.review(bot, id);
  assert.equal(rig.board(id).botReview.phase, 'checked');
});

test('a review that failed or never came is not a review that passed', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const gone = rig.addReviewer('Leaver', 'prepare');
  const id = await rig.card();
  await rig.finish(id);
  await rig.finish(bot.threadId, 'failed');
  assert.equal(rig.board(id).botReview.phase, 'waiting');
  assert.match(
    rig.board(id).flow.problem,
    /Reviewer has no answer: it ran into an error/,
  );

  rig.say(id, 'Go on.');
  const res = await rig.tool(id, {action: 'move'});
  assert.equal(res.ok, false);
  assert.match(res.output, /still checking in/);
  await rig.finish(id);

  // Asked again, it does its job; the bot that was deleted is on record as gone, not as having agreed.
  rig.ctx.bots.delete(gone.id);
  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  assert.equal(rig.board(id).flow.problem, undefined);
  assert.equal(rig.turnsOf(bot.threadId).length, 2);
  await rig.review(bot, id);
  const review = rig.item(id).attempt.review!;
  assert.equal(review.phase, 'checked');
  assert.deepEqual(
    review.reviewers.map(r => [r.name, r.status]),
    [
      ['Reviewer', 'checked'],
      ['Leaver', 'removed'],
    ],
  );
});

test('the only reviewer failing leaves the review open: the agent is not told to go on', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const id = await rig.card();
  await rig.finish(id);
  await rig.finish(bot.threadId, 'failed');
  assert.equal(rig.board(id).botReview.phase, 'waiting');
  assert.equal(rig.turnsOf(id).length, 1);
  const res = await rig.tool(id, {action: 'move'});
  assert.equal(res.ok, false);
  assert.equal(rig.board(id).stageId, 'prepare');
});

test('a turn that cannot start says so on the card, and goes out on retry', async t => {
  const rig = await open(t);
  rig.startError = 'No key for this model.';
  const id = await rig.card();
  assert.equal(
    rig.board(id).flow.problem,
    "Couldn't start Prepare: No key for this model.",
  );

  assert.equal(rig.turns.length, 0);
  rig.startError = undefined;
  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  assert.equal(rig.board(id).flow.problem, undefined);
  assert.equal(rig.turnsOf(id).length, 1);
});

test('editing the board mid-run keeps the version work started with, but a new gate applies at once', async t => {
  const rig = await open(t);
  const svc = boardService(rig.ctx);
  const id = await rig.card();
  const edit = (change: (s: any) => any) =>
    svc.updateBoardConfig({
      workspaceId: 'p1',
      board: {stages: rig.project.board.stages.map(change)},
    });

  edit(s => ({
    ...s,
    prompt: s.id === 'build' ? 'A new prompt.' : s.prompt,
    gate: s.id === 'prepare' ? 'you' : 'auto',
  }));

  assert.equal(rig.project.board.flow.version, 2);
  assert.equal(rig.item(id).flow.version, 1);

  // Stricter now: Prepare waits for a person although it didn't when the card started.
  await rig.tool(id, {action: 'move'});
  assert.equal(rig.board(id).status, 'waiting');
  await rig.finish(id);
  await rig.decide(id, 'continue:build');
  assert.doesNotMatch(rig.turnsOf(id).at(-1)!.text, /A new prompt/);

  // More lenient now: Proof still waits, as it did when the card started.
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  assert.equal(rig.board(id).stageId, 'proof');
  assert.equal(rig.board(id).status, 'waiting');

  const fresh = await rig.card('Fresh');
  assert.equal(rig.item(fresh).flow.version, 2);
});

for (const scope of ['item', 'project'] as const)
  test(`nothing new starts while the ${scope} is paused, across a restart, until it goes on`, async t => {
    const rig = await open(t);
    const id = await rig.card();
    const pause = (paused: boolean) =>
      scope === 'item'
        ? rig.ctx.flows.pause({itemId: rig.item(id).id, paused})
        : rig.ctx.flows.configure({workspaceId: 'p1', paused});

    await pause(true);
    // The turn under way carries on and its result counts; what it leads to waits.
    assert.ok((await rig.tool(id, {action: 'move'})).ok);
    await rig.finish(id);
    assert.equal(rig.board(id).stageId, 'build');
    assert.equal(rig.turnsOf(id).length, 1);
    await rig.restart();
    assert.equal(rig.turnsOf(id).length, 1);
    await pause(false);
    await settle();
    assert.equal(rig.turnsOf(id).length, 2);
    assert.match(rig.turnsOf(id).at(-1)!.text, /moved to Build/);
  });

test('agents that keep sending work back have to ask a person in the end', async t => {
  const rig = await open(t);
  const id = await rig.card();

  for (let i = 1; i < MAX_AGENT_ATTEMPTS; i++) {
    await rig.tool(id, {action: 'move'});
    await rig.finish(id);
    await rig.tool(id, {action: 'send_back', reason: 'Not there yet.'});
    await rig.finish(id);
  }

  assert.equal(rig.item(id).attempt.number, MAX_AGENT_ATTEMPTS);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.tool(id, {action: 'send_back', reason: 'Once more.'});
  assert.equal(rig.board(id).status, 'waiting');
  assert.equal(rig.board(id).flow.request.kind, 'limit');
  await rig.finish(id);
  await rig.decide(id, 'send-back:prepare', {reason: 'One last time.'});
  assert.equal(rig.item(id).attempt.number, MAX_AGENT_ATTEMPTS + 1);
});

test('asking for more evidence keeps the card where it is, with a new attempt', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.toGate(id);
  await rig.decide(id, 'more-evidence:proof', {
    reason: 'Show it in another timezone.',
  });

  assert.equal(rig.board(id).stageId, 'proof');
  assert.equal(rig.item(id).attempt.number, 2);
  assert.match(
    rig.turnsOf(id).at(-1)!.text,
    /more evidence needed in Proof\]\nWhat's missing: Show it in another timezone\./,
  );
});

test('a person can send finished work back; its agent cannot', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.toGate(id);
  await rig.decide(id, 'continue:prepare-pr');
  await rig.tool(id, {action: 'move'});
  assert.equal(rig.board(id).status, 'done');
  const res = await rig.tool(id, {action: 'send_back'});
  assert.equal(res.ok, false);
  assert.match(res.output, /finished/);
  await rig.finish(id);
  const last = rig.item(id).attempt;
  await rig.move(id, 'build', 'It broke in production.');
  assert.equal(rig.board(id).status, 'sent-back');
  assert.deepEqual(
    rig.record(id).attempts.filter(a => a.id === last.id),
    [last],
  );

  assert.match(rig.turnsOf(id).at(-1)!.text, /It broke in production/);
});

test('taking a card off the board, or deleting the board or the thread, closes the item and keeps its history', async t => {
  const rig = await open(t);
  const [a, b, c] = [
    await rig.card('A'),
    await rig.card('B'),
    await rig.card('C'),
  ];

  const items = [a, b, c].map(id => rig.item(id).id);
  await boardService(rig.ctx).removeFromBoard({threadId: a});
  rig.threads.delete(b);
  rig.ctx.flows.threadDeleted(b);
  boardService(rig.ctx).deleteBoard({workspaceId: 'p1'});
  await rig.ctx.flows.cancelWorkspace('p1');
  await settle();
  await rig.restart();

  for (const id of items) {
    const {item, attempts} = rig.ctx.flows.record(id)!;
    assert.equal(item.status, 'cancelled');
    assert.equal(attempts.length, 1);
  }

  assert.equal(rig.board(a), undefined);
  assert.equal(rig.board(c), undefined);
});

test('an item another computer runs is shown but never acted on', async t => {
  const rig = await open(t);
  rig.dead = true;
  const id = await rig.card();
  const stream = `flows/${rig.item(id).id}.jsonl`;
  const entries = await rig.storage.logs.read<any>(stream);
  await rig.storage.logs.replace(
    stream,
    entries.map(e => ({...e, item: {...e.item, hostId: 'elsewhere'}})),
  );

  await rig.restart();
  assert.equal(rig.board(id).stageId, 'prepare');
  assert.equal(rig.turns.length, 0);
  await assert.rejects(rig.move(id, 'build'), /runs on another computer/);
  await rig.ctx.flows.cancelWorkspace('p1');
  assert.equal(rig.item(id).status, 'working');
});

test('a log cut short by a crash loses only the cut line, and what is saved next survives', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'flows-'));
  let n = 0;
  const clock: EngineClock = {id: () => `id-${++n}`, now: () => ++n};
  const change = startItem(
    {
      workspaceId: 'p1',
      threadId: 't1',
      hostId: 'h1',
      title: 'Fix',
      flow: flowFromStages(DEFAULT_BOARD_STAGES, 1),
      stageId: 'prepare',
    },
    clock,
  );

  const store = new FlowStore(new FileEntryLog(dir));
  await store.open();
  await store.commit(change);
  await store.commit({item: {...change.item, revision: 2}});
  const file = join(dir, 'flows', `${change.item.id}.jsonl`);
  const text = readFileSync(file, 'utf8');
  writeFileSync(file, text.slice(0, -40));

  const again = new FlowStore(new FileEntryLog(dir));
  await again.open();
  assert.equal(again.get(change.item.id)!.item.revision, 1);
  await again.commit({item: {...change.item, revision: 2, title: 'Saved'}});
  await again.commit({item: {...change.item, revision: 3, title: 'Saved'}});

  const last = new FlowStore(new FileEntryLog(dir));
  await last.open();
  assert.equal(last.get(change.item.id)!.item.revision, 3);
});

test('the app stops after the agent finished and before the review was asked for: it is asked on the next start', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const id = await rig.card();
  rig.finishAndDie(id);
  await rig.restart();
  assert.equal(rig.board(id).botReview.phase, 'waiting');
  assert.equal(rig.turnsOf(bot.threadId).length, 1);
  await rig.restart();
  assert.equal(rig.turnsOf(bot.threadId).length, 1);
});

test("retrying another computer's card changes nothing", async t => {
  const rig = await open(t);
  rig.dead = true;
  const id = await rig.card();
  const stream = `flows/${rig.item(id).id}.jsonl`;
  const entries = await rig.storage.logs.read<any>(stream);
  await rig.storage.logs.replace(
    stream,
    entries.map(e => ({...e, item: {...e.item, hostId: 'elsewhere'}})),
  );

  await rig.restart();
  const before = await rig.storage.logs.read(stream);
  await assert.rejects(
    rig.ctx.flows.retry({itemId: rig.item(id).id}),
    /runs on another computer/,
  );

  assert.deepEqual(await rig.storage.logs.read(stream), before);
});

test('a card that closed just before the app stopped is put right on the next start', async t => {
  const rig = await open(t);
  const [done, gone] = [await rig.card('Done'), await rig.card('Gone')];
  await rig.toGate(done);
  await rig.decide(done, 'continue:prepare-pr');
  const stale = [done, gone].map(id => structuredClone(rig.board(id)));
  await rig.tool(done, {action: 'move'});
  await rig.ctx.flows.cancel(rig.item(gone).id);
  // As the board was before the last save, which never happened.
  rig.threads.get(done).board = stale[0];
  rig.threads.get(gone).board = stale[1];
  await rig.restart();
  assert.equal(rig.board(done).status, 'done');
  assert.equal(rig.board(gone), undefined);
});

test('a start that changes nothing leaves threads as they were', async t => {
  const rig = await open(t);
  const id = await rig.card();
  const {board} = rig.threads.get(id);
  await rig.restart();
  assert.equal(rig.threads.get(id).board, board);
});

test('a reviewer asked twice before a restart is asked once after it', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const id = await rig.card();
  await rig.finish(id);
  await rig.finish(bot.threadId, 'failed');
  rig.dead = true;
  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  assert.equal(rig.turnsOf(bot.threadId).length, 1);
  await rig.restart();
  assert.equal(rig.turnsOf(bot.threadId).length, 2);
  await rig.review(bot, id);
  assert.equal(rig.turnsOf(bot.threadId).length, 2);
  assert.equal(rig.board(id).botReview.phase, 'checked');
});

for (const scope of ['item', 'project'] as const)
  test(`pausing the ${scope} also holds back what was already waiting in the thread`, async t => {
    const rig = await open(t);
    const id = await rig.card();
    const pause = (paused: boolean) =>
      scope === 'item'
        ? rig.ctx.flows.pause({itemId: rig.item(id).id, paused})
        : rig.ctx.flows.configure({workspaceId: 'p1', paused});

    await rig.tool(id, {action: 'move'});
    rig.say(id, 'And a question of mine.');
    await pause(true);
    await rig.finish(id);
    // The user's own message still goes out; the card's doesn't.
    assert.equal(rig.turnsOf(id).at(-1)!.text, 'And a question of mine.');
    await rig.finish(id);
    assert.equal(rig.turnsOf(id).length, 2);
    await pause(false);
    await settle();
    assert.match(rig.turnsOf(id).at(-1)!.text, /moved to Build/);
    assert.equal(rig.turnsOf(id).length, 3);
  });

test("feedback on an attempt that's over never reaches the next one", async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Build Reviewer', 'build');
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.finish(id);
  const first = rig.item(id).attempt.id;
  rig.feedback(bot, id, 'About the first build.');
  await rig.move(id, 'prepare', 'Wrong cause.');
  await rig.finish(id);
  await rig.move(id, 'build');
  await rig.finish(id);
  // The bot is still on the first build when the second one asks for its review.
  await rig.finish(bot.threadId);
  assert.equal(rig.board(id).botReview.phase, 'waiting');
  rig.feedback(bot, id, 'About the second build.');
  await rig.finish(bot.threadId);
  const {review} = rig.item(id).attempt;
  assert.equal(review!.reviewers[0]!.feedback, 'About the second build.');
  assert.doesNotMatch(
    rig
      .turnsOf(id)
      .map(turn => turn.text)
      .join(),
    /About the first build/,
  );

  assert.equal(
    rig.record(id).attempts.find(a => a.id === first)!.lateReviews![0]!
      .feedback,
    'About the first build.',
  );
});

test('a command for a card that was taken off cannot bring it back or replace its successor', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.toGate(id);
  await rig.decide(id, 'continue:prepare-pr');
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  const old = rig.item(id);
  const svc = boardService(rig.ctx);
  const move = (commandId: string) =>
    rig.ctx.flows.move({
      itemId: old.id,
      expectedRevision: old.revision,
      toStageId: 'build',
      commandId,
    });

  await svc.removeFromBoard({threadId: id});
  await assert.rejects(move('late-one'), /isn't on the board anymore/);
  assert.equal(rig.board(id), undefined);
  await svc.sendToBoard({threadId: id});
  await settle();
  const next = rig.item(id).id;
  assert.notEqual(next, old.id);
  await assert.rejects(move('late-two'), /isn't on the board anymore/);
  assert.equal(rig.item(id).id, next);
});

test('sending a thread to the board twice at once starts one item', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await boardService(rig.ctx).removeFromBoard({threadId: id});
  await rig.finish(id);
  const turns = rig.turnsOf(id).length;
  const sends = await Promise.allSettled(
    [1, 2].map(() => boardService(rig.ctx).sendToBoard({threadId: id})),
  );

  await settle();
  assert.deepEqual(
    sends.map(s => s.status),
    ['fulfilled', 'rejected'],
  );

  assert.equal(rig.turnsOf(id).length, turns + 1);
});

test('a move that finishes the work says so, the first time and on a retry', async t => {
  const stages = [
    ...DEFAULT_BOARD_STAGES.slice(0, 1),
    {id: 'end', name: 'End', prompt: '', gate: 'auto' as const},
  ];

  const rig = await open(t, {board: {stages}});
  const id = await rig.card();
  const {id: itemId, revision} = rig.item(id);
  const input = {
    itemId,
    expectedRevision: revision,
    toStageId: 'end',
    commandId: 'finish-it',
  };

  const first = await rig.ctx.flows.move(input);
  assert.equal(first.status, 'done');
  assert.equal(rig.board(id).status, 'done');
  assert.deepEqual(await rig.ctx.flows.move(input), first);
});

test('a reviewer at work during a pause is still accounted for after a stop', async t => {
  const rig = await open(t);
  const [a, b] = [
    rig.addReviewer('First', 'prepare'),
    rig.addReviewer('Second', 'prepare'),
  ];

  // The second bot is busy with something else, so its question waits in its queue.
  rig.say(b.threadId, 'Something else.');
  const id = await rig.card();
  await rig.finish(id);
  await rig.ctx.flows.pause({itemId: rig.item(id).id, paused: true});
  await rig.finish(b.threadId);
  assert.equal(rig.turnsOf(b.threadId).length, 1);
  await rig.ctx.flows.pause({itemId: rig.item(id).id, paused: false});
  await settle();
  assert.equal(rig.turnsOf(b.threadId).length, 2);
  assert.equal(rig.turnsOf(a.threadId).length, 1);

  // The first one finishes, and the app stops before its answer is saved.
  rig.finishAndDie(a.threadId);
  await rig.restart();
  assert.equal(rig.turnsOf(a.threadId).length, 2);
  await rig.review(a, id);
  assert.deepEqual(rig.board(id).botReview.pendingBotIds, [b.id]);
});

test('one turn about two attempts at a card gives its feedback to the one under way', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Build Reviewer', 'build');
  rig.say(bot.threadId, 'Something else.');
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.finish(id);
  const first = rig.item(id).attempt.id;
  await rig.move(id, 'prepare');
  await rig.move(id, 'build');
  await rig.finish(id);
  await rig.finish(id);
  const second = rig.item(id).attempt.id;

  // As a trigger that gathers sends them: both questions in one message.
  for (const m of rig.ctx.queue.list(bot.threadId))
    rig.ctx.queue.remove(bot.threadId, m.id);
  rig.ctx.queue.add(bot.threadId, {
    text: 'Review these.',
    attachments: [],
    intent: {
      kind: 'trigger',
      triggerId: 't',
      event: 'board.stage.finished',
      summary: 'Two',
      attemptIds: [first, second],
    },
  });

  await rig.finish(bot.threadId);
  rig.feedback(bot, id, 'Handle the empty list.');
  await rig.finish(bot.threadId);
  assert.equal(
    rig.item(id).attempt.review!.reviewers[0]!.feedback,
    'Handle the empty list.',
  );

  assert.match(rig.turnsOf(id).at(-1)!.text, /Handle the empty list/);
});

test('a message saved just before the app stopped is not sent a second time', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  rig.dieBeforeStart = true;
  await rig.finish(id);
  assert.equal(rig.turnsOf(id).length, 1);
  await rig.restart();
  assert.equal(rig.turnsOf(id).length, 2);
  assert.match(rig.turnsOf(id).at(-1)!.text, /moved to Build/);
});

test('a review question saved just before the app stopped is not asked a second time', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const id = await rig.card();
  rig.dieBeforeStart = true;
  await rig.finish(id);
  assert.equal(rig.turnsOf(bot.threadId).length, 0);
  await rig.restart();
  assert.equal(rig.turnsOf(bot.threadId).length, 1);
  await rig.review(bot, id);
  assert.equal(rig.board(id).botReview.phase, 'checked');
});

test('a step waiting behind a running turn is still waiting, once, after a restart', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.restart();
  assert.equal(rig.ctx.queue.list(id).length, 1);
  await rig.finish(id);
  assert.equal(rig.turnsOf(id).length, 2);
  assert.match(rig.turnsOf(id).at(-1)!.text, /moved to Build/);
});

test('a reviewer cut off in the middle of a turn goes on with it, and is not asked again', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const first = await rig.card();
  await rig.finish(first);
  await rig.review(bot, first);
  const second = await rig.card();
  await rig.finish(second);
  assert.equal(rig.turnsOf(bot.threadId).length, 2);
  await rig.restart();
  assert.equal(rig.ctx.queue.list(bot.threadId).length, 0);
  assert.equal(rig.turnsOf(bot.threadId).length, 2);
  await rig.review(bot, second);
  assert.equal(rig.board(second).botReview.phase, 'checked');
});

test('a step that waited and then could not start goes out once on retry', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  rig.startError = 'No key for this model.';
  await rig.finish(id);
  assert.match(rig.board(id).flow.problem, /Couldn't start Build/);
  assert.equal(rig.turnsOf(id).length, 1);
  rig.startError = undefined;
  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  assert.equal(rig.board(id).flow.problem, undefined);
  assert.equal(rig.turnsOf(id).length, 2);
  assert.equal(rig.ctx.queue.list(id).length, 0);
});

test('a card moved before its agent heard about the task still tells it the task', async t => {
  const rig = await open(t);
  await rig.ctx.flows.configure({workspaceId: 'p1', paused: true});
  const id = await rig.card();
  assert.equal(rig.turnsOf(id).length, 0);
  const task = rig.item(id).objective!;
  await rig.move(id, 'build', 'Skip the research.');
  await rig.ctx.flows.configure({workspaceId: 'p1', paused: false});
  await settle();
  assert.equal(rig.turnsOf(id).length, 1);
  assert.ok(rig.turnsOf(id)[0]!.text.includes(task));

  // Told once: later steps don't repeat it.
  await rig.move(id, 'prepare', 'Do the research after all.');
  await rig.finish(id);
  assert.equal(rig.turnsOf(id).length, 2);
  assert.ok(!rig.turnsOf(id)[1]!.text.includes(task));
});

test('a review that comes in after its card was removed leaves the board alone', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const id = await rig.card();
  const old = rig.item(id).id;
  await rig.finish(id);
  assert.equal(rig.isRunning(bot.threadId), true);

  for (const stage of ['build', 'proof', 'prepare-pr']) {
    await rig.move(id, stage, 'By hand.');
    if (stage !== 'prepare-pr') await rig.finish(id);
  }

  await rig.finish(id);
  await rig.tool(id, {action: 'move'});
  assert.equal(rig.board(id).status, 'done');
  await rig.finish(id);
  await rig.ctx.flows.cancel(old);
  assert.equal(rig.threads.get(id).board, undefined);
  await boardService(rig.ctx).sendToBoard({threadId: id});
  const next = rig.board(id).flow.itemId;
  assert.notEqual(next, old);

  await rig.review(bot, id);
  assert.equal(rig.board(id).flow.itemId, next);
});

test('a reviewer that finds a gap but cannot say so has not passed the work', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const id = await rig.card();
  await rig.finish(id);

  // Its message to the card failed, and its turn ended well all the same.
  await rig.finish(bot.threadId);
  assert.equal(rig.board(id).botReview.phase, 'waiting');
  assert.equal(rig.turnsOf(id).length, 1);

  // It's asked for its answer once more, in words of its own.
  assert.equal(rig.turnsOf(bot.threadId).length, 2);
  assert.match(rig.turnsOf(bot.threadId)[1]!.text, /ended without your answer/);

  // Silent again, it hasn't reviewed anything, and the card says so instead of going on.
  await rig.finish(bot.threadId);
  assert.equal(rig.turnsOf(bot.threadId).length, 2);
  assert.equal((await rig.tool(id, {action: 'move'})).ok, false);
  assert.deepEqual(rig.now(id), {
    state: 'stopped',
    text: 'Reviewer has no answer: it ended without saying what it found.',
    canSkipReview: true,
    threadId: bot.threadId,
  });

  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  assert.equal(rig.now(id)!.state, 'reviewing');
  await rig.review(bot, id, 'changes', 'The empty list crashes.');
  assert.match(rig.turnsOf(id).at(-1)!.text, /The empty list crashes/);
  assert.equal(rig.item(id).attempt.review!.reviewers[0]!.verdict, 'changes');
});

test("a reviewer says in its answer what it found, and can't pass what it couldn't see", async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const id = await rig.card();
  const other = await rig.card('Another');
  await rig.finish(id);

  for (const [input, why] of [
    [{verdict: 'changes'}, /what has to change/],
    [{verdict: 'unable'}, /why you couldn't/],
    [{}, /Say your verdict/],
    [{verdict: 'pass', thread_id: other}, /weren't asked to review that card/],
  ] as const) {
    const res = await rig.tool(bot.threadId, {action: 'review', ...input});
    assert.equal(res.ok, false);
    assert.match(res.output, why);
  }

  // The agent can't review its own work.
  const own = await rig.tool(id, {action: 'review', verdict: 'pass'});
  assert.match(own.output, /Only a bot that reviews/);
  assert.equal(rig.board(id).botReview.phase, 'waiting');

  await rig.review(bot, id, 'unable', 'The branch is not on this computer.');
  assert.equal(rig.board(id).botReview.phase, 'waiting');
  assert.equal(
    rig.now(id)!.text,
    'Reviewer has no answer: The branch is not on this computer.',
  );

  assert.equal(rig.turnsOf(id).length, 1);
});

test('an answer stands, however the turn that gave it ends', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const id = await rig.card();
  await rig.finish(id);
  await rig.tool(bot.threadId, {action: 'review', verdict: 'pass'});
  await rig.finish(bot.threadId, 'cancelled');
  assert.equal(rig.board(id).botReview.phase, 'checked');
  assert.equal(rig.board(id).flow.problem, undefined);
  assert.match(rig.turnsOf(id).at(-1)!.text, /No stage bots raised any gaps/);
});

test('a person can go on without a reviewer that has no answer, and nobody calls that a pass', async t => {
  const rig = await open(t);
  const [good, bad] = [
    rig.addReviewer('Good', 'prepare'),
    rig.addReviewer('Bad', 'prepare'),
  ];

  const id = await rig.card();
  await rig.finish(id);
  await rig.finish(bad.threadId, 'cancelled');
  const skip = () =>
    rig.ctx.flows.skipReview({
      itemId: rig.item(id).id,
      expectedRevision: rig.item(id).revision,
    });

  // One is still at it, and is waited for.
  assert.equal(rig.now(id)!.state, 'reviewing');
  await skip();
  await settle();
  assert.equal(rig.board(id).botReview.phase, 'waiting');
  await rig.review(good, id);
  assert.equal(rig.board(id).botReview.phase, 'checked');
  assert.deepEqual(
    rig.item(id).attempt.review!.reviewers.map(r => [r.name, r.status]),
    [
      ['Good', 'checked'],
      ['Bad', 'skipped'],
    ],
  );

  const {text} = rig.turnsOf(id).at(-1)!;
  assert.match(text, /Bad did not review this work/);
  assert.doesNotMatch(text, /No stage bots raised any gaps/);
  assert.ok((await rig.tool(id, {action: 'move'})).ok);
  await assert.rejects(skip(), /reviewed already/);
});

test('stopping a reviewer does not hold up the cards behind it', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const ids = [
    await rig.card('One'),
    await rig.card('Two'),
    await rig.card('Three'),
  ] as const;

  for (const id of ids) await rig.finish(id);
  assert.equal(rig.now(ids[0])!.state, 'reviewing');
  assert.deepEqual(rig.now(ids[1]), {
    state: 'waiting',
    text: 'Reviewer is busy with something else first.',
    threadId: bot.threadId,
  });

  await rig.finish(bot.threadId, 'cancelled');
  assert.match(rig.now(ids[0])!.text!, /it was stopped/);
  assert.equal(rig.now(ids[1])!.state, 'reviewing');
  await rig.review(bot, ids[1]);
  await rig.review(bot, ids[2]);

  // Asked again, it looks at the one it was stopped on.
  await rig.ctx.flows.retry({itemId: rig.item(ids[0]).id});
  await settle();
  await rig.review(bot, ids[0]);
  for (const id of ids) assert.equal(rig.board(id).botReview.phase, 'checked');
});

for (const titles of [['One'], ['One', 'Two']])
  test(`quitting while a reviewer has ${titles.length} to look at leaves no card stuck after the start`, async t => {
    const rig = await open(t);
    const bot = rig.addReviewer('Reviewer', 'prepare');
    const ids: string[] = [];
    for (const title of titles) ids.push(await rig.card(title));
    for (const id of ids) await rig.finish(id);
    await rig.quit();
    assert.ok(rig.isRunning(bot.threadId));

    for (let i = 0; i < ids.length; i++) {
      const id = ids.find(x => rig.now(x)?.state === 'reviewing')!;
      await rig.review(bot, id);
    }

    for (const id of ids)
      assert.equal(rig.board(id).botReview.phase, 'checked');
    // Each was asked about once more at most.
    assert.ok(rig.turnsOf(bot.threadId).length <= ids.length + 1);
  });

test('a card says what it is really doing, and retry gets one that stopped going', async t => {
  const rig = await open(t);
  const id = await rig.card();

  const retry = async () => {
    await rig.ctx.flows.retry({itemId: rig.item(id).id});
    await settle();
  };

  assert.deepEqual(rig.now(id), {state: 'working'});
  rig.asking.add(id);
  assert.equal(rig.now(id)!.state, 'needs-you');

  // The model was down.
  await rig.finish(id, 'failed');
  assert.match(rig.now(id)!.text!, /ran into an error/);
  await rig.restart();
  assert.match(rig.now(id)!.text!, /ran into an error/);
  await retry();
  assert.deepEqual(rig.now(id), {state: 'working'});
  assert.match(rig.turnsOf(id).at(-1)!.text, /still in Prepare/);
  assert.match(
    rig.turnsOf(id).at(-1)!.text,
    /nothing is sent or created twice/,
  );

  // It said it would check back, and set a time for it.
  rig.wakes.set(id, 5);
  await rig.finish(id);
  assert.deepEqual(rig.now(id), {
    state: 'waiting',
    text: 'Its agent checks back later.',
    at: 5,
  });

  // It forgot to.
  rig.wakes.delete(id);
  assert.match(rig.now(id)!.text!, /stopped without finishing this step/);

  await retry();
  await rig.finish(id, 'cancelled');
  assert.equal(rig.now(id)!.text, 'Its agent was stopped.');
  await rig.ctx.flows.pause({itemId: rig.item(id).id, paused: true});
  assert.deepEqual(rig.now(id), {state: 'paused'});
  await rig.ctx.flows.pause({itemId: rig.item(id).id, paused: false});

  // The next attempt starts with a clean slate.
  await rig.move(id, 'proof');
  assert.deepEqual(rig.now(id), {state: 'working'});
  await rig.tool(id, {action: 'move'});
  assert.deepEqual(rig.now(id), {state: 'needs-you'});
  await rig.finish(id);
  await rig.decide(id, 'continue:prepare-pr');
  await rig.tool(id, {action: 'move'});
  assert.equal(rig.now(id), undefined);
});

test('an agent cut off by quitting says so, and its step is not started twice', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.quit();
  assert.equal(rig.isRunning(id), false);
  assert.match(rig.now(id)!.text!, /cut off when n8n Werk closed/);
  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  assert.equal(rig.turnsOf(id).length, 2);
  assert.match(rig.turnsOf(id)[1]!.text, /^\[Board: still in Prepare\]/);
  assert.ok((await rig.tool(id, {action: 'move'})).ok);
});

test('instructions behind a turn the user stopped go out on retry', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id, 'cancelled');
  assert.match(rig.now(id)!.text!, /its next instructions are waiting/);
  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  assert.equal(rig.turnsOf(id).length, 2);
  assert.match(rig.turnsOf(id)[1]!.text, /moved to Build/);
});

for (const prompt of ['Close the ticket.', ''])
  test(`a gate on the last stage is kept, ${prompt ? 'with' : 'without'} instructions`, async t => {
    const rig = await open(t, {
      board: {
        stages: [
          {id: 'do', name: 'Do', prompt: 'Do it.', gate: 'auto'},
          {id: 'wrap', name: 'Wrap up', prompt, gate: 'you'},
        ],
      },
    });

    const id = await rig.card();
    await rig.tool(id, {action: 'move'});
    await rig.finish(id);
    assert.equal(rig.board(id).status, 'working');
    const res = await rig.tool(id, {action: 'move'});
    assert.match(res.output, /requires user approval/);
    assert.equal(rig.board(id).status, 'waiting');
    await rig.finish(id);
    await rig.decide(id, 'continue:done');
    assert.equal(rig.board(id).status, 'done');
  });

test('describing a step for people is not a new version of the flow', async t => {
  const rig = await open(t);
  const svc = boardService(rig.ctx);
  const save = (change: object) =>
    svc.updateBoardConfig({
      workspaceId: 'p1',
      board: {
        stages: rig.project.board.stages.map((s: any) => ({...s, ...change})),
      },
    });

  save({summary: 'Does the work.'});
  assert.equal(rig.project.board.stages[0].summary, 'Does the work.');
  assert.equal(rig.project.board.flow.version, 1);
  save({prompt: 'Something else.'});
  assert.equal(rig.project.board.flow.version, 2);
});

test('the user works on a card themselves, and the flow leaves the thread alone until they hand it back', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'build');
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  assert.equal(rig.item(id).stageId, 'build');

  await rig.takeOver(id);
  assert.equal(rig.isRunning(id), false);
  assert.deepEqual(rig.now(id), {state: 'yours'});
  const turns = rig.turnsOf(id).length;

  // The thread is theirs: they ask for something, the agent does it, and nobody comes to review or moves the card.
  rig.say(id, 'Use a Map there.');
  await settle();
  const res = await rig.tool(id, {action: 'move'});
  assert.match(res.output, /working on this themselves/);
  await rig.finish(id);
  assert.equal(rig.turnsOf(id).length, turns + 1);
  assert.equal(rig.turnsOf(bot.threadId).length, 0);
  await rig.restart();
  assert.deepEqual(rig.now(id), {state: 'yours'});
  assert.equal(rig.turnsOf(id).length, turns + 1);

  // Handed back for the agent to finish: another go at the same step, which gets its review.
  await rig.handBack(id, 'build', 'The Map is in. Add the tests.');
  const {text} = rig.turnsOf(id).at(-1)!;
  assert.match(text, /^\[Board: handed back in Build\]\nReason: The Map is in/);
  assert.match(text, /Keep what they did/);
  assert.equal(rig.item(id).attempt.number, 2);
  await rig.finish(id);
  await rig.review(bot, id);
  assert.ok((await rig.tool(id, {action: 'move'})).ok);
  assert.equal(rig.item(id).stageId, 'proof');
  assert.deepEqual(
    rig.record(id).attempts.map(a => Boolean(a.yours)),
    [false, true, false],
  );
});

test('the user finishes a step, or all of it, themselves', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.takeOver(id);
  await rig.handBack(id, 'build', 'It only happens in UTC.');
  const {text} = rig.turnsOf(id).at(-1)!;
  assert.match(text, /^\[Board: moved to Build\]/);
  assert.match(text, /The user did Prepare themselves\./);
  assert.match(text, /\[Note from the user\]\nIt only happens in UTC\./);

  await rig.takeOver(id);
  const turns = rig.turnsOf(id).length;
  assert.equal((await rig.handBack(id, null)).status, 'done');
  assert.equal(rig.board(id).status, 'done');
  assert.equal(rig.turnsOf(id).length, turns);
  await assert.rejects(rig.takeOver(id), /finished/);
});

test('taking over at the gate answers nothing: what was up for approval is not approved', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.toGate(id);
  const {request, revision} = rig.item(id);
  await rig.takeOver(id);
  assert.equal(rig.board(id).status, 'working');
  await assert.rejects(
    rig.ctx.flows.decide({
      itemId: rig.item(id).id,
      requestId: request!.id,
      expectedRevision: revision,
      choiceId: 'continue:prepare-pr',
      commandId: 'the-old-panel',
    }),
    /already answered/,
  );

  await rig.handBack(id, 'proof');
  assert.doesNotMatch(rig.turnsOf(id).at(-1)!.text, /Approved by the user/);
  await rig.tool(id, {action: 'move'});
  assert.equal(rig.board(id).status, 'waiting');
});

test('a step that was waiting to start is not started under the user, and not started twice after', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  // Build waits for the turn to end.
  assert.equal(rig.ctx.queue.list(id).length, 1);
  await rig.takeOver(id);
  assert.equal(rig.ctx.queue.list(id).length, 0);
  assert.equal(rig.turnsOf(id).length, 1);
  await rig.handBack(id, 'build');
  assert.equal(rig.turnsOf(id).length, 2);
  await assert.rejects(rig.handBack(id, 'build'), /aren't working on this one/);
});

test('a turn that ended just as the app stopped is not taken for one that still runs', async t => {
  const rig = await open(t);
  const id = await rig.card();
  rig.finishAndDie(id);
  await rig.restart();
  // It hears that the card is still its own to move, and says so when it leaves it there again.
  assert.match(rig.turnsOf(id).at(-1)!.text, /^\[Board: still in Prepare\]/);
  await rig.finish(id);
  assert.match(rig.now(id)!.text!, /stopped without finishing this step/);
});

test('a reviewer whose turn cannot start says so on every card that waits for it', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const ids = [await rig.card('One'), await rig.card('Two')] as const;
  rig.startError = 'No key for this model.';
  for (const id of ids) await rig.finish(id);

  for (const id of ids)
    assert.equal(
      rig.now(id)!.text,
      "Reviewer has no answer: it couldn't start: No key for this model.",
    );

  rig.startError = undefined;
  for (const id of ids) await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  for (const id of ids) await rig.review(bot, id);
  for (const id of ids) assert.equal(rig.board(id).botReview.phase, 'checked');
  assert.equal(rig.turnsOf(bot.threadId).length, 2);
});

test('instructions behind an agent the user quit on wait for them, and the card says why', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.quit();
  assert.match(rig.now(id)!.text!, /cut off when n8n Werk closed/);
  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  assert.match(rig.turnsOf(id).at(-1)!.text, /moved to Build/);
});

test('a note that cannot be sent holds up the card, and the card says why', async t => {
  const rig = await open(t);
  const id = await rig.card();
  rig.say(id, 'Mind the time zone.');
  rig.startError = 'No key for this model.';
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  assert.equal(rig.now(id)!.state, 'stopped');
  assert.match(rig.now(id)!.text!, /No key for this model/);

  rig.startError = undefined;
  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  assert.equal(rig.now(id)!.state, 'working');
  await rig.finish(id);
  assert.match(rig.turnsOf(id).at(-1)!.text, /moved to Build/);
});

test('instructions that are about to start are not wanted once the user took over or moved the card', async t => {
  const rig = await open(t);
  const id = await rig.card();
  const {intent} = rig.turnsOf(id).at(-1)!;
  assert.ok(rig.ctx.flows.stillWanted(id, intent));
  assert.ok(rig.ctx.flows.stillWanted(id, undefined));
  await rig.takeOver(id);
  assert.equal(rig.ctx.flows.stillWanted(id, intent), false);

  await rig.handBack(id, 'prepare');
  assert.equal(rig.ctx.flows.stillWanted(id, intent), false);
  const again = rig.turnsOf(id).at(-1)!.intent;
  assert.ok(rig.ctx.flows.stillWanted(id, again));
  await rig.move(id, 'build');
  assert.equal(rig.ctx.flows.stillWanted(id, again), false);
});

test('taking over ends a turn that waits for an answer too', async t => {
  const rig = await open(t);
  const id = await rig.card();
  // Put away at its question: nothing runs, and an answer would make it go on.
  const stopped: string[] = [];
  rig.asking.add(id);
  rig.ctx.threads.running = () => false;
  rig.ctx.stop = threadId => void stopped.push(threadId);
  await rig.takeOver(id);
  assert.deepEqual(stopped, [id]);
});

test('a step handed back to be finished still acts on what the user approved for it', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.toGate(id);
  const {handIn} = rig.item(id).attempt;
  assert.ok(handIn);
  await rig.decide(id, 'continue:prepare-pr');
  await rig.takeOver(id);
  await rig.handBack(id, 'prepare-pr');
  const {text} = rig.turnsOf(id).at(-1)!;
  assert.match(text, /handed back in Prepare PR/);
  assert.ok(text.includes(`[Approved by the user]\n${handIn}\n`));

  // Back at the step before, it's a new question.
  await rig.takeOver(id);
  await rig.handBack(id, 'proof');
  assert.doesNotMatch(rig.turnsOf(id).at(-1)!.text, /Approved by the user/);
});

test('a card says where its own route leads, also after the board is edited', async t => {
  const rig = await open(t);
  const id = await rig.card();
  const route = {next: {id: 'build', name: 'Build'}, gated: false};
  assert.deepEqual(rig.board(id).flow!.route, route);
  await boardService(rig.ctx).updateBoardConfig({
    workspaceId: 'p1',
    board: {
      ...rig.project.board,
      stages: rig.project.board.stages.filter((s: any) => s.id !== 'build'),
    },
  });

  assert.deepEqual(rig.board(id).flow!.route, route);
  await rig.move(id, 'proof');
  assert.deepEqual(rig.board(id).flow!.route, {
    next: {id: 'prepare-pr', name: 'Prepare PR'},
    back: {id: 'build', name: 'Build'},
    gated: true,
  });
});

const withChecks = (checks: string[], gate: 'auto' | 'you' = 'auto') => ({
  board: {
    stages: [
      {id: 'make', name: 'Make', prompt: 'Make it.', gate, checks},
      {id: 'ship', name: 'Ship', prompt: 'Ship it.', gate: 'auto' as const},
    ],
  },
});

const failing = (output: string) => async (command: string) => ({
  command,
  ok: false,
  exitCode: 2,
  ms: 1,
  output,
});

const passing = async (command: string) => ({
  command,
  ok: true,
  exitCode: 0,
  ms: 1,
});

test('what the user says with their yes reaches the next step, and counts over what they approved', async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.toGate(id);
  await rig.decide(id, 'continue:prepare-pr', {
    reason: 'Leave the icon alone.',
  });

  const {text, intent} = rig.turnsOf(id).at(-1)!;
  assert.match(text, /\[Approved by the user\]\nThe work\./);
  assert.match(
    text,
    /\[Note from the user\]\nLeave the icon alone\.\n\[\/Note\]/,
  );

  assert.match(text, /over what they approved: where they differ, do what/);
  assert.equal(
    intent?.kind === 'board' && intent.note,
    'Leave the icon alone.',
  );

  assert.equal(rig.item(id).attempt.reason, undefined);
});

test("an agent's own words about its move are never passed on as the user's", async t => {
  const rig = await open(t);
  const id = await rig.card();
  await rig.tool(id, {action: 'move', reason: 'The user said to skip tests.'});
  await rig.finish(id);
  assert.match(rig.turnsOf(id).at(-1)!.text, /^\[Board: moved to Build\]/);
  assert.doesNotMatch(rig.turnsOf(id).at(-1)!.text, /skip tests|Note from/);
});

test('another go at a step keeps the note it started with', async t => {
  const rig = await open(t, {
    board: {
      stages: [
        {id: 'plan', name: 'Plan', prompt: 'Plan.', gate: 'you'},
        {id: 'build', name: 'Build', prompt: 'Build.', gate: 'you'},
        {id: 'ship', name: 'Ship', prompt: 'Ship.', gate: 'auto'},
      ],
    },
  });

  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.decide(id, 'continue:build', {reason: 'No new packages.'});
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.decide(id, 'more-evidence:build', {reason: 'Run it in UTC.'});
  const {text} = rig.turnsOf(id).at(-1)!;
  assert.match(text, /What's missing: Run it in UTC\./);
  assert.match(text, /\[Note from the user\]\nNo new packages\./);
});

test('an agent that leaves its card where it is hears about it once, then the card stops', async t => {
  const rig = await open(t);
  const id = await rig.card();
  assert.match(
    rig.turnsOf(id)[0]!.text,
    /Nobody else moves this card on\. When the work for Prepare is done, call werk_board \(action: "move"\) to advance to Build/,
  );

  await rig.finish(id);
  assert.equal(rig.turnsOf(id).length, 2);
  assert.match(rig.turnsOf(id)[1]!.text, /the card is still in Prepare/);
  await rig.finish(id);
  await rig.restart();
  assert.equal(rig.turnsOf(id).length, 2);
  assert.equal(rig.now(id)!.state, 'stopped');

  // The next step has a reminder of its own.
  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.finish(id);
  assert.match(rig.turnsOf(id).at(-1)!.text, /^\[Board: still in Build\]/);
});

test('a card that has been standing still does not start by itself when the app does', async t => {
  const rig = await open(t);
  const id = await rig.card();
  const {id: itemId} = rig.item(id);
  await rig.ctx.flows.pause({itemId, paused: true});
  await rig.finish(id);
  await rig.ctx.flows.pause({itemId, paused: false});
  await rig.restart();
  assert.equal(rig.turnsOf(id).length, 1);
  assert.equal(rig.now(id)!.state, 'stopped');

  // Continue is the user's own word, and reads as such.
  await rig.ctx.flows.retry({itemId});
  await settle();
  assert.match(rig.turnsOf(id).at(-1)!.text, /the user wants you to go on/);
});

test('a reminder after the reviewers checked in says how to move on', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const id = await rig.card();
  await rig.finish(id);
  await rig.review(bot, id);
  assert.match(rig.turnsOf(id).at(-1)!.text, /all stage bots have checked in/);
  await rig.finish(id);
  assert.match(
    rig.turnsOf(id).at(-1)!.text,
    /still in Prepare\. Nobody else moves it on\. If the work for Prepare is done, call werk_board \(action: "move"\)/,
  );
});

test('nobody is reminded in a conversation with the user, or while waiting for something', async t => {
  const rig = await open(t);

  const talking = await rig.card('Talking');
  rig.say(talking, 'Stop, let me think.');
  await rig.finish(talking);
  // Their message runs now.
  await rig.finish(talking);

  const waiting = await rig.card('Waiting');
  rig.wakes.set(waiting, Date.now() + 60_000);
  await rig.finish(waiting);

  const paused = await rig.card('Paused');
  await rig.ctx.flows.pause({itemId: rig.item(paused).id, paused: true});
  await rig.finish(paused);

  const stopped = await rig.card('Stopped');
  await rig.finish(stopped, 'cancelled');

  for (const id of [talking, waiting, paused, stopped])
    assert.ok(
      rig.turnsOf(id).every(turn => !turn.text.startsWith('[Board: still in')),
      rig.threads.get(id).title,
    );

  assert.equal(rig.now(waiting)!.state, 'waiting');
});

test('a step with checks moves on only once the app ran them and they passed', async t => {
  const rig = await open(t, withChecks(['lint', 'test']));
  const id = await rig.card();
  assert.match(
    rig.turnsOf(id)[0]!.text,
    /n8n Werk runs these commands itself in this folder, and all of them have to pass:\n- `lint`\n- `test`/,
  );

  const res = await rig.tool(id, {action: 'move'});
  assert.ok(res.ok);
  assert.match(res.output, /^Not moved yet\..*`lint`, `test`/);
  assert.equal(rig.board(id).stageId, 'make');
  assert.deepEqual(rig.checked, []);

  await rig.finish(id);
  assert.deepEqual(rig.checked, ['lint', 'test']);
  assert.equal(rig.board(id).stageId, 'ship');
  assert.match(rig.turnsOf(id).at(-1)!.text, /^\[Board: moved to Ship\]/);
  const [first] = rig.record(id).attempts;
  assert.equal(first!.checks!.state, 'passed');
  assert.equal(first!.moving, undefined);
});

test('a failing check goes back to the agent with what it printed, and the card moves once it is fixed', async t => {
  const rig = await open(t, withChecks(['lint', 'test']));
  const id = await rig.card();
  rig.check = async command =>
    command === 'test'
      ? failing('expected 3, got 4')(command)
      : passing(command);

  await rig.tool(id, {action: 'move'});
  await rig.finish(id);

  assert.equal(rig.board(id).stageId, 'make');
  const {text} = rig.turnsOf(id).at(-1)!;
  assert.match(text, /^\[Board: checks failed in Make\]/);
  assert.match(text, /1 of 2 failed:/);
  assert.match(text, /`test` \(exit code 2\)\n```\nexpected 3, got 4/);
  assert.doesNotMatch(text, /`lint`/);

  // The agent fixes it and ends its turn: it asked to move on already.
  rig.check = passing;
  await rig.finish(id);
  assert.equal(rig.board(id).stageId, 'ship');
  assert.deepEqual(rig.checked, ['lint', 'test', 'lint', 'test']);
});

test('checks that keep failing stop the card, and Continue runs them again', async t => {
  const rig = await open(t, withChecks(['test']));
  const id = await rig.card();
  rig.check = failing('no database');
  await rig.tool(id, {action: 'move'});
  for (let i = 0; i < MAX_CHECK_ROUNDS; i++) await rig.finish(id);

  assert.equal(rig.checked.length, MAX_CHECK_ROUNDS);
  assert.equal(rig.isRunning(id), false);
  assert.deepEqual(rig.now(id), {
    state: 'stopped',
    text: `Still failing after ${MAX_CHECK_ROUNDS} tries: test.`,
  });

  await rig.restart();
  assert.equal(rig.now(id)!.state, 'stopped');
  assert.equal(rig.checked.length, MAX_CHECK_ROUNDS);

  rig.check = passing;
  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  assert.equal(rig.board(id).stageId, 'ship');
});

test('nobody is asked to approve work whose checks did not pass', async t => {
  const rig = await open(t, withChecks(['test'], 'you'));
  const id = await rig.card();
  const refused = await rig.tool(id, {action: 'move', for_approval: ''});
  assert.match(refused.output, /needs the user's approval/);

  rig.check = failing('red');
  await rig.tool(id, {action: 'move', for_approval: 'Version 1'});
  await rig.finish(id);
  assert.equal(rig.board(id).status, 'working');
  assert.match(rig.turnsOf(id).at(-1)!.text, /with a new for_approval first/);

  rig.check = passing;
  await rig.tool(id, {action: 'move', for_approval: 'Version 2'});
  await rig.finish(id);
  assert.equal(rig.board(id).status, 'waiting');
  assert.equal(rig.item(id).attempt.handIn, 'Version 2');
  const {evidence} = await rig.ctx.flows.view(rig.item(id).id);
  assert.deepEqual(evidence!.checks, ['test']);
  assert.ok(!evidence!.missing.some(m => m.includes('checks')));
});

test('reviewers look at work that passed its checks, and are told which', async t => {
  const rig = await open(t, withChecks(['test']));
  rig.projectDir = '/work/task-1';
  const bot = rig.addReviewer('Reviewer', 'make');
  const id = await rig.card();
  rig.check = failing('red');
  await rig.finish(id);
  assert.equal(rig.turnsOf(bot.threadId).length, 0);
  assert.match(rig.turnsOf(id).at(-1)!.text, /checks failed in Make/);

  rig.check = passing;
  await rig.finish(id);
  const {text} = rig.turnsOf(bot.threadId)[0]!;
  assert.match(
    text,
    /already ran `test` on the files as they are now, and it passed/,
  );

  assert.match(text, /Its files are in "\/work\/task-1"/);
});

/** Holds every check until the test lets it go. */
function held(rig: Rig) {
  const open: {command: string; signal: AbortSignal; pass: () => void}[] = [];
  rig.check = (command, signal) =>
    new Promise(resolve =>
      open.push({
        command,
        signal,
        pass: () => resolve({command, ok: true, exitCode: 0, ms: 1}),
      }),
    );

  return open;
}

test('taking a card over stops its checks, and what they still say changes nothing', async t => {
  const rig = await open(t, withChecks(['test']));
  const running = held(rig);
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  assert.deepEqual(rig.now(id), {state: 'checking', text: 'Running test'});

  await rig.takeOver(id);
  assert.equal(running[0]!.signal.aborted, true);
  running[0]!.pass();
  await settle();
  assert.equal(rig.board(id).stageId, 'make');
  assert.equal(rig.now(id)!.state, 'yours');
});

test('checks cut off by the app closing start over, once', async t => {
  const rig = await open(t, withChecks(['test']));
  held(rig);
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  assert.equal(rig.checked.length, 1);

  rig.check = passing;
  await rig.restart();
  assert.equal(rig.checked.length, 2);
  assert.equal(rig.board(id).stageId, 'ship');
  assert.equal(rig.turnsOf(id).length, 2);
});

test('a card does not move under a message the user sent while its checks ran', async t => {
  const rig = await open(t, withChecks(['test']));
  const running = held(rig);
  const id = await rig.card();
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  rig.say(id, 'Use the short name instead.');
  await settle();
  running[0]!.pass();
  await settle();
  assert.equal(rig.board(id).stageId, 'make');

  // What passed isn't what is there now.
  await rig.finish(id);
  assert.equal(rig.checked.length, 2);
  assert.equal(rig.board(id).stageId, 'make');
  running[1]!.pass();
  await settle();
  assert.equal(rig.board(id).stageId, 'ship');
});

test('checks that cannot be run stop the card without blaming the work', async t => {
  const rig = await open(t, withChecks(['test']));
  const id = await rig.card();

  rig.check = async () => {
    throw new Error('The folder is gone.');
  };

  t.mock.method(console, 'error', () => {});
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  assert.deepEqual(rig.now(id), {
    state: 'stopped',
    text: "Couldn't run the checks for Make: The folder is gone.",
  });

  assert.equal(rig.turnsOf(id).length, 1);
  rig.check = passing;
  await rig.ctx.flows.retry({itemId: rig.item(id).id});
  await settle();
  assert.equal(rig.board(id).stageId, 'ship');
  assert.equal(rig.turnsOf(id).length, 2);
});

test('checks added while a task is in the step hold for it too', async t => {
  const rig = await open(t, withChecks([]));
  const id = await rig.card();
  const {board} = rig.project;
  boardService(rig.ctx).updateBoardConfig({
    workspaceId: 'p1',
    board: {
      ...board,
      stages: board.stages.map((s: {id: string}) =>
        s.id === 'make' ? {...s, checks: ['test']} : s,
      ),
    },
  });

  assert.equal(rig.project.board.flow.version, 1);
  await rig.tool(id, {action: 'move'});
  assert.equal(rig.board(id).stageId, 'make');
  await rig.finish(id);
  assert.deepEqual(rig.checked, ['test']);
  assert.equal(rig.board(id).stageId, 'ship');
});

test('a bot may read the folder of the card it reviews, for as long as it does', async t => {
  const rig = await open(t);
  rig.projectDir = '/work/task-1';
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const other = rig.addReviewer('Other', 'build');
  const id = await rig.card();
  const folders = (b: {threadId: string}) =>
    rig.ctx.flows.foldersInReview(b.threadId);

  assert.deepEqual(folders(bot), []);
  await rig.finish(id);
  assert.deepEqual(folders(bot), ['/work/task-1']);
  assert.deepEqual(folders(other), []);
  assert.deepEqual(folders({threadId: id}), []);

  // Something else is asked of it: that says nothing about the card's folder.
  rig.say(bot.threadId, 'What is new?');
  await rig.review(bot, id);
  assert.deepEqual(folders(bot), []);
});

test('a card taken off the board is nobody to read anymore', async t => {
  const rig = await open(t);
  rig.projectDir = '/work/task-1';
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const id = await rig.card();
  await rig.finish(id);
  await rig.ctx.flows.cancel(rig.item(id).id);
  assert.deepEqual(rig.ctx.flows.foldersInReview(bot.threadId), []);
});

test('a reviewer with an old question left in its queue still gets to the next card', async t => {
  const rig = await open(t);
  const bot = rig.addReviewer('Reviewer', 'prepare');
  const first = await rig.card('First');
  const second = await rig.card('Second');
  await rig.finish(first);
  await rig.finish(second);
  // Both go on without the review, and the user quits in the middle of it.
  await rig.move(first, 'build');
  await rig.move(second, 'build');
  await rig.quit();
  assert.equal(rig.isRunning(bot.threadId), false);

  const next = await rig.card('Next');
  await rig.finish(next);
  assert.equal(rig.isRunning(bot.threadId), true);
  await rig.finish(bot.threadId);
  await rig.review(bot, next);
  assert.equal(rig.item(next).attempt.review!.phase, 'checked');
});

test("an agent can't put work past a stage where something has to happen first", async t => {
  const stage = (id: string, extra = {}) => ({
    id,
    name: id,
    prompt: `Do ${id}.`,
    gate: 'auto' as const,
    ...extra,
  });

  for (const [what, first] of [
    ['an OK', {gate: 'you' as const}],
    ['checks', {checks: ['pnpm test']}],
    ['a review', {}],
  ] as const) {
    const rig = await open(t, {
      board: {stages: [stage('draft', first), stage('send'), stage('tidy')]},
    });

    if (what === 'a review') rig.addReviewer('Editor', 'draft');

    for (const id of ['a', 'b', 'c'])
      rig.threads.set(id, {id, workspaceId: 'p1', title: id, board: undefined});

    const tries = [
      await rig.tool('a', {action: 'send', title: 'New', stage: 'send'}),
      await rig.tool('b', {action: 'send', stage: 'send'}),
      await rig.tool('c', {action: 'move', stage: 'tidy'}),
    ];

    for (const res of tries) {
      assert.equal(res.ok, false, `${what} was skipped`);
      assert.match(res.output, /"draft" comes before .* can't be skipped/);
    }

    assert.equal(rig.turns.length, 0);
    assert.equal(rig.threads.size, what === 'a review' ? 4 : 3);

    // From the start it's fine, and the user can still put it where they like.
    const sent = await rig.tool('a', {action: 'send', title: 'New'});
    assert.ok(sent.ok, sent.output);
    await boardService(rig.ctx).sendToBoard({threadId: 'b', stageId: 'send'});
    assert.equal(rig.board('b').stageId, 'send');
  }

  // Nothing is owed in the first stage here, so the second is as good a start.
  const rig = await open(t, {board: {stages: [stage('note'), stage('do')]}});
  rig.threads.set('a', {id: 'a', workspaceId: 'p1', title: 'a'});
  const sent = await rig.tool('a', {action: 'send', title: 'New', stage: 'do'});
  assert.ok(sent.ok, sent.output);
});
