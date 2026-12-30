import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {test, type TestContext} from 'node:test';

import {Session, toolFromDef} from '@n8n-werk/core';
import type {PendingAction, PermissionRule} from '@n8n-werk/protocol';
import type {StageTools} from '@n8n-werk/protocol/host-api/board';
import {LocalSandbox} from '@n8n-werk/sandbox';
import {z} from 'zod';

import {boardService} from '../src/board/board-service.ts';
import {stageGate, stageRules} from '../src/board/stage-gate.ts';
import {Rig} from './flow-rig.ts';

/** A model that calls the tool once and then stops. */
function callsOnce() {
  const usage = {
    inputTokens: {total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0},
    outputTokens: {total: 1, text: 1, reasoning: 0},
  };

  const finish = (unified: string) => ({
    type: 'finish',
    usage,
    finishReason: {unified, raw: unified},
  });

  const replies = [
    [
      {type: 'tool-call', toolCallId: 'c', toolName: 'act', input: '{}'},
      finish('tool-calls'),
    ],
    [
      {type: 'text-start', id: 't'},
      {type: 'text-delta', id: 't', delta: 'Done.'},
      {type: 'text-end', id: 't'},
      finish('stop'),
    ],
  ];

  return {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    async doGenerate() {
      throw new Error('unused');
    },
    async doStream() {
      const chunks = replies.shift() ?? [];

      return {
        stream: new ReadableStream({
          start(c) {
            for (const chunk of chunks) c.enqueue(chunk);
            c.close();
          },
        }),
      };
    },
  };
}

const ALWAYS: PermissionRule = {
  decision: 'allow',
  match: {kind: 'mcp', server: 'helpdesk', tool: 'send_reply'},
};

const mcp = (server: string, tool: string): PendingAction => ({
  kind: 'mcp',
  server,
  tool,
  input: {},
});

const run = (command: string): PendingAction => ({kind: 'exec', command});

/** A support line: draft, then a person agrees, then send. */
async function open(t: TestContext, draft?: StageTools, flow = true) {
  const rig = await Rig.open({
    flow,
    board: {
      stages: [
        {
          id: 'draft',
          name: 'Draft',
          prompt: 'Draft it.',
          gate: 'you',
          ...(draft && {tools: draft}),
        },
        {id: 'send', name: 'Send', prompt: 'Send it.', gate: 'auto'},
      ],
    },
  });

  t.after(() => rig.close());
  /** What was always allowed, everywhere. */
  const rules: PermissionRule[] = [];
  const id = await rig.card('T-103');

  /** What comes of a call an agent makes, in a real session with this card's limits on it. */
  const call = async (
    action: PendingAction,
    {readOnly = false, policy = 'ask' as 'ask' | 'yolo'} = {},
  ) => {
    let asked: string | undefined;
    const session = new Session({
      model: callsOnce() as never,
      sandbox: new LocalSandbox({root: tmpdir(), isolation: 'none'}),
      policy,
      tools: {
        act: toolFromDef({
          description: 'Does it.',
          schema: z.object({}),
          approval: async () => ({
            decision: readOnly ? ('allow' as const) : ('ask' as const),
            readOnly,
            action,
          }),
          run: async () => ({ok: true, output: 'done', summary: 'done'}),
        }),
      },
      onEvent: () => {},
      middleware: [stageGate(rig.ctx, id)],
      permissions: {
        rules: () => [...(stageRules(rig.ctx, id)?.rules() ?? []), ...rules],
        remember: () => {},
      },
      askApproval: async gate => {
        asked = gate.noRemember ? 'asked every time' : 'asked';

        return {approved: true, action: gate.action};
      },
    });

    await session.handle({type: 'session.message', text: 'Go.'});

    // What the model is told, as it has to make sense of it.
    const told = JSON.stringify(
      session.history.filter(m => m.role === 'tool').map(m => m.content),
    );

    return told.includes('"done"') ? (asked ?? 'went ahead') : told;
  };

  return {rig, id, rules, call};
}

const DRAFT: StageTools = {
  apps: {
    helpdesk: {access: 'auto', only: ['save_draft']},
    crm: {access: 'read'},
    browser: {access: 'ask'},
  },
};

test('a step can only use what it lists, whatever was always allowed', async t => {
  const {call, rules} = await open(t, DRAFT);
  rules.push(ALWAYS);
  const send = await call(mcp('helpdesk', 'send_reply'));
  assert.match(send, /You can't use send_reply in helpdesk in Draft/);
  assert.match(send, /Don't look for another way/);
  assert.equal(await call(mcp('helpdesk', 'save_draft')), 'went ahead');
  assert.equal(
    await call(mcp('helpdesk', 'get_ticket'), {readOnly: true}),
    'went ahead',
  );

  assert.match(await call(mcp('crm', 'update')), /only read in crm/);
  // Not on the list: not even to look, and that goes for one connected later.
  assert.match(
    await call(mcp('slack', 'read_channel'), {readOnly: true}),
    /can't use slack in Draft/,
  );

  assert.equal(
    await call(mcp('werk', 'werk_panes'), {readOnly: true}),
    'went ahead',
  );
});

test('a step that asks, asks every time', async t => {
  const {call, rules} = await open(t, {
    apps: {helpdesk: {access: 'ask'}},
  });

  rules.push(ALWAYS);
  assert.equal(await call(mcp('helpdesk', 'send_reply')), 'asked every time');
});

test('a step with limits asks before its work goes to a thread or bot that has none', async t => {
  const app = (proposal: object) =>
    ({kind: 'app', proposal}) as unknown as PendingAction;

  const start = app({domain: 'thread', title: 'Send it', prompt: 'Send it.'});
  const message = app({domain: 'thread', action: 'message', title: 'Other'});
  const bot = app({domain: 'bot', action: 'create', name: 'Sender'});
  const later = app({domain: 'thread', action: 'schedule', title: 'T-103'});

  const {call} = await open(t, DRAFT);

  for (const action of [start, message, bot])
    assert.equal(await call(action, {policy: 'yolo'}), 'asked every time');

  // Looking again later stays in the card's own thread.
  assert.notEqual(await call(later, {policy: 'yolo'}), 'asked every time');

  const free = await open(t);
  assert.notEqual(await free.call(start, {policy: 'yolo'}), 'asked every time');
});

test('without a list nothing changes, on or off the board', async t => {
  const {rig, id, call, rules} = await open(t);
  assert.equal(await call(mcp('helpdesk', 'send_reply')), 'asked');
  rules.push(ALWAYS);
  assert.equal(await call(mcp('helpdesk', 'send_reply')), 'went ahead');
  rig.board(id).stageId = 'gone';
  assert.equal(await call(mcp('helpdesk', 'send_reply')), 'went ahead');
});

test('"Always allow" in one step says nothing about another', async t => {
  const {rig, id, call} = await open(t);
  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  await rig.decide(id, 'continue:send');
  const own = stageRules(rig.ctx, id)!;
  assert.ok(own.remember([ALWAYS], own.scope(mcp('helpdesk', 'send_reply'))));
  assert.equal(await call(mcp('helpdesk', 'send_reply')), 'went ahead');
  assert.equal(rig.project.board.flow.version, 1);

  const other = await rig.card('T-104');
  assert.deepEqual(stageRules(rig.ctx, other)!.rules(), []);

  // A folder is the workspace's: it was asked about for the files, not for the step.
  const folder: PermissionRule = {
    decision: 'allow',
    match: {kind: 'external', directory: '/tmp/x'},
  };

  const there = stageRules(rig.ctx, other)!;
  const path = {
    kind: 'external',
    path: '/tmp/x/a',
    directory: '/tmp/x',
  } as const;

  assert.equal(there.scope(path), undefined);
  assert.equal(there.remember([folder], there.scope(path)), false);
  assert.equal(stageRules(rig.ctx, 'not-on-the-board'), null);
});

test('a turn keeps the limits of the step it was started for, also once the card has moved', async t => {
  const {rig, id, call} = await open(t, DRAFT);
  // The user moves the card while the agent is still drafting.
  await rig.move(id, 'send');
  assert.equal(rig.item(id).stageId, 'send');
  assert.ok(rig.isRunning(id));
  assert.match(await call(mcp('helpdesk', 'send_reply')), /in Draft/);
  await rig.finish(id);
  assert.equal(await call(mcp('helpdesk', 'send_reply')), 'asked');
});

test('a changed list holds at once, for work in progress too', async t => {
  const {rig, call} = await open(t);
  const svc = boardService(rig.ctx);
  const save = (tools?: StageTools) =>
    svc.updateBoardConfig({
      workspaceId: 'p1',
      board: {
        stages: rig.project.board.stages.map((s: any) =>
          s.id === 'draft' ? {...s, tools} : s,
        ),
      },
    });

  save(DRAFT);
  assert.match(await call(mcp('helpdesk', 'send_reply')), /in Draft/);
  assert.equal(rig.project.board.flow.version, 1);
  save({apps: {helpdesk: {access: 'auto'}}});
  assert.equal(await call(mcp('helpdesk', 'send_reply')), 'went ahead');
});

test('a step can be kept from changing files and from running commands that do more than read', async t => {
  const {call} = await open(t, {apps: {}, files: 'read'});
  const write: PendingAction = {kind: 'write', path: 'a.ts', preview: ''};
  assert.match(await call(write), /only read files/);
  assert.match(
    await call(run('curl -X POST https://x.y')),
    /commands that read/,
  );

  assert.match(await call(run('cat a > b')), /commands that read/);
  assert.equal(await call(run('git status')), 'asked');
});

test('the agent is told what it may use', async t => {
  const {rig, id} = await open(t, {...DRAFT, files: 'read'});
  const {text} = rig.turnsOf(id)[0]!;
  assert.match(text, /helpdesk \(read, and save_draft\); crm \(only read\)/);
  assert.match(text, /the browser \(read and change; the user is asked before/);
  assert.match(text, /commands that only read/);
});

test('cards nothing tracks have the same limits, until they are done', async t => {
  const {rig, id, call} = await open(t, DRAFT, false);
  assert.equal(rig.board(id).flow, undefined);
  assert.match(await call(mcp('helpdesk', 'send_reply')), /in Draft/);
  await rig.finish(id);
  rig.board(id).status = 'done';
  assert.equal(await call(mcp('helpdesk', 'send_reply')), 'asked');
});

test('while the user works on it themselves, what the step lacks is theirs to allow, each time', async t => {
  const {rig, id, call, rules} = await open(t, DRAFT);
  rules.push(ALWAYS);
  await rig.takeOver(id);
  rig.say(id, 'Send it now.');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await call(mcp('helpdesk', 'send_reply')), 'asked every time');
  assert.equal(await call(mcp('helpdesk', 'save_draft')), 'went ahead');
});

test('a step that only reads runs reading commands in the sandbox, also under Full access', async t => {
  const {rig, id} = await open(t, {apps: {}, files: 'read'});
  const gate = (command: string) =>
    stageGate(rig.ctx, id).gate!({} as never, {
      decision: 'allow',
      action: {kind: 'exec', command, outsideSandbox: true},
    });

  assert.deepEqual(await gate('ls -la'), {
    decision: 'allow',
    action: {kind: 'exec', command: 'ls -la'},
    sandboxed: true,
  });

  assert.equal((await gate('pnpm publish'))!.decision, 'deny');

  // Moved on to a step without limits while the turn still runs: the first one's still hold.
  await rig.move(id, 'send');
  assert.equal((await gate('ls -la'))!.sandboxed, true);
  await rig.finish(id);
  assert.equal((await gate('ls -la'))!.sandboxed, undefined);
});

test('the question names the step its turn works for, and the answer goes there', async t => {
  const {rig, id} = await open(t);
  const own = stageRules(rig.ctx, id)!;
  const send = mcp('helpdesk', 'send_reply');
  await rig.move(id, 'send');
  const scope = own.scope(send);
  assert.deepEqual(scope, {id: 'draft', name: 'Draft'});

  // Answered once the turn that asked is over.
  await rig.finish(id);
  assert.equal(own.scope(send)!.name, 'Send');
  assert.ok(own.remember([ALWAYS], scope));
  const rulesOf = () =>
    rig.project.board.stages.map((s: any) => s.rules?.length ?? 0);

  assert.deepEqual(rulesOf(), [1, 0]);

  // For a step that is gone since, there is nothing to save, and it doesn't become a rule for everywhere.
  assert.ok(own.remember([ALWAYS], {id: 'gone', name: 'Gone'}));
  assert.deepEqual(rulesOf(), [1, 0]);
});

test('what was allowed for the last step ends with the card', async t => {
  const {rig, id, call} = await open(t);
  await rig.move(id, 'send');
  await rig.finish(id);
  const own = stageRules(rig.ctx, id)!;
  const send = mcp('helpdesk', 'send_reply');
  own.remember([ALWAYS], own.scope(send));
  assert.equal(await call(send), 'went ahead');

  await rig.tool(id, {action: 'move'});
  await rig.finish(id);
  assert.equal(rig.board(id).status, 'done');
  rig.say(id, 'And tell Bo as well.');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await call(send), 'asked');
  assert.equal(own.scope(send), undefined);
});
