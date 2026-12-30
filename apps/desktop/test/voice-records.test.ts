import assert from 'node:assert/strict';
import {test} from 'node:test';

import {resolveVoiceModel} from '../src/renderer/src/features/voice/voice-models.ts';
import {createVoiceRecords} from '../src/renderer/src/features/voice/voice-records.ts';
import {voiceVocabulary} from '../src/renderer/src/features/voice/voice-turn-prompt.ts';
import type {VoiceAppSnapshot} from '../src/renderer/src/features/voice/voice-types.ts';

function setup() {
  const saved: Record<string, unknown>[] = [];
  const tasks = [
    {
      id: 'a',
      title: 'Call Priya about the invoice',
      completed: false,
      plannedFor: null,
    },
    {id: 'b', title: 'Book the train', completed: false, plannedFor: 'today'},
  ];

  const records = createVoiceRecords({
    todosCreate: async (input: Record<string, unknown>) => {
      saved.push(input);

      return {plannedFor: null, ...input};
    },
    todosUpdate: async (input: Record<string, unknown>) => {
      saved.push(input);

      return input;
    },
    todosSnapshot: async () => ({tasks}),
    memoryApply: async (scope: unknown, change: {fields: unknown}) => {
      saved.push({scope, change});

      return change.fields;
    },
    memoryFind: async () => [{text: 'Likes short answers'}],
    listBots: async () => ({bots: [{name: 'Standup'}]}),
    mcp: async () => ({servers: [{name: 'linear'}, {name: 'slack'}]}),
    saveBot: async (_id: null, input: Record<string, unknown>) => {
      saved.push(input);

      return {...input, routines: []};
    },
  } as unknown as Parameters<typeof createVoiceRecords>[0]);

  return {records, saved};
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

test('a bot gets its schedule and says which apps are not connected', async () => {
  const {records, saved} = setup();

  const made = await records.createBot({
    name: 'Overdue',
    job: 'You watch my issues.',
    apps: ['Linear', 'Jira'],
    routine: {
      prompt: 'What is overdue?',
      schedule: {kind: 'weekly', day: 5, time: '15:00'},
    },
  });

  assert.equal(made.ok, true);
  assert.match(made.detail ?? '', /Jira/);
  assert.doesNotMatch(made.detail ?? '', /Linear/);
  assert.deepEqual(saved[0]?.mcpServers, ['linear']);
  assert.equal(saved[0]?.policy, 'ask');

  const twice = await records.createBot({name: 'standup', job: 'x', apps: []});
  const wrong = await records.createBot({
    name: 'New',
    job: 'x',
    apps: [],
    routine: {prompt: 'x', schedule: {kind: 'daily', time: 'nine'}},
  });

  assert.deepEqual([twice.ok, wrong.ok, saved.length], [false, false, 1]);
});

test('a bot is not made until it is clear which apps it needs', async () => {
  const {records, saved} = setup();
  const unclear = {name: 'Overdue', job: 'You watch my Linear issues.'};

  const made = await records.createBot(
    unclear as Parameters<typeof records.createBot>[0],
  );

  assert.equal(made.ok, false);
  assert.match(made.detail ?? '', /apps/);
  assert.equal(saved.length, 0);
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
