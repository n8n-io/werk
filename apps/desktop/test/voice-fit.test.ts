import assert from 'node:assert/strict';
import {test} from 'node:test';

import {fitResult} from '../src/renderer/src/features/voice/voice-fit.ts';

const size = (value: unknown) => JSON.stringify(value).length;

test('what fits stays as it is', () => {
  const value = {name: 'Pins', url: 'https://example.com/a', list: [1, 2]};
  assert.deepEqual(fitResult(value, 5000), {...value});
});

test('a long answer keeps its shape and says what is missing', () => {
  const prs = Array.from({length: 40}, (_, n) => ({
    key: `werk#${n}`,
    title: 'Give agents the relevant context '.repeat(4),
    url: `https://github.com/n8n-io/werk/pull/${n}`,
    head: '70db4289f5743b9f82b5b013d247eed54f0fe0a4',
    checks: Array.from({length: 12}, (_x, c) => ({name: `check ${c}`})),
  }));

  const fitted = fitResult({prs}, 5000) as {prs: unknown[]};
  assert.ok(size(fitted) <= 5000);
  const [first] = fitted.prs as {key: string; url?: string; head?: string}[];
  assert.equal(first?.key, 'werk#0');
  assert.equal(first?.url, undefined);
  assert.equal(first?.head, undefined);
  const shown = fitted.prs.length - 1;
  assert.equal(fitted.prs.at(-1), `[${40 - shown} more not shown]`);
});

test('a long text is cut, and a value of any shape fits', () => {
  const text = fitResult('word '.repeat(4000), 3000) as string;
  assert.ok(text.endsWith('…') && text.length <= 3000);

  const wide = Object.fromEntries(
    Array.from({length: 900}, (_, n) => [`field ${n}`, 'x'.repeat(50)]),
  );

  assert.ok(size(fitResult(wide, 3000)) <= 3000);

  const quotes = Object.fromEntries(
    Array.from({length: 900}, (_, n) => [`"${n}"`, '"\\"'.repeat(20)]),
  );

  assert.ok(size(fitResult(quotes, 3000)) <= 3000);
});
