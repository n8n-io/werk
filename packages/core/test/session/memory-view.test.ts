import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ModelMessage} from 'ai';

import type {Observation} from '../../src/intelligence/memory/index.ts';
import {
  modelView,
  resumeFrom,
  withObservation,
  withResume,
} from '../../src/intelligence/memory/index.ts';

const observation = (covers: number): Observation =>
  ({
    observations: '* 🔴 Agent ran the build',
    tokens: 10,
    covers,
    at: 0,
    files: {},
  }) as unknown as Observation;

/** A turn whose observation was written partway through (after a tool result), then a later turn. */
function thread(): ModelMessage[] {
  return [
    {role: 'user', content: 'build it'},
    {
      role: 'assistant',
      content: [
        {type: 'tool-call', toolCallId: 'c1', toolName: 'run', input: {}},
      ],
    },
    withObservation(
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'run',
            output: {type: 'text', value: 'LOG'},
          },
        ],
      },
      observation(3),
    ),
    {role: 'assistant', content: 'Built.'},
    {role: 'user', content: 'next question'},
  ];
}

test('an observation written partway through a turn can be resumed from on a later turn', () => {
  const messages = thread();
  assert.equal(resumeFrom(messages, 3), 3);
  messages[4] = withResume(messages[4]!, {
    from: 3,
    observation: 2,
    changed: [],
  });

  const sent = JSON.stringify(modelView(messages));
  assert.doesNotMatch(sent, /LOG/);
  assert.match(sent, /Agent ran the build/);
  assert.match(sent, /Built\./);
  assert.match(sent, /next question/);
  // The turn the observations stopped in is over, so the model isn't told it's partway through it.
  assert.doesNotMatch(sent, /partway through/);
});

test("a resume can't start in the middle of a step", () => {
  assert.equal(resumeFrom(thread(), 2), undefined);
  assert.equal(resumeFrom(thread(), 5), undefined);
});

test('the files written before a resume point are listed again when only an early message changed', () => {
  const wrote = (path: string) =>
    [
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: path,
            toolName: 'write_file',
            input: {path},
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: path,
            toolName: 'write_file',
            output: {type: 'text', value: 'ok'},
          },
        ],
      },
    ] as ModelMessage[];

  const messages = [
    {role: 'user', content: 'build it'} as ModelMessage,
    ...wrote('first.ts'),
    ...wrote('second.ts'),
    withResume(
      {role: 'user', content: 'next question'},
      {from: 5, observation: 4, changed: []},
    ),
  ];

  messages[4] = withObservation(messages[4]!, observation(5));
  const told = (m: ModelMessage[]) => JSON.stringify(modelView(m)[0]);
  assert.match(told(messages), /first\.ts/);

  // The messages next to the resume point are still the very same ones.
  const edited = told(messages.toSpliced(1, 2, ...wrote('other.ts')));
  assert.match(edited, /other\.ts/);
  assert.doesNotMatch(edited, /first\.ts/);
});
