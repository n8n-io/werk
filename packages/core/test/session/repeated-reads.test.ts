import assert from 'node:assert/strict';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';

import type {ModelMessage} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {ContextBudget} from '../../src/control/loop/context-budget.ts';
import {Session} from '../../src/index.ts';
import {
  modelView,
  withObservation,
  withResume,
} from '../../src/intelligence/memory/index.ts';
import {callsStep, tempSandbox, textStep} from '../helpers.ts';

const original = 'first version\n' + 'line of text\n'.repeat(400);
const updated = original.replace('first', 'later');

function read(
  id: string,
  value = original,
  file = 'a',
  name = 'read_file',
): ModelMessage[] {
  return [
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: id,
          toolName: name,
          input: {path: file},
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: id,
          toolName: name,
          output: {type: 'text', value},
        },
      ],
    },
  ];
}

test('each reference points to a full result, including after a change or revert', () => {
  const messages = [
    ...read('a'),
    ...read('b'),
    ...read('c'),
    ...read('d', updated),
    ...read('e', updated),
    ...read('f'),
  ];

  const before = structuredClone(messages);
  const view = modelView(messages);
  assert.deepEqual(messages, before);
  assert.deepEqual(view.slice(0, 6), modelView(messages.slice(0, 6)));
  assert.equal(view[1], messages[1]);
  for (const i of [3, 5])
    assert.match(JSON.stringify(view[i]), /toolCallId=\\"a/);
  assert.equal(view[7], messages[7]);
  assert.match(JSON.stringify(view[9]), /toolCallId=\\"d/);
  assert.equal(view[11], messages[11]);
});

test('keep distinct inputs, small reads, commands, errors and reminders in full', () => {
  for (const [output, name] of [
    ['small', 'read_file'],
    [original, 'run_command'],
    [original, 'call_tool'],
    ['Error: ' + original, 'search'],
    [original + '<system_reminder>Important</system_reminder>', 'list_files'],
  ] as const) {
    const messages = [
      ...read('a', output, 'same', name),
      ...read('b', output, 'same', name),
    ];

    assert.equal(modelView(messages), messages);
  }

  const messages = [...read('a'), ...read('b', original, 'other')];
  assert.equal(modelView(messages), messages);
});

test('a resume keeps the first visible copy of a read', () => {
  const messages: ModelMessage[] = [
    {role: 'user', content: 'Inspect.'},
    ...read('old'),
    withObservation(
      {role: 'assistant', content: 'Ready.'},
      {observations: 'Checked.', covers: 4, at: 0, tokens: 3, files: {}},
    ),
    withResume(
      {role: 'user', content: 'Verify.'},
      {observation: 3, from: 4, changed: []},
    ),
    ...read('new'),
    ...read('repeat'),
  ];

  const view = modelView(messages);
  assert.match(JSON.stringify(view[2]), /first version/);
  assert.match(JSON.stringify(view[4]), /toolCallId=\\"new/);
  assert.doesNotMatch(JSON.stringify(view), /toolCallId=\\"old/);
});

test('the budget counts a reference for pending and saved repeats', () => {
  const messages = read('a');
  const budget = new ContextBudget({
    messages,
    systemPrompt: () => '',
    contextWindow: () => 10_500,
  });

  budget.measure(10_000, messages.length);
  assert.equal(budget.nextRequestTokens(), 10_000);
  const repeated = read('b');
  const pending = budget.nextRequestTokens(repeated);
  assert.ok(pending > 10_000 && pending < 10_500);
  assert.ok(budget.nextRequestTokens(read('b', updated)) > 10_500);
  messages.push(...repeated);
  assert.equal(budget.nextRequestTokens(), pending);
  assert.ok(budget.overLimit() < 0);
});

test('a real file read still runs twice and history can recover the full result', async t => {
  const {sandbox, dir} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  writeFileSync(path.join(dir, 'a'), original);
  const model = new MockLanguageModelV4({
    doStream: [
      callsStep(['read_file', {path: 'a'}, 'one']),
      callsStep(['read_file', {path: 'a'}, 'two']),
      callsStep(['read_history', {toolCallId: 'two'}, 'recall']),
      textStep('done'),
    ],
  });

  const outputs: string[] = [];
  const session = new Session({
    model,
    sandbox,
    memory: true,
    onEvent: e => {
      if (e.type === 'tool.finished' && e.output) outputs.push(e.output);
    },
  });

  t.after(() => session.dispose());
  assert.equal((await session.run('Read twice.')).status, 'completed');
  assert.equal(outputs.length, 3);
  for (const text of outputs) assert.match(text, /first version/);
  const request = JSON.stringify(model.doStreamCalls[2]?.prompt);
  assert.equal(request.match(/first version/g)?.length, 1);
  assert.match(request, /Identical to the full result/);
  assert.equal(
    JSON.stringify(model.doStreamCalls[3]?.prompt).match(/first version/g)
      ?.length,
    2,
  );

  assert.doesNotMatch(
    JSON.stringify(session.history),
    /Identical to the full result/,
  );
});
