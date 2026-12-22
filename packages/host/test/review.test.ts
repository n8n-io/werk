import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {EMPTY_REVIEW} from '@n8n-werk/protocol/host-api/review';

import {
  compactDiff,
  numberedDiff,
  readReview,
  writeReview,
} from '../src/threads/review.ts';

test('a saved review reads back, and a missing or broken one reads as empty', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'review-'));
  t.after(() => rm(dir, {recursive: true, force: true}));

  assert.deepEqual(await readReview(dir), EMPTY_REVIEW);

  const state = {
    viewed: ['src/a.ts'],
    comments: [
      {
        id: 'c1',
        path: 'src/a.ts',
        side: 'new' as const,
        startLine: 2,
        endLine: 3,
        anchor: 3,
        code: 'x\ny',
        text: 'Rename this',
        at: 5,
      },
    ],
    quotes: [
      {
        id: 'q1',
        kind: 'reply' as const,
        label: 'Agent’s reply',
        heading: 'On your reply',
        quote: 'It retries forever.',
        comment: 'Cap it.',
        anchor: {itemId: 'a1', start: 4, text: 'It retries forever.'},
        at: 6,
      },
      {
        id: 'q2',
        kind: 'file' as const,
        label: '`src/a.ts` · lines 2–3',
        heading: 'On `src/a.ts`, lines 2–3',
        quote: '',
        code: {text: 'x\ny', lang: 'ts', path: 'src/a.ts', startLine: 2},
        comment: '',
        at: 7,
      },
    ],
    guide: {
      fingerprint: '1-abc',
      steps: [
        {
          id: 's1',
          title: 'Core',
          why: 'Because.',
          supporting: false,
          files: [{path: 'src/a.ts', note: 'The change.'}],
        },
      ],
    },
    asks: [{id: 'q1', question: 'Why?', stepId: 's1', answer: 'So.'}],
    findings: {
      fingerprint: '1-abc',
      summary: 'One bug.',
      findings: [
        {
          id: 'f1',
          path: 'src/a.ts',
          startLine: 2,
          endLine: 3,
          severity: 'must' as const,
          title: 'Retries never stop',
          comment: 'Cap them.',
          decision: 'added' as const,
          commentId: 'c1',
        },
      ],
    },
    agentReview: {
      reviewThreadId: 't-review',
      fingerprint: '1-abc',
      paths: ['src/a.ts'],
      startedAt: 1,
      status: 'done' as const,
      activity: ['Read src/a.ts'],
    },
  };

  await writeReview(dir, state);
  assert.deepEqual(await readReview(dir), state);

  // Saved before reviews had findings, or quotes.
  const {findings: _, agentReview: __, quotes: ___, ...older} = state;
  await writeFile(join(dir, 'review.json'), JSON.stringify(older));
  assert.deepEqual(await readReview(dir), {
    ...older,
    quotes: [],
    findings: null,
    agentReview: null,
  });

  await writeFile(join(dir, 'review.json'), '{not json');
  assert.deepEqual(await readReview(dir), EMPTY_REVIEW);
});

test('compactDiff keeps the changed lines with a little context', () => {
  const before = ['a', 'b', 'c', 'd', 'e', 'f'].join('\n');
  const after = ['a', 'b', 'c', 'D', 'e', 'f'].join('\n');
  const out = compactDiff(before, after);

  assert.match(out, /^@@ line 4 @@/);
  assert.match(out, /^- d$/m);
  assert.match(out, /^\+ D$/m);
  assert.match(out, /^ {2}c$/m);
  assert.match(out, /^ {2}e$/m);
});

test('numberedDiff numbers kept and added lines as they are now, and cuts long unchanged runs', () => {
  const lines = Array.from({length: 20}, (_, i) => `l${i + 1}`);
  const after = [...lines];
  after.splice(2, 1, 'L3'); // line 3 changed
  after.splice(15, 0, 'new'); // a line added as line 16
  const out = numberedDiff(lines.join('\n'), after.join('\n')).split('\n');

  assert.ok(out.includes('-    l3'));
  assert.ok(out.includes('+  3 L3'));
  assert.ok(out.includes('   6 l6'));
  assert.ok(out.includes('+ 16 new'));
  assert.ok(out.includes('  17 l16'));
  // The unchanged middle between the two changes is cut, not listed or marked as changed.
  assert.ok(!out.some(l => l.endsWith(' l10')));
  assert.ok(out.includes('…'));
});
