import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {
  alreadyFolded,
  foldForSave,
  foldThread,
  type LogEntry,
} from '../src/data/runs/log-entry.ts';
import {ThreadFiles} from '../src/stores/workspace/thread-files.ts';
import {
  FileThreadLog,
  type ThreadLog,
} from '../src/stores/workspace/thread-log.ts';
import type {History} from '../src/stores/workspace/types.ts';

type Message = History[number];

const user = (text: string): Message => ({role: 'user', content: text});
const assistant = (text: string): Message => ({
  role: 'assistant',
  content: text,
});

const started = (seq: number, text = 'hi'): CoreEvent => ({
  type: 'turn.started',
  sessionId: 't',
  seq,
  text,
});

const delta = (seq: number, text: string): CoreEvent => ({
  type: 'assistant.delta',
  sessionId: 't',
  seq,
  text,
});

const finished = (seq: number): CoreEvent => ({
  type: 'turn.finished',
  sessionId: 't',
  seq,
  status: 'completed',
  usage: {inputTokens: 0, outputTokens: 0},
});

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'werk-checkpoint-resilience-'));
}

test('foldThread stops cleanly before an out-of-range checkpoint and keeps the valid prefix', () => {
  const saved = {
    history: [user('one'), assistant('two')],
    events: [started(0, 'one'), delta(1, 'two'), finished(2)],
  };

  const entries: LogEntry[] = [
    {
      kind: 'reply',
      checkpoint: {at: 2, messages: [user('three')], pending: []},
      events: [started(3, 'three')],
    },
    {
      kind: 'reply',
      checkpoint: {at: 10, messages: [assistant('unreachable')], pending: []},
      toSeq: 0,
      events: [delta(4, 'should-not-apply')],
    },
    {
      kind: 'end',
      events: [finished(5)],
    },
  ];

  const folded = foldThread(saved, entries);
  assert.equal(folded.incomplete, true);
  assert.equal(folded.history.length, 3);
  assert.deepEqual(
    folded.events.map(e => e.seq),
    [0, 1, 2, 3],
  );

  assert.notEqual(folded.open, undefined);
});

test('foldThread rejects negative checkpoint index without mutating history', () => {
  const saved = {
    history: [user('one'), assistant('two')],
    events: [started(0, 'one'), delta(1, 'two'), finished(2)],
  };

  const folded = foldThread(saved, [
    {
      kind: 'reply',
      checkpoint: {at: -1, messages: [user('bad')], pending: []},
      events: [started(3, 'bad')],
    },
  ]);

  assert.equal(folded.incomplete, true);
  assert.equal(folded.history.length, 2);
  assert.deepEqual(
    folded.events.map(e => e.seq),
    [0, 1, 2],
  );
});

test('ThreadFiles.load and peekHistory retry once when a concurrent fold shrinks history', async () => {
  const dir = tempDir();

  try {
    let readCount = 0;
    let stepsCount = 0;
    const compactedHistory = [user('summary'), assistant('final')];
    const compactedEvents = [started(0, 'hi'), delta(1, 'final'), finished(2)];

    const fakeLog: ThreadLog = {
      runs: {
        run: async () => null,
        entries: async () => {
          stepsCount++;

          // First read sees pre-fold steps whose first checkpoint assumed a 10-message history
          // before a later step compacted it down to 2 messages.
          if (stepsCount === 1) {
            return [
              {
                kind: 'reply',
                checkpoint: {at: 10, messages: [user('next')], pending: []},
                events: [started(10, 'next')],
              },
              {
                kind: 'summary',
                checkpoint: {at: 0, messages: compactedHistory, pending: []},
              },
            ];
          }

          // Second read sees the post-fold empty step log.
          return [];
        },
        put: async () => false,
        take: async () => null,
        renew: async () => null,
        append: async () => 'not-owner',
        appendIdle: async () => false,
        quit: async () => {},
        inbox: async () => [],
        withdraw: async () => false,
        work: async () => [],
        open: async () => [],
        heldIds: async () => [],
        disown: async () => {},
      },
      read: async () => {
        readCount++;

        // Saved file already has the compacted 2-message history.
        return {history: compactedHistory, events: compactedEvents};
      },
      write: async () => {},
      journal: async () => [],
      appendJournal: async () => {},
      clearJournal: async () => {},
      writtenElsewhere: async () => false,
      version: async () => readCount,
      eventsVersion: async () => String(readCount),
      size: async () => 128,
      remove: async () => {},
    };

    const files = new ThreadFiles(dir, fakeLog);
    const loaded = await files.load('t1');

    assert.equal(stepsCount, 2);
    assert.equal(readCount, 2);
    assert.equal(loaded.incomplete, undefined);
    assert.equal(loaded.history.length, 2);
    assert.deepEqual(loaded.events, compactedEvents);

    // Same concurrent-fold retry works for peekHistory.
    stepsCount = 0;
    const history = await files.peekHistory('t1');
    assert.equal(stepsCount, 2);
    assert.equal(history.length, 2);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('ThreadFiles.peekEvents degrades gracefully when saved file is missing behind an open run log', async () => {
  const dir = tempDir();

  try {
    const log = new FileThreadLog(dir);
    await log.write('t1', {
      history: [
        user('one'),
        assistant('two'),
        user('three'),
        assistant('four'),
      ],
      events: [started(0, 'one'), delta(1, 'two'), finished(2)],
    });

    await log.runs.put('t1', {messageId: 'm1', body: {text: 'five'}}, 'host');
    const taken = await log.runs.take('t1', 'host/p/1', 'host');
    assert.ok(taken);
    await log.runs.append('t1', 'host/p/1', taken.seq, {
      entries: [
        {
          kind: 'message',
          messageId: 'm1',
          checkpoint: {at: 4, messages: [user('five')], pending: []},
          events: [started(3, 'five')],
        },
      ],
    });

    // Simulate corrupt/missing saved thread file while the run log still expects history.length >= 4.
    rmSync(join(dir, 't1.json'));

    const files = new ThreadFiles(dir, log);
    const loaded = await files.load('t1');
    assert.equal(loaded.incomplete, true);
    assert.deepEqual(loaded.events, []);
    const events = await files.peekEvents('t1');
    assert.deepEqual(events, []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('FileRunStore recovers cleanly after a crash between folding a compacted thread file and updating run state', async () => {
  const dir = tempDir();

  try {
    const log = new FileThreadLog(dir);
    await log.write('t1', {
      history: [user('1'), assistant('2'), user('3'), assistant('4')],
      events: [started(0, '1'), delta(1, '2'), finished(2)],
    });

    await log.runs.put(
      't1',
      {messageId: 'm1', body: {text: 'compact'}},
      'host',
    );

    const taken = await log.runs.take('t1', 'host/p/1', 'host');
    assert.ok(taken);

    // Step 1 appends at index 4; step 2 compacts history down to 2 messages and finishes.
    await log.runs.append('t1', 'host/p/1', taken.seq, {
      entries: [
        {
          kind: 'message',
          messageId: 'm1',
          checkpoint: {at: 4, messages: [user('compact')], pending: []},
          events: [started(3, 'compact')],
        },
      ],
    });

    const runsDir = join(dir, 'runs');
    const preFinishRun = existsSync(join(runsDir, 't1.json'))
      ? readFileSync(join(runsDir, 't1.json'), 'utf8')
      : null;

    assert.ok(preFinishRun);

    // Finish normally, then simulate a crash right after t1.json was replaced with the compacted
    // history and before runs/t1.json was updated or runs/t1.log.jsonl was removed.
    const finishingEntry: LogEntry = {
      kind: 'end',
      checkpoint: {
        at: 0,
        messages: [user('summary'), assistant('done')],
        pending: [],
      },
      events: [delta(4, 'done'), finished(5)],
    };

    const parsedPre = JSON.parse(preFinishRun) as {
      run: {
        owner: string | null;
        ownerUntil: number;
        state: string;
        tries: number;
        place: string;
        nextSeq: number;
        foldedSeq: number;
        lastAt: number;
      };
      inbox: unknown[];
      taken: string[];
      log: {seq: number; owner: string}[];
      rev: number;
    };

    const afterFinish = {
      ...parsedPre,
      run: {
        ...parsedPre.run,
        owner: null,
        ownerUntil: 0,
        state: 'idle',
        tries: 0,
        nextSeq: parsedPre.run.nextSeq + 1,
        foldedSeq: parsedPre.run.nextSeq + 1,
      },
      log: [{seq: parsedPre.run.nextSeq, owner: 'host/p/1'}],
      rev: parsedPre.rev + 1,
    };

    // Write the already-compacted t1.json and leave runs/t1.json behind runs/t1.log.jsonl.
    writeFileSync(
      join(dir, 't1.json'),
      JSON.stringify({
        log: true,
        history: [user('summary'), assistant('done')],
        events: [
          started(0, '1'),
          delta(1, '2'),
          finished(2),
          started(3, 'compact'),
          delta(4, 'done'),
          finished(5),
        ],
      }),
    );

    const existingSteps = readFileSync(join(runsDir, 't1.log.jsonl'), 'utf8');
    writeFileSync(
      join(runsDir, 't1.log.jsonl'),
      `${existingSteps}${JSON.stringify({entries: [finishingEntry], kept: afterFinish})}\n`,
    );

    // Fresh process restart: loading and peeking must heal the run state instead of throwing.
    const restarted = new FileThreadLog(dir);
    const files = new ThreadFiles(dir, restarted);
    const loaded = await files.load('t1');

    assert.equal(loaded.history.length, 2);
    assert.equal(loaded.events.at(-1)?.type, 'turn.finished');
    assert.equal(existsSync(join(runsDir, 't1.log.jsonl')), false);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('FileThreadLog.write replacing an open turn removes leftover step log file', async () => {
  const dir = tempDir();

  try {
    const log = new FileThreadLog(dir);
    await log.runs.put('t1', {messageId: 'm1', body: {text: 'hello'}}, 'host');
    const taken = await log.runs.take('t1', 'host/p/1', 'host');
    assert.ok(taken);
    await log.runs.append('t1', 'host/p/1', taken.seq, {
      entries: [
        {
          kind: 'message',
          messageId: 'm1',
          checkpoint: {at: 0, messages: [user('hello')], pending: []},
          events: [started(0, 'hello')],
        },
      ],
    });

    await log.runs.quit('t1', 'host/p/1', 'user');
    assert.equal(existsSync(join(dir, 'runs', 't1.log.jsonl')), true);

    await log.write('t1', {
      history: [user('replaced')],
      events: [started(0, 'replaced'), finished(1)],
    });

    assert.equal(existsSync(join(dir, 'runs', 't1.log.jsonl')), false);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('foldForSave throws on incomplete fold unless saved already holds all entry events', () => {
  const missingSaved = {history: [], events: []};
  const entries: LogEntry[] = [
    {
      kind: 'reply',
      checkpoint: {at: 4, messages: [user('five')], pending: []},
      events: [started(3, 'five')],
    },
    {
      kind: 'end',
      events: [delta(4, 'answer'), finished(5)],
    },
  ];

  assert.equal(alreadyFolded(missingSaved, entries), false);
  assert.throws(
    () => foldForSave(missingSaved, entries),
    /A checkpoint is missing/,
  );

  // When saved already holds every event in the entries (e.g. crash right after writing the folded file),
  // foldForSave preserves saved without throwing.
  const alreadySaved = {
    history: [user('summary'), assistant('answer')],
    events: [started(3, 'five'), delta(4, 'answer'), finished(5)],
  };

  assert.equal(alreadyFolded(alreadySaved, entries), true);
  assert.equal(foldForSave(alreadySaved, entries), alreadySaved);
});

test('FileThreadLog durable fold refuses to discard unapplied step log when saved file is missing', async () => {
  const dir = tempDir();

  try {
    const log = new FileThreadLog(dir);
    await log.write('t1', {
      history: [user('1'), assistant('2'), user('3'), assistant('4')],
      events: [started(0, '1'), delta(1, '2'), finished(2)],
    });

    await log.runs.put('t1', {messageId: 'm1', body: {text: 'five'}}, 'host');
    const taken = await log.runs.take('t1', 'host/p/1', 'host');
    assert.ok(taken);

    await log.runs.append('t1', 'host/p/1', taken.seq, {
      entries: [
        {
          kind: 'message',
          messageId: 'm1',
          checkpoint: {at: 4, messages: [user('five')], pending: []},
          events: [started(3, 'five')],
        },
      ],
    });

    // Remove the saved thread file before the finishing fold runs.
    rmSync(join(dir, 't1.json'));

    await assert.rejects(
      () =>
        log.runs.append('t1', 'host/p/1', taken.seq + 1, {
          entries: [{kind: 'end', events: [delta(4, 'done'), finished(5)]}],
          release: 'finish',
        }),
      /A checkpoint is missing/,
    );

    // The step log must still exist on disk so unapplied entries are not discarded.
    assert.equal(existsSync(join(dir, 'runs', 't1.log.jsonl')), true);

    // On restart, partial reads still work, mutating writes are blocked while recovery is stuck,
    // and the step log is preserved until the thread is explicitly replaced.
    const restarted = new FileThreadLog(dir);
    const files = new ThreadFiles(dir, restarted);
    const loaded = await files.load('t1');
    assert.equal(loaded.incomplete, true);
    assert.equal(existsSync(join(dir, 'runs', 't1.log.jsonl')), true);

    await assert.rejects(
      () =>
        restarted.runs.put(
          't1',
          {messageId: 'm2', body: {text: 'next'}},
          'host',
        ),
      /A checkpoint is missing/,
    );

    assert.equal(existsSync(join(dir, 'runs', 't1.log.jsonl')), true);

    // Explicit replacement clears the stale step log and recovery block even when the recovered run is idle,
    // so a subsequent load with >= 4 messages cannot replay stale steps over the new conversation.
    const replacement = [
      user('new-1'),
      assistant('new-2'),
      user('new-3'),
      assistant('new-4'),
      user('new-5'),
    ];

    await restarted.write('t1', {
      history: replacement,
      events: [started(0, 'new-1'), delta(1, 'new-2'), finished(2)],
    });

    assert.equal(existsSync(join(dir, 'runs', 't1.log.jsonl')), false);

    const afterReplace = new ThreadFiles(dir, new FileThreadLog(dir));
    const reloaded = await afterReplace.load('t1');
    assert.equal(reloaded.incomplete, undefined);
    assert.deepEqual(reloaded.history, replacement);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('a failed explicit replacement leaves pending steps intact', async () => {
  const dir = tempDir();

  try {
    const log = new FileThreadLog(dir);
    await log.runs.put('t1', {messageId: 'm1', body: {text: 'hello'}}, 'host');
    const taken = await log.runs.take('t1', 'host/p/1', 'host');
    assert.ok(taken);

    await log.runs.append('t1', 'host/p/1', taken.seq, {
      entries: [
        {
          kind: 'message',
          messageId: 'm1',
          checkpoint: {at: 0, messages: [user('hello')], pending: []},
          events: [started(0, 'hello')],
        },
      ],
    });

    await log.runs.quit('t1', 'host/p/1', 'user');

    await assert.rejects(
      () =>
        log.runs.replace('t1', undefined, async () => {
          throw new Error('disk full');
        }),
      /disk full/,
    );

    assert.equal(existsSync(join(dir, 'runs', 't1.log.jsonl')), true);
    const entries = await log.runs.entries('t1');
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.kind, 'message');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('new steps started immediately after an explicit replacement survive restart', async () => {
  const dir = tempDir();

  try {
    const log = new FileThreadLog(dir);
    await log.write('t1', {
      history: [user('replaced')],
      events: [started(0, 'replaced'), finished(1)],
    });

    await log.runs.put('t1', {messageId: 'm2', body: {text: 'after'}}, 'host');
    const taken = await log.runs.take('t1', 'host/p/1', 'host');
    assert.ok(taken);

    await log.runs.append('t1', 'host/p/1', taken.seq, {
      entries: [
        {
          kind: 'message',
          messageId: 'm2',
          checkpoint: {at: 1, messages: [user('after')], pending: []},
          events: [started(2, 'after')],
        },
      ],
    });

    // Restart before the new turn finishes: generation matches, so the new step must be preserved.
    const restarted = new FileThreadLog(dir);
    const files = new ThreadFiles(dir, restarted);
    const loaded = await files.load('t1');
    assert.equal(loaded.history.length, 2);
    assert.deepEqual(
      loaded.events.map(e => e.seq),
      [0, 1, 2],
    );

    // Finish the turn so the run becomes idle, replace the conversation again, start another turn,
    // and restart before it finishes: the idle run must have received the new generation too.
    await restarted.runs.disown('host/p');
    const t2 = await restarted.runs.take('t1', 'host/p2/2', 'host');
    assert.ok(t2);
    await restarted.runs.append('t1', 'host/p2/2', t2.seq, {
      entries: [{kind: 'end', events: [delta(3, 'reply'), finished(4)]}],
      release: 'finish',
    });

    await restarted.write('t1', {
      history: [user('replaced-again')],
      events: [started(0, 'replaced-again'), finished(1)],
    });

    await restarted.runs.put(
      't1',
      {messageId: 'm3', body: {text: 'after-idle-replace'}},
      'host',
    );

    const t3 = await restarted.runs.take('t1', 'host/p/3', 'host');
    assert.ok(t3);
    await restarted.runs.append('t1', 'host/p/3', t3.seq, {
      entries: [
        {
          kind: 'message',
          messageId: 'm3',
          checkpoint: {
            at: 1,
            messages: [user('after-idle-replace')],
            pending: [],
          },
          events: [started(2, 'after-idle-replace')],
        },
      ],
    });

    const third = new ThreadFiles(dir, new FileThreadLog(dir));
    const reloaded = await third.load('t1');
    assert.equal(reloaded.history.length, 2);
    assert.deepEqual(
      reloaded.events.map(e => e.seq),
      [0, 1, 2],
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('replacing a blockedRecovery thread archives the unapplied step log instead of deleting it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'werk-checkpoint-archive-'));

  try {
    const log = new FileThreadLog(dir);
    await log.write('t1', {
      history: [user('valid')],
      events: [started(0, 'valid'), finished(1)],
    });

    const runsDir = join(dir, 'runs');
    mkdirSync(runsDir, {recursive: true});
    const step = {
      entries: [
        {
          kind: 'message',
          messageId: 'm-bad',
          checkpoint: {at: 99, messages: [user('bad')], pending: []},
          events: [started(2, 'bad')],
        },
      ],
      kept: {
        run: {
          state: 'idle',
          nextSeq: 1,
          foldedSeq: 1,
          inbox: [],
          seq: 1,
        },
        log: [],
        rev: 5,
        gen: 1,
      },
    };

    writeFileSync(
      join(runsDir, 't1.log.jsonl'),
      JSON.stringify(step) + '\n',
      'utf8',
    );

    const restarted = new FileThreadLog(dir);
    const files = new ThreadFiles(dir, restarted);
    const loaded = await files.load('t1');
    assert.equal(loaded.incomplete, true);
    assert.equal(loaded.history.length, 1);

    await restarted.write('t1', {
      history: loaded.history,
      events: loaded.events,
    });

    assert.equal(existsSync(join(runsDir, 't1.log.jsonl')), false);
    const archived = readdirSync(runsDir).filter(
      name => name.startsWith('t1.replaced-') && name.endsWith('.jsonl'),
    );

    assert.equal(archived.length, 1);
    assert.ok(
      readFileSync(join(runsDir, archived[0]!), 'utf8').includes('m-bad'),
    );

    const clean = await new ThreadFiles(dir, new FileThreadLog(dir)).load('t1');
    assert.equal(clean.incomplete, undefined);
    assert.equal(clean.history.length, 1);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
