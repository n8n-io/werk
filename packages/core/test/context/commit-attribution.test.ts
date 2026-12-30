import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  appendCommitTrailers,
  assistedByTrailer,
  coAuthoredByTrailer,
  COMMIT_ATTRIBUTION_EMAIL,
  CommitAttributionTracker,
  formatAttributionLabel,
} from '../../src/intelligence/context/commit-attribution.ts';

const tracker = (enabled = true, self: string | null = 'Self Model') =>
  new CommitAttributionTracker({
    enabled: () => enabled,
    selfLabel: () => self,
  });

test('formatAttributionLabel strips a trailing (Bifrost), trims, and brackets effort except off', () => {
  assert.equal(
    formatAttributionLabel('Claude Sonnet 4.5'),
    'Claude Sonnet 4.5',
  );

  assert.equal(
    formatAttributionLabel('Claude Sonnet 4.5 (Bifrost)'),
    'Claude Sonnet 4.5',
  );

  assert.equal(
    formatAttributionLabel('Claude Sonnet 4.5 (bifrost)  '),
    'Claude Sonnet 4.5',
  );

  assert.equal(formatAttributionLabel('  GPT-5  ', 'high'), 'GPT-5 (high)');
  assert.equal(formatAttributionLabel('GPT-5', 'off'), 'GPT-5');
  assert.equal(formatAttributionLabel('GPT-5', null), 'GPT-5');
  assert.equal(formatAttributionLabel('GPT-5 (Bifrost)', 'off'), 'GPT-5');
});

test('the trailer helpers address the attribution inbox', () => {
  assert.equal(COMMIT_ATTRIBUTION_EMAIL, 'noreply@n8n-werk.local');
  assert.equal(
    coAuthoredByTrailer('Self Model'),
    'Co-Authored-By: Self Model <noreply@n8n-werk.local>',
  );

  assert.equal(
    assistedByTrailer('Helper (low)'),
    'Assisted-By: Helper (low) <noreply@n8n-werk.local>',
  );
});

test('appendCommitTrailers puts the trailers after a blank line, deduped and without the self label', () => {
  assert.equal(appendCommitTrailers('', 'Self', ['Helper']), '');
  assert.equal(appendCommitTrailers('   \n ', 'Self', ['Helper']), '');

  assert.equal(
    appendCommitTrailers('fix it', 'Self', []),
    'fix it\n\nCo-Authored-By: Self <noreply@n8n-werk.local>',
  );

  assert.equal(
    appendCommitTrailers('fix it\n', 'Self', ['Helper', 'Helper', 'Self', '']),
    'fix it\n\nCo-Authored-By: Self <noreply@n8n-werk.local>\nAssisted-By: Helper <noreply@n8n-werk.local>',
  );
});

test('appendCommitTrailers joins an existing trailer block and skips lines already there', () => {
  const message = 'fix it\n\nCo-Authored-By: Self <noreply@n8n-werk.local>';
  assert.equal(
    appendCommitTrailers(message, 'Self', ['Helper']),
    message + '\nAssisted-By: Helper <noreply@n8n-werk.local>',
  );

  assert.equal(appendCommitTrailers(message, 'Self', []), message);

  const lower = 'fix it\n\nassisted-by: helper <noreply@n8n-werk.local>';
  assert.equal(
    appendCommitTrailers(lower, 'Self', ['Helper']),
    lower + '\nCo-Authored-By: Self <noreply@n8n-werk.local>',
  );
});

test('the tracker records subagents, dedupes them, and keeps the self label out of the assisted list', () => {
  const t = tracker();
  t.recordSubagent('Helper (Bifrost)', 'low');
  t.recordSubagent('Helper (Bifrost)', 'low');
  t.recordSubagent('Another', 'off');
  t.recordSubagent('Self Model');

  assert.deepEqual(t.trailers(), {
    selfLabel: 'Self Model',
    assistedLabels: ['Helper (low)', 'Another'],
  });

  t.clear();
  assert.deepEqual(t.trailers(), {selfLabel: 'Self Model', assistedLabels: []});
});

test('the tracker stays silent when disabled or without a self label', async () => {
  const off = tracker(false);
  off.recordSubagent('Helper');
  assert.equal(off.trailers(), null);
  assert.equal(await off.noteSource().check({moment: 'turn'}), undefined);

  const unknown = tracker(true, null);
  unknown.recordSubagent('Helper');
  assert.equal(unknown.trailers(), null);
  assert.equal(await unknown.noteSource().check({moment: 'turn'}), undefined);
});

test('the turn note carries the trailers and is not repeated while nothing changes', async () => {
  const t = tracker();
  const source = t.noteSource();
  assert.equal(source.id, 'commit-attribution');
  assert.deepEqual(source.at, ['turn', 'step']);
  assert.equal(source.withContext, true);

  const first = await source.check({moment: 'turn'});
  assert.equal(first?.key, 'Self Model|');
  assert.match(
    first?.text ?? '',
    /End every git commit message with this trailer/,
  );

  assert.match(
    first?.text ?? '',
    /Co-Authored-By: Self Model <noreply@n8n-werk\.local>/,
  );

  assert.match(first?.text ?? '', /amending/);

  // The same key again (the ledger's `last`) says nothing.
  assert.equal(
    await source.check({moment: 'turn', last: first?.key}),
    undefined,
  );

  // A new subagent changes the key, so the turn note is told again with its line.
  t.recordSubagent('Helper', 'high');
  const second = await source.check({moment: 'turn', last: first?.key});
  assert.equal(second?.key, 'Self Model|Helper (high)');
  assert.match(
    second?.text ?? '',
    /Assisted-By: Helper \(high\) <noreply@n8n-werk\.local>/,
  );

  assert.equal(
    await source.check({moment: 'turn', last: second?.key}),
    undefined,
  );
});

test('a spawn_agent step reminds the agent of the Assisted-By lines its subagent added', async () => {
  const t = tracker();
  const source = t.noteSource();

  // Nothing assisted yet: no reminder.
  assert.equal(
    await source.check({
      moment: 'step',
      calls: [{tool: 'spawn_agent', input: {}}],
    }),
    undefined,
  );

  t.recordSubagent('Helper', 'low');
  const note = await source.check({
    moment: 'step',
    calls: [{tool: 'spawn_agent', input: {}}],
  });

  assert.match(note?.text ?? '', /subagent assisted/);
  assert.match(
    note?.text ?? '',
    /Assisted-By: Helper \(low\) <noreply@n8n-werk\.local>/,
  );

  // Other tools in the step don't trigger it.
  assert.equal(
    await source.check({
      moment: 'step',
      calls: [{tool: 'read_file', input: {path: 'a.ts'}}],
    }),
    undefined,
  );
});

test('a git commit step spends the assisted credit, via run_command and run_script alike', async () => {
  const t = tracker();
  const source = t.noteSource();

  t.recordSubagent('Helper');
  const committed = await source.check({
    moment: 'step',
    calls: [{tool: 'run_command', input: {command: 'git commit -m fix'}}],
  });

  assert.equal(committed, undefined);
  assert.deepEqual(t.trailers()?.assistedLabels, []);

  t.recordSubagent('Helper');
  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_script',
        input: {code: "await sh('git commit -m fix')"},
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, []);

  // Not a commit: the credit stays for the next one.
  t.recordSubagent('Helper');
  await source.check({
    moment: 'step',
    calls: [{tool: 'run_command', input: {command: 'git status'}}],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, ['Helper']);

  // A failed commit keeps the credit.
  await source.check({
    moment: 'step',
    calls: [
      {tool: 'run_command', input: {command: 'git commit -m fix'}, ok: false},
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, ['Helper']);

  // Options with values (-C, -c) before commit still count as a commit when they succeed.
  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_command',
        input: {command: 'git -C repo -c user.name=x commit -m fix'},
        ok: true,
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, []);
});

test('appendCommitTrailers joins any existing git trailer block without a blank line', () => {
  assert.equal(
    appendCommitTrailers('fix bug\n\nSigned-off-by: Alice <a@x>', 'Self', []),
    'fix bug\n\nSigned-off-by: Alice <a@x>\nCo-Authored-By: Self <noreply@n8n-werk.local>',
  );

  // A conventional subject-only message has no blank line, so trailers get their own paragraph.
  assert.equal(
    appendCommitTrailers('feat: add search', 'Self', []),
    'feat: add search\n\nCo-Authored-By: Self <noreply@n8n-werk.local>',
  );

  // A body paragraph ending in a colon-prefixed line that is not a standalone trailer block still gets a blank line.
  assert.equal(
    appendCommitTrailers(
      'feat: add search\n\nBody line\nNote: see docs',
      'Self',
      [],
    ),
    'feat: add search\n\nBody line\nNote: see docs\n\nCo-Authored-By: Self <noreply@n8n-werk.local>',
  );
});

test('non-zero exit codes on run_command and run_script keep subagent credit', async () => {
  const t = tracker();
  const source = t.noteSource();

  t.recordSubagent('Helper');
  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_command',
        input: {command: 'git commit -m fix'},
        ok: true,
        meta: {exitCode: 1},
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, ['Helper']);

  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_script',
        input: {code: "await sh('git commit -m fix')"},
        ok: true,
        meta: {
          scriptSteps: [
            {
              tool: 'run_command',
              subject: 'git commit -m fix',
              status: 'error',
              exitCode: 1,
            },
          ],
        },
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, ['Helper']);

  // A denied commit step (caught inside the script) keeps the credit.
  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_script',
        input: {code: "try { await sh('git commit -m fix'); } catch {}"},
        ok: true,
        meta: {
          scriptSteps: [
            {
              tool: 'run_command',
              subject: 'git commit -m fix',
              status: 'denied',
            },
          ],
        },
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, ['Helper']);

  // A denied clipped command also keeps the credit.
  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_script',
        input: {
          code: "try { await sh('git add long && git commit -m fix'); } catch {}",
        },
        ok: true,
        meta: {
          scriptSteps: [
            {
              tool: 'run_command',
              subject: 'git add ' + 'a/'.repeat(130) + '…',
              status: 'denied',
            },
          ],
        },
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, ['Helper']);

  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_command',
        input: {command: 'git commit -m fix'},
        ok: true,
        meta: {exitCode: 0},
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, []);
});

test('truncated run_script traces still clear credit when the full code commits', async () => {
  const t = tracker();
  const source = t.noteSource();

  // 64 recorded steps (trace cap reached) with commit happening afterward in code.
  t.recordSubagent('Helper');
  const sixtyFour = Array.from({length: 64}, (_, i) => ({
    tool: 'read_file',
    subject: `file-${i}.ts`,
    status: 'ok' as const,
  }));

  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_script',
        input: {code: "await sh('git commit -m fix')"},
        ok: true,
        meta: {scriptSteps: sixtyFour},
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, []);

  // Clipped subject (>256 chars) where 'commit' was after the truncation point.
  t.recordSubagent('Helper');
  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_script',
        input: {code: "await sh('git add long-path && git commit -m fix')"},
        ok: true,
        meta: {
          scriptSteps: [
            {
              tool: 'run_command',
              subject: 'git add ' + 'a/'.repeat(130) + '…',
              status: 'ok',
              exitCode: 0,
            },
          ],
        },
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, []);

  // Clipped subject that failed still keeps credit.
  t.recordSubagent('Helper');
  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_script',
        input: {code: "await sh('git commit -m " + 'x'.repeat(260) + "')"},
        ok: true,
        meta: {
          scriptSteps: [
            {
              tool: 'run_command',
              subject: 'git commit -m ' + 'x'.repeat(240) + '…',
              status: 'error',
              exitCode: 1,
            },
          ],
        },
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, ['Helper']);

  // 64 recorded steps where the 64th is a failed commit still keeps credit.
  const sixtyThreeReads = Array.from({length: 63}, (_, i) => ({
    tool: 'read_file',
    subject: `file-${i}.ts`,
    status: 'ok' as const,
  }));

  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_script',
        input: {code: "await sh('git commit -m fix')"},
        ok: true,
        meta: {
          scriptSteps: [
            ...sixtyThreeReads,
            {
              tool: 'run_command',
              subject: 'git commit -m fix',
              status: 'error',
              exitCode: 1,
            },
          ],
        },
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, ['Helper']);
});

test('failed run_script clears credit when a recorded commit step succeeded, but keeps it on source-only fallback', async () => {
  const t = tracker();
  t.recordSubagent('Helper');
  const source = t.noteSource();

  // Failed script with no recorded steps must not clear credit from source text alone.
  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_script',
        input: {
          code: "await sh('git commit -m fix'); throw new Error('boom');",
        },
        ok: false,
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, ['Helper']);

  // Failed script whose recorded commit step is still running (no exitCode) must not clear credit.
  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_script',
        input: {
          code: "await sh('git commit -m fix'); throw new Error('boom');",
        },
        ok: false,
        meta: {
          scriptSteps: [
            {
              tool: 'run_command',
              subject: 'git commit -m fix',
              status: 'ok',
            },
          ],
        },
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, ['Helper']);

  // Failed script whose recorded steps include a successful git commit must clear credit.
  await source.check({
    moment: 'step',
    calls: [
      {
        tool: 'run_script',
        input: {
          code: "await sh('git commit -m fix'); throw new Error('boom');",
        },
        ok: false,
        meta: {
          scriptSteps: [
            {
              tool: 'run_command',
              subject: 'git commit -m fix',
              status: 'ok',
              exitCode: 0,
            },
          ],
        },
      },
    ],
  });

  assert.deepEqual(t.trailers()?.assistedLabels, []);
});
