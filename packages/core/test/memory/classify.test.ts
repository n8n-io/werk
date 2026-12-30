import assert from 'node:assert/strict';
import {test} from 'node:test';

import {MockLanguageModelV4} from 'ai/test';

import {
  alignLabels,
  classifyCandidates,
} from '../../src/intelligence/memory/classify.ts';

const memory = [{id: 'e1'}, {id: 'e2'}];

test('labels come back in item order with sameAs as an entry id', () => {
  const labels = alignLabels(
    [
      {
        index: 2,
        kind: 'measurement',
        about: 'workspace',
        sameAs: 0,
        why: ' one run ',
      },
      {
        index: 1,
        kind: 'convention',
        about: 'elsewhere',
        sameAs: 2,
        why: 'restates',
      },
    ],
    2,
    memory,
  );

  assert.deepEqual(labels, [
    {kind: 'convention', about: 'elsewhere', why: 'restates', sameAs: 'e2'},
    {kind: 'measurement', about: 'workspace', why: 'one run'},
  ]);
});

test('a reply that misses, repeats or invents an item is refused', () => {
  const l = (index: number) => ({
    index,
    kind: 'convention' as const,
    about: 'workspace' as const,
    sameAs: 0,
    why: '',
  });

  assert.throws(() => alignLabels([l(1)], 2, memory));
  assert.throws(() => alignLabels([l(1), l(1)], 2, memory));
  assert.throws(() => alignLabels([l(1), l(3)], 2, memory));
});

test('a label keeps a mixed flag and a usable topic', () => {
  const [mixed, plain] = alignLabels(
    [
      {
        index: 1,
        kind: 'structure',
        about: 'workspace',
        sameAs: 0,
        mixed: true,
        topic: 'Git Workflow',
        why: '',
      },
      {
        index: 2,
        kind: 'convention',
        about: 'workspace',
        sameAs: 0,
        mixed: false,
        topic: ' -- ',
        why: '',
      },
    ],
    2,
    memory,
  );

  assert.equal(mixed!.mixed, true);
  assert.equal(mixed!.topic, 'git-workflow');
  assert.equal(plain!.mixed, undefined);
  assert.equal(plain!.topic, undefined);
});

test('many statements are labelled in several calls, back in their order', async () => {
  const model = new MockLanguageModelV4({
    doGenerate: async ({prompt}) => {
      const text = JSON.stringify(prompt);
      const n = [...text.matchAll(/\\n(\d+)\. \[workspace\] s(\d+)/g)];
      const labels = n.map(([, i, s]) => ({
        index: Number(i),
        kind: 'convention',
        about: 'workspace',
        system: '',
        sameAs: 0,
        relation: 'new',
        lasting: false,
        when: [],
        short: '',
        mixed: false,
        topic: 'testing',
        cues: [],
        why: `s${s}`,
      }));

      return {
        content: [{type: 'text', text: JSON.stringify({labels})}],
        finishReason: {unified: 'stop', raw: 'stop'},
        usage: {
          inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
          outputTokens: {total: 5, text: 5, reasoning: 0},
        },
        warnings: [],
      };
    },
  });

  const items = Array.from({length: 40}, (_, i) => ({
    text: `s${i}`,
    scope: 'workspace' as const,
  }));

  const result = await classifyCandidates({
    model: {model},
    items,
    memory: [],
  });

  assert.equal(model.doGenerateCalls.length, 4);
  assert.deepEqual(
    result.labels.map(l => l.why),
    items.map(i => i.text),
  );

  assert.equal(result.usage.inputTokens, 40);
});

test('a batch whose reply cannot be read is asked again in two halves', async () => {
  let calls = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async ({prompt}) => {
      calls++;
      const text = JSON.stringify(prompt);
      const n = [...text.matchAll(/\\n(\d+)\. \[workspace\] s(\d+)/g)];
      const labels = n.map(([, i, s]) => ({
        index: Number(i),
        kind: 'convention',
        about: 'workspace',
        system: '',
        sameAs: 0,
        relation: 'new',
        lasting: false,
        when: [],
        short: '',
        mixed: false,
        topic: 'testing',
        cues: [],
        why: `s${s}`,
      }));

      return {
        // The first, whole-batch reply is cut off mid-object.
        content: [
          {
            type: 'text',
            text:
              calls === 1
                ? JSON.stringify({labels}).slice(0, 40)
                : JSON.stringify({labels}),
          },
        ],
        finishReason: {unified: 'stop', raw: 'stop'},
        usage: {
          inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
          outputTokens: {total: 5, text: 5, reasoning: 0},
        },
        warnings: [],
      };
    },
  });

  const items = Array.from({length: 6}, (_, i) => ({
    text: `s${i}`,
    scope: 'workspace' as const,
  }));

  const failed: string[] = [];
  const result = await classifyCandidates({
    model: {model, onCall: c => c.ok || failed.push(c.error ?? '')},
    items,
    memory: [],
  });

  assert.equal(model.doGenerateCalls.length, 3);
  assert.equal(failed.length, 1);
  assert.match(failed[0]!, /finish: stop/);
  assert.deepEqual(
    result.labels.map(l => l.why),
    items.map(i => i.text),
  );
});

test('a sameAs outside the memory list is ignored', () => {
  const [label] = alignLabels(
    [{index: 1, kind: 'gotcha', about: 'workspace', sameAs: 9, why: ''}],
    1,
    memory,
  );

  assert.equal(label!.sameAs, undefined);
});
