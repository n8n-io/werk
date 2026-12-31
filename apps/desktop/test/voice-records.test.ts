import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {VoiceAppToolRequest} from '../src/renderer/src/features/voice/voice-app-tool.ts';
import {createConsent} from '../src/renderer/src/features/voice/voice-consent.ts';
import {resolveVoiceModel} from '../src/renderer/src/features/voice/voice-models.ts';
import {createVoiceRecords} from '../src/renderer/src/features/voice/voice-records.ts';
import {voiceVocabulary} from '../src/renderer/src/features/voice/voice-turn-prompt.ts';
import type {VoiceAppSnapshot} from '../src/renderer/src/features/voice/voice-types.ts';

const first = {turn: 1, confirmed: false};
const yes = {turn: 2, confirmed: true};

function setup() {
  const saved: Record<string, unknown>[] = [];
  const tools: VoiceAppToolRequest[] = [];
  const removed: string[] = [];

  const linked: unknown[] = [];
  /** What fails right now. */
  const broken = new Set<'update' | 'link'>();

  const tasks: {
    id: string;
    source: string;
    title: string;
    notes?: string;
    completed: boolean;
    plannedFor: string | null;
    checklist: object[];
    linkedThreadId?: string;
    dismissed?: boolean;
  }[] = [
    {
      id: 'a',
      source: 'local',
      title: 'Call Priya about the invoice',
      completed: false,
      plannedFor: null,
      checklist: [],
    },
    {
      id: 'b',
      source: 'local',
      title: 'Book the train',
      notes: 'Window seat',
      completed: false,
      plannedFor: 'today',
      checklist: [{id: 'c1', text: 'Seat', done: true}],
      linkedThreadId: 'th1',
    },
  ];

  const bots: Record<string, unknown>[] = [
    {
      id: 'b1',
      name: 'Standup',
      job: 'You sum up threads.',
      mcpServers: [],
      routines: [
        {
          id: 'r1',
          prompt: 'Sum up',
          schedule: {kind: 'daily', time: '09:00'},
          enabled: true,
          nextRunAt: 1,
          lastRunAt: null,
        },
      ],
      triggers: [],
    },
  ];

  const records = createVoiceRecords({
    consent: createConsent(),
    appTool: async request => {
      tools.push(request);

      if (request.input.action === 'create') {
        bots.push({
          id: 'new',
          name: request.input.name,
          job: request.input.job,
          mcpServers: request.input.apps,
          routines: (request.input.routines as object[]).map(r => ({
            enabled: true,
            nextRunAt: 1,
            ...r,
          })),
          triggers: (request.input.triggers as {prompt: string}[]).map(x => ({
            enabled: true,
            ...x,
          })),
        });
      }

      return {ok: true, summary: 'Saved'};
    },
    host: {
      todosCreate: async (input: Record<string, unknown>) => {
        saved.push(input);

        return {id: 'made', plannedFor: null, ...input};
      },
      todosUpdate: async (input: Record<string, unknown>) => {
        if (broken.has('update')) throw new Error('Could not save');
        saved.push(input);

        return {title: 'Book the train', ...input};
      },
      todosDelete: async (id: string) => {
        removed.push(id);
      },
      linkThreadTask: async (...args: unknown[]) => {
        if (broken.has('link')) throw new Error('Thread not found');
        linked.push(args);
      },
      todosSnapshot: async () => ({tasks}),
      memoryApply: async (
        scope: unknown,
        change: {fields?: unknown; entryId?: string},
      ) => {
        if (change.entryId) removed.push(change.entryId);
        saved.push({scope, change});

        return change.fields;
      },
      memoryFind: async () => [
        {id: 'm1', scope: {kind: 'user'}, text: 'Likes short answers'},
      ],
      listBots: async () => ({bots}),
      deleteBot: async (id: string) => {
        removed.push(id);
      },
      mcp: async () => ({servers: [{name: 'linear'}, {name: 'slack'}]}),
    } as unknown as Parameters<typeof createVoiceRecords>[0]['host'],
  });

  return {records, saved, tools, removed, tasks, linked, broken};
}

test('a task keeps its day apart from its title, and a day it cannot read is refused', async () => {
  const {records, saved} = setup();

  const added = await records.addTask({title: 'Call Ana', day: '2027-01-01'});
  assert.equal(
    added.summary,
    'Added the task "Call Ana" for Friday, January 1',
  );

  assert.deepEqual(saved, [{title: 'Call Ana', plannedFor: '2027-01-01'}]);

  const refused = await records.addTask({title: 'Call Ana', day: 'Friday'});
  assert.equal(refused.ok, false);
  assert.equal(saved.length, 1);

  await records.updateTask('train', {day: 'none'});
  assert.deepEqual(saved[1], {id: 'b', plannedFor: null});

  // The date, since the word would still say tomorrow when the day comes.
  await records.updateTask('train', {day: 'tomorrow'});
  assert.match(String(saved[2]?.plannedFor), /^\d{4}-\d{2}-\d{2}$/);
});

test('only the task that clearly fits is ticked off', async () => {
  const {records, saved} = setup();

  assert.equal((await records.completeTask('call Priya')).ok, true);
  assert.deepEqual(saved, [{id: 'a', completed: true}]);

  const none = await records.completeTask('water the plants');
  assert.equal(none.ok, false);
  assert.match(none.detail ?? '', /Book the train/);
  assert.equal(saved.length, 1);
});

test('a name that fits two tasks changes neither and asks', async () => {
  const {records, saved, removed, tasks} = setup();

  tasks.push(
    {...tasks[0]!, id: 'c', title: 'Invoice A'},
    {...tasks[0]!, id: 'd', title: 'Invoice B'},
  );

  for (const answer of [
    await records.completeTask('invoice'),
    await records.updateTask('invoice', {day: 'none'}),
    await records.deleteTask('invoice', yes),
  ]) {
    assert.equal(answer.ok, false);
    assert.match(answer.detail ?? '', /Invoice A; Invoice B/);
  }

  assert.deepEqual([saved, removed], [[], []]);
  assert.equal((await records.completeTask('Invoice B')).ok, true);
  assert.deepEqual(saved, [{id: 'd', completed: true}]);
});

test('a yes to delete one task does not delete another with the same name', async () => {
  const {records, removed, tasks} = setup();
  await records.deleteTask('Book the train', first);
  tasks[1]!.id = 'another';
  assert.equal((await records.deleteTask('Book the train', yes)).ok, false);
  assert.deepEqual(removed, []);
});

test('a bot is made with its apps and says which are not connected', async () => {
  const {records, tools} = setup();

  const made = await records.createBot(
    {
      name: 'Overdue',
      job: 'You watch my issues.',
      apps: ['Linear', 'Jira'],
      routines: [
        {
          prompt: 'What is overdue?',
          schedule: {kind: 'weekly', day: 5, time: '15:00'},
        },
      ],
    },
    first,
  );

  assert.equal(made.ok, true);
  assert.match(made.detail ?? '', /Jira/);
  assert.doesNotMatch(made.detail ?? '', /Linear|only works when/);
  assert.equal(tools[0]?.tool, 'werk_bots');
  assert.deepEqual(tools[0]?.input.apps, ['linear']);
});

test('a bot that never starts by itself is not reported as one that does', async () => {
  const {records, tools} = setup();
  const idle = {
    name: 'Watchdog',
    job: 'Tell me when a thread fails.',
    apps: [],
  };

  const plain = await records.createBot(idle, first);
  assert.match(plain.detail ?? '', /only works when someone writes to it/);

  const watching = await records.createBot(
    {
      ...idle,
      name: 'Guard',
      triggers: [
        {
          event: 'thread.finished',
          match: {status: ['failed']},
          prompt: 'Tell me which.',
        },
      ],
    },
    first,
  );

  assert.match(watching.summary, /one trigger on/);
  assert.equal(watching.detail, '');

  assert.deepEqual(tools[1]?.input.triggers, [
    {
      prompt: 'Tell me which.',
      when: {
        source: 'loop',
        event: 'thread.finished',
        match: {status: ['failed']},
      },
    },
  ]);
});

test('a bot is not made until it is clear which apps it needs', async () => {
  const {records, tools} = setup();

  const made = await records.createBot(
    {name: 'Overdue', job: 'You watch my Linear issues.'},
    first,
  );

  assert.equal(made.ok, false);
  assert.match(made.detail ?? '', /apps/);
  assert.equal(tools.length, 0);
});

test('a bot is changed by name, with the ids that keep its routines', async () => {
  const {records, tools} = setup();
  const bot = await records.getBot('standup');
  const {routines} = bot.data as {
    routines: {id: string; prompt: string; schedule: unknown}[];
  };

  await records.updateBot(
    'standup',
    {
      routines: routines.map(r => ({
        ...r,
        schedule: {kind: 'weekdays', time: '09:30'},
      })),
    },
    first,
  );

  assert.deepEqual(tools[0]?.input, {
    action: 'update',
    bot: 'b1',
    routines: [
      {
        id: 'r1',
        prompt: 'Sum up',
        schedule: {kind: 'weekdays', time: '09:30'},
        enabled: true,
      },
    ],
  });
});

test('deleting waits until the user spoke again and said yes', async () => {
  const {records, removed} = setup();

  // The model says yes for them in the same breath.
  const rushed = await records.deleteTask('train', {turn: 1, confirmed: true});
  assert.equal(rushed.ok, false);
  assert.match(rushed.summary, /needs a yes/);
  assert.deepEqual(removed, []);

  assert.equal((await records.deleteTask('train', yes)).ok, true);
  assert.equal((await records.forget('short answers', first)).ok, false);

  // A yes to one thing is not a yes to another.
  assert.equal((await records.deleteTask('Priya', yes)).ok, false);
  assert.deepEqual(removed, ['b']);
});

test('what voice deletes can be brought back, latest first', async () => {
  const {records, saved, linked} = setup();
  await records.deleteTask('train', first);
  await records.deleteTask('train', yes);
  await records.forget('short answers', {turn: 2, confirmed: false});
  await records.forget('short answers', {turn: 3, confirmed: true});

  assert.deepEqual(saved.at(-1)?.change, {
    kind: 'update',
    entryId: 'm1',
    fields: {},
    status: 'stale',
  });

  assert.match((await records.undo()).summary, /Likes short answers/);
  assert.deepEqual(saved.at(-1)?.change, {
    kind: 'update',
    entryId: 'm1',
    fields: {},
    status: 'active',
  });

  assert.match((await records.undo()).summary, /Book the train/);
  assert.deepEqual(saved.slice(-2), [
    {
      title: 'Book the train',
      source: 'local',
      plannedFor: 'today',
      workspaceId: null,
      notes: 'Window seat',
    },
    {id: 'made', checklist: [{id: 'c1', text: 'Seat', done: true}]},
  ]);

  assert.deepEqual(linked, [['th1', {source: 'local', ref: 'made'}]]);
  assert.equal((await records.undo()).ok, false, 'nothing is left');
});

test('a failed undo goes on where it stopped, and a deleted thread does not hold it up', async () => {
  const {records, saved, broken} = setup();
  await records.deleteTask('train', first);
  await records.deleteTask('train', yes);

  broken.add('update');
  await assert.rejects(records.undo());
  broken.delete('update');
  broken.add('link');

  const back = await records.undo();
  assert.equal(back.ok, true);
  assert.match(back.detail ?? '', /no longer linked/);

  assert.equal(
    saved.filter(s => 'title' in s && 'source' in s).length,
    1,
    'one task, however often it was tried',
  );

  assert.equal((await records.undo()).ok, false);
});

test('a task from another service is hidden here, never deleted there', async () => {
  const {records, saved, removed, tasks} = setup();

  tasks.push({
    id: 'linear:ENG-1',
    source: 'linear',
    title: 'Fix the export',
    completed: false,
    plannedFor: null,
    checklist: [],
  });

  const hidden = await records.deleteTask('export', first);
  assert.equal(hidden.ok, true);
  assert.match(hidden.detail ?? '', /still in the service/);
  assert.deepEqual(saved, [{id: 'linear:ENG-1', dismissed: true}]);
  assert.deepEqual(removed, []);

  tasks.at(-1)!.dismissed = true;
  assert.doesNotMatch(JSON.stringify(await records.listTasks()), /export/);
  assert.equal((await records.completeTask('export')).ok, false);

  await records.undo();
  assert.deepEqual(saved.at(-1), {id: 'linear:ENG-1', dismissed: false});
});

test('a bot is never deleted by voice, whatever was said', async () => {
  const {records, removed} = setup();
  const answer = await records.deleteBot('standup');
  assert.equal(answer.ok, false);
  assert.match(answer.detail ?? '', /offer to pause/);
  assert.deepEqual(removed, []);
});

test('speech recognition gets names, not whole titles that would pull other words toward them', () => {
  const words = voiceVocabulary({
    projects: [{id: 'p', name: 'home-base'}],
    bots: [{id: 'b', name: 'Release Radar'}],
    models: [],
    threads: [
      {title: 'Fix OAuth refresh loop'},
      {title: 'Voice control for everything'},
    ],
  } as unknown as VoiceAppSnapshot);

  assert.ok(
    ['home-base', 'Release Radar', 'OAuth'].every(w => words.includes(w)),
  );

  assert.ok(!words.some(w => /voice|everything|refresh/i.test(w)));
});

test('OpenAI voice uses speech recognition with a model that reads it, unless another is picked', () => {
  assert.equal(resolveVoiceModel(null, [], ['openai']).kind, 'turns');
  assert.equal(resolveVoiceModel('openai/gpt-realtime-2.1').kind, 'realtime');
});
