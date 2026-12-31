import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {
  MacControlInput,
  MacControlReply,
} from '@n8n-werk/protocol/host-api/ipc';

import {createMacWork} from '../src/renderer/src/features/voice/mac-work.ts';
import {
  byHand,
  createConfirmGate,
  isNamed,
  isSamePage,
  isSecretField,
  pickOption,
  riskyWord,
  startsCode,
} from '../src/renderer/src/features/voice/screen-rules.ts';
import {createConsent} from '../src/renderer/src/features/voice/voice-consent.ts';
import type {
  ScreenStep,
  ScreenStepResult,
  VoiceWorkRequest,
} from '../src/renderer/src/features/voice/voice-types.ts';
import {
  createVoiceWork,
  fitScreen,
} from '../src/renderer/src/features/voice/voice-work.ts';

const press = {
  word: 'delete',
  key: 'billing/delete',
  inDialog: false,
  turn: 1,
  confirmed: false,
};

test('a risky press waits for the user to speak again', () => {
  const allowed = createConfirmGate();

  assert.equal(allowed({...press, confirmed: true}), false);
  assert.equal(allowed({...press, confirmed: true}), false);
  assert.equal(allowed({...press, turn: 2}), false);
  assert.equal(allowed({...press, turn: 2, confirmed: true}), true);
  assert.equal(allowed({...press, turn: 2, confirmed: true}), false);
});

test('a yes covers the dialog it opens and nothing else', () => {
  const allowed = createConfirmGate();
  allowed(press);
  assert.equal(allowed({...press, turn: 2, confirmed: true}), true);

  const other = {...press, key: 'invoices/delete', turn: 2, confirmed: true};
  assert.equal(allowed(other), false);
  assert.equal(allowed({...other, word: 'reset', inDialog: true}), false);

  const dialog = {
    ...press,
    key: 'delete thread/delete',
    inDialog: true,
    turn: 2,
  };

  assert.equal(allowed(dialog), true);
  assert.equal(allowed(dialog), false);
});

test('an old question cannot be answered later', () => {
  let now = 0;
  const allowed = createConfirmGate(() => now);
  allowed(press);
  now = 60_000;
  assert.equal(allowed({...press, turn: 9, confirmed: true}), false);
  assert.equal(allowed({...press, turn: 10, confirmed: true}), true);
});

test('a yes said with pauses still answers the question', () => {
  let now = 0;
  const allowed = createConfirmGate(() => now);
  allowed(press);
  now = 5000;
  assert.equal(allowed({...press, turn: 5, confirmed: true}), true);
});

test('a yes to one thing does not confirm another', () => {
  const allowed = createConfirmGate();
  allowed(press);

  assert.equal(
    allowed({...press, key: 'invoices/delete', turn: 2, confirmed: true}),
    false,
  );
});

test('risky words are found and everyday ones are not', () => {
  for (const name of [
    'Delete thread',
    'Reset all settings',
    'Merge pull request',
    'Sign out',
    'Full access Runs everything without asking.',
  ]) {
    assert.ok(riskyWord(name), name);
  }

  for (const name of [
    'Clear search',
    'Reset zoom',
    'Undeleted items',
    'New thread',
    'Remove from favorites',
  ]) {
    assert.equal(riskyWord(name), null, name);
  }
});

test('the last press that removes something for good, or lets agents loose, is the user’s', () => {
  const dialog = {inDialog: true};
  const page = {inDialog: false};
  assert.ok(byHand('Delete', dialog));
  assert.ok(byHand('Discard changes', dialog));
  assert.ok(byHand('Reset to factory settings', dialog));
  assert.ok(byHand('Remove connection', dialog));
  assert.ok(byHand('Disconnect', dialog));
  assert.equal(byHand('Delete…', page), null, 'it may open that dialog');
  assert.ok(byHand('Delete task', page), 'this one acts at once');
  assert.equal(byHand('Reset filters', page), null);
  assert.equal(byHand('Cancel', dialog), null);
  assert.equal(byHand('Merge', dialog), null);

  assert.ok(byHand('Approval policy', {...page, choice: 'Full access'}));
  assert.equal(byHand('Approval policy', {...page, choice: 'Auto'}), null);
  assert.ok(byHand('Sandbox commands', {...page, turns: 'off'}));
  assert.equal(byHand('Sandbox commands', {...page, turns: 'on'}), null);
  assert.equal(byHand('Sandbox commands', page), null, 'it stays as it is');
  assert.ok(byHand('Work in other Mac apps', {...page, turns: 'on'}));
  assert.equal(byHand('Work in other Mac apps', {...page, turns: 'off'}), null);
});

test('code from a repository runs only once the user allows it by hand', () => {
  const page = {inDialog: false};
  assert.ok(byHand('Approve and turn on', page));
  assert.ok(byHand('Allow servers', {inDialog: true}));
  assert.equal(byHand('Approve', page), null, 'a plan or a suggestion');
  assert.equal(startsCode('Toggle Weather', 'on'), true);
  assert.equal(startsCode('Toggle Weather', 'off'), false);
  assert.equal(startsCode('Reduce motion', 'on'), false);
});

test('when archived threads are deleted for good is the user’s to pick', () => {
  const page = {inDialog: false};
  const archive = 'Archive window 3 days';
  assert.equal(byHand(archive, page), null, 'it may open the menu');
  assert.ok(byHand(archive, {...page, choice: '1 day'}));
  assert.ok(byHand('7 days', {...page, pickedFor: archive}));
  assert.equal(byHand('7 days', {...page, pickedFor: 'Usage period'}), null);
  assert.equal(byHand('Archive thread', page), null);
});

test('keys and passwords count as secret', () => {
  assert.ok(isSecretField('password', 'Anything'));
  assert.ok(isSecretField('text', 'OpenAI API key'));
  assert.equal(isSecretField('text', 'Keyboard shortcut'), false);
});

test('a step is refused when its words are not the control it points at', () => {
  assert.ok(
    isNamed('Vim-style navigation', 'switch "Vim-style navigation" (off)'),
  );

  assert.ok(isNamed('Keep computer awake · Off', 'Keep computer awake'));
  assert.equal(
    isNamed('Terminal and code editor support', 'Vim-style navigation'),
    false,
  );

  assert.equal(isNamed('Delete thread', ''), false);
});

test('another view is a new page, a small change is not', () => {
  assert.ok(
    isSamePage(
      'Editor\nTheme\nMode\nSounds',
      'Editor\nTheme\nMode\nSounds\nSaved',
    ),
  );

  assert.equal(isSamePage('Editor\nTheme\nMode', 'New bot\nName\nMode'), false);
});

test('a word that fits two options equally well picks neither', () => {
  const pick = (wanted: string, ...options: string[]) =>
    pickOption(options, wanted, o => o);

  assert.equal(pick('invoice', 'Invoice A', 'Invoice B'), undefined);
  assert.equal(pick('invoice a', 'Invoice A', 'Invoice B'), 'Invoice A');
  assert.equal(pick('invoice', 'Invoice', 'Invoice B'), 'Invoice');
});

test('a yes to one of two things with the same name is not for the other', () => {
  const consent = createConsent();
  const said = (turn: number, id: string, confirmed = true) =>
    consent('Delete the task "Call Ana"', {turn, confirmed}, {id}) === null;

  assert.equal(said(1, 'a', false), false);
  assert.equal(said(2, 'b'), false);
  assert.equal(said(3, 'b'), true);
});

test('an option is picked only when it clearly fits', () => {
  const pick = (wanted: string) =>
    pickOption(['Dark', 'Light', 'Match system'], wanted, o => o);

  assert.equal(pick('system'), 'Match system');
  assert.equal(pick('sepia'), undefined);
});

const step = (op: ScreenStep['op'], target = '', text = ''): ScreenStep => ({
  op,
  target,
  name: 'Vim-style navigation',
  text,
  risky: false,
});

/** A worker whose model answers from `plans` and `verdicts` in order, on a screen whose steps end as `acts` say. */
function worker(opts: {
  plans: Array<{steps: ScreenStep[]; finished?: boolean}>;
  verdicts?: Array<'done' | 'not_done' | 'cannot'>;
  act?: (step: ScreenStep, confirmed: boolean) => Partial<ScreenStepResult>;
}) {
  const acted: string[] = [];
  const planned: Array<{careful: boolean; history: string[]; outcome: string}> =
    [];

  let checks = 0;

  const run = createVoiceWork({
    surface: 'werk',
    screen: {
      look: () => 'Controls:\n#1 switch "Vim-style navigation" (off)',
      act: async (s, {confirmed}) => {
        acted.push(s.op);

        return {
          ok: true,
          note: 'pressed',
          changed: false,
          ...opts.act?.(s, confirmed),
        };
      },
    },
    plan: async input => {
      planned.push(input);
      const next =
        opts.plans[Math.min(planned.length - 1, opts.plans.length - 1)]!;

      return {
        steps: next.steps,
        finished: next.finished ?? false,
        say: 'Claimed',
      };
    },
    check: async () => {
      const status = opts.verdicts?.[checks++] ?? 'done';

      return {status, say: `Checked: ${status}`};
    },
  });

  const request = (
    extra: Partial<VoiceWorkRequest> = {},
  ): VoiceWorkRequest => ({
    outcome: 'use vim keys',
    confirmed: false,
    turn: 1,
    threadId: null,
    places: ['settings:editor'],
    go: async () => ({ok: true, summary: 'Opened'}),
    active: () => true,
    onStep: () => {},
    ...extra,
  });

  return {run, request, acted, planned};
}

test('only the check says it is done, not the model that did the work', async () => {
  const done = worker({
    plans: [{steps: [step('toggle', '#1', 'on')], finished: true}],
  });

  assert.deepEqual(await done.run(done.request()), {
    ok: true,
    summary: 'Checked: done',
  });

  const wrong = worker({
    plans: [{steps: [], finished: true}],
    verdicts: ['not_done', 'not_done', 'not_done'],
  });

  assert.equal((await wrong.run(wrong.request())).ok, false);
  assert.equal(wrong.planned[1]?.careful, true);
});

test('a failed step ends the plan and is told to the next one', async () => {
  const w = worker({
    plans: [
      {steps: [step('press', '#9'), step('press', '#1')], finished: true},
      {steps: [step('toggle', '#1', 'on')], finished: true},
    ],
    act: s =>
      s.target === '#9' ? {ok: false, note: 'there is no control #9'} : {},
  });

  assert.equal((await w.run(w.request())).ok, true);
  assert.deepEqual(w.acted, ['press', 'toggle']);
  assert.match(
    w.planned[1]?.history.join() ?? '',
    /did not work, there is no control/,
  );
});

test('a very full screen is cut in whole lines, and says so', () => {
  assert.equal(fitScreen('a\nb'), 'a\nb');
  const text = `#1 textarea = "${'x'.repeat(9000)}"`;
  const controls = Array.from({length: 50}, (_, i) => `#${i + 2} button "B"`);
  const cut = fitScreen([text, text, text, ...controls].join('\n'));
  assert.ok(cut.length <= 20_000);
  assert.ok(cut.includes('#51 button "B"'), 'what comes after long text stays');
  assert.match(cut, /\[1 lines not shown\]$/);
  assert.ok(
    cut.split('\n').every(l => /"$|\]$/.test(l)),
    'no half lines',
  );
});

test('a yes picks up only the question before it, with what was added to it', async () => {
  const outcomes: string[] = [];

  const run = createVoiceWork({
    surface: 'werk',
    screen: {
      look: () => '#1 button "Send"',
      act: async (_step, {confirmed}) =>
        confirmed
          ? {ok: true, note: 'pressed', changed: false}
          : {ok: false, note: '', changed: false, needsYes: 'Send'},
    },
    plan: async input => {
      outcomes.push(input.outcome);

      return {
        steps: [{...step('press', '#1'), name: 'Send'}],
        finished: true,
        say: 'Sent',
      };
    },
    check: async () => ({status: 'done', say: 'Sent'}),
  });

  const ask = (outcome: string, confirmed: boolean) =>
    run({
      outcome,
      confirmed,
      turn: 1,
      threadId: null,
      places: [],
      go: async () => ({ok: true, summary: ''}),
      active: () => true,
      onStep: () => {},
    });

  await ask('Send it to Ana', false);
  await ask('Yes, but to Ben', true);
  assert.match(outcomes.at(-1) ?? '', /Send it to Ana[^]*Yes, but to Ben/);

  // In any script, and also without a word in it.
  for (const [outcome, answer] of [
    ['このプロジェクトを削除して', 'はい'],
    ['Удали этот проект', 'Да'],
    ['Send it to Ana', '👍'],
  ] as const) {
    await ask(outcome, false);
    await ask(answer, true);
    assert.ok(outcomes.at(-1)?.startsWith(`${outcome}\n`), outcome);
  }

  await ask('Send it to Ana', false);
  assert.equal((await ask('x'.repeat(2001), false)).ok, false);
  await ask('Send it to Cleo', true);
  assert.equal(outcomes.at(-1), 'Send it to Cleo', 'Ana was given up on');
});

test('a request that is too long is refused whole, not cut', async () => {
  let planned = 0;

  const run = createVoiceWork({
    surface: 'werk',
    screen: {
      look: () => '',
      act: async () => ({ok: true, note: '', changed: false}),
    },
    plan: async () => {
      planned++;

      return {steps: [], finished: true, say: 'Sent'};
    },
    check: async () => ({status: 'done', say: 'Sent'}),
  });

  const result = await run({
    outcome: `Write ${'a long story '.repeat(200)} but leave it as a draft`,
    confirmed: false,
    turn: 1,
    threadId: null,
    places: [],
    go: async () => ({ok: true, summary: ''}),
    active: () => true,
    onStep: () => {},
  });

  assert.equal(result.ok, false);
  assert.match(result.summary, /too much/);
  assert.equal(planned, 0);
});

test('a step that repeats with the same result goes to the careful model', async () => {
  const same = {steps: [step('press', '#1')]};

  const w = worker({
    plans: [same, same, {steps: [], finished: true}],
  });

  await w.run(w.request());
  assert.deepEqual(
    w.planned.map(p => p.careful),
    [false, false, true],
  );

  assert.match(w.planned[2]?.history.at(-1) ?? '', /Do something else/);
});

test('a risky step pauses the work, and a yes picks it up where it stopped', async () => {
  const w = worker({
    plans: [{steps: [step('press', '#1')], finished: true}],
    act: (_s, confirmed) =>
      confirmed ? {} : {ok: false, needsYes: 'Reset…', note: 'needs a yes'},
  });

  const asked = await w.run(w.request({outcome: 'reset everything'}));
  assert.equal(asked.ok, false);
  assert.deepEqual(asked.data, {needsConfirmation: true});

  const after = await w.run(
    w.request({outcome: 'yes', confirmed: true, turn: 2}),
  );

  assert.equal(after.ok, true);
  assert.equal(w.planned.at(-1)?.outcome, 'reset everything');
});

test('ending the voice session stops the work between steps', async () => {
  let active = true;

  const w = worker({
    plans: [
      {steps: [step('press', '#1'), step('press', '#1')], finished: true},
    ],
    act: () => {
      active = false;

      return {};
    },
  });

  const result = await w.run(w.request({active: () => active}));
  assert.deepEqual(result, {ok: false, summary: 'Stopped'});
  assert.equal(w.acted.length, 1);
});

/** Other apps on a Mac whose front window has a Send button that needs a yes. */
function mac(
  answer: (input: MacControlInput) => Partial<MacControlReply> = () => ({}),
) {
  const calls: MacControlInput[] = [];
  const send = {...step('press', '#1'), name: 'Send'};

  const run = createMacWork({
    call: async input => {
      calls.push(input);

      return {
        ok: true,
        note: 'done',
        changed: false,
        stopped: false,
        trusted: true,
        ...(input.method === 'look' ? {text: '#1 button "Send"'} : {}),
        ...(input.method === 'act' && !input.confirmed
          ? {ok: false, needsYes: 'Send', question: 'q1'}
          : {}),
        ...answer(input),
      };
    },
    plan: async () => ({steps: [send], finished: true, say: 'Sent'}),
    check: async () => ({status: 'done', say: 'Sent'}),
  });

  const ask = (turn: number, confirmed: boolean) =>
    run({
      outcome: 'send it',
      confirmed,
      turn,
      threadId: null,
      places: [],
      go: async () => ({ok: true, summary: ''}),
      active: () => true,
      onStep: () => {},
    });

  const sent = () => calls.filter(c => c.method === 'act' && c.confirmed);

  return {ask, calls, sent};
}

test('sending in another app waits for a yes in a later turn', async () => {
  const {ask, sent} = mac();
  assert.equal((await ask(1, true)).ok, false);
  assert.equal(sent().length, 0);
  assert.equal((await ask(2, true)).ok, true);
  assert.equal(sent().length, 1);
});

test('a yes is only for the conversation it was asked in', async () => {
  let open = 'Ana';

  const {ask, sent} = mac(i =>
    i.method === 'act' && !i.confirmed ? {question: `send to ${open}`} : {},
  );

  await ask(1, false);
  open = 'Ben';
  assert.equal((await ask(2, true)).ok, false);
  assert.equal(sent().length, 0, 'the yes was for Ana');
  assert.equal((await ask(3, true)).ok, true);

  assert.deepEqual(
    sent().map(c => c.question),
    ['send to Ben'],
  );
});

test('a step in another app is refused unless its id and words belong together', async () => {
  for (const [target, name, ok] of [
    ['#1', 'Send', true],
    ['#1 Send', 'Send', true],
    ['#1 Cancel', 'Cancel', false],
    ['#1', 'Cancel', false],
    ['#7', 'Send', false],
  ] as const) {
    const acted: MacControlInput[] = [];

    const run = createMacWork({
      call: async input => {
        if (input.method === 'act') acted.push(input);

        return {
          ok: true,
          note: '',
          changed: false,
          stopped: false,
          trusted: true,
          text: input.method === 'look' ? '#1 button "Send"' : undefined,
        };
      },
      plan: async () => ({
        steps: [{...step('press', target), name}],
        finished: true,
        say: '',
      }),
      check: async () => ({status: 'done', say: ''}),
    });

    await run({
      outcome: 'send it',
      confirmed: false,
      turn: 1,
      threadId: null,
      places: [],
      go: async () => ({ok: true, summary: ''}),
      active: () => true,
      onStep: () => {},
    });

    assert.deepEqual(
      [...new Set(acted.map(a => a.target))],
      ok ? ['#1'] : [],
      `${target} called ${name}`,
    );
  }
});

test('stopping reaches a step that is under way in another app', async () => {
  let active = true;
  const methods: string[] = [];

  let end = () => {};

  const run = createMacWork({
    call: async input => {
      methods.push(input.method);
      const reply = {ok: true, note: '', changed: false, stopped: false};

      if (input.method === 'stop') end();

      if (input.method === 'act') {
        const halted = new Promise<void>(resolve => {
          end = resolve;
        });

        active = false;
        await halted;

        return {...reply, ok: false, stopped: true};
      }

      return {
        ...reply,
        trusted: true,
        text: input.method === 'look' ? '#1 button "Send"' : undefined,
      };
    },
    plan: async () => ({
      steps: [{...step('press', '#1'), name: 'Send'}],
      finished: true,
      say: '',
    }),
    check: async () => ({status: 'done', say: ''}),
  });

  const result = await run({
    outcome: 'fill the sheet',
    confirmed: false,
    turn: 1,
    threadId: null,
    places: [],
    go: async () => ({ok: true, summary: ''}),
    active: () => active,
    onStep: () => {},
  });

  assert.equal(result.summary, 'Stopped');
  assert.deepEqual(methods, ['open', 'start', 'look', 'act', 'stop', 'finish']);
});

test('opening an app needs neither a model nor the permission', async () => {
  const {ask, calls} = mac(() => ({text: 'Terminal', trusted: false}));
  assert.deepEqual(await ask(1, false), {
    ok: true,
    summary: 'Terminal is open.',
  });

  assert.deepEqual(
    calls.map(c => c.method),
    ['open'],
  );
});

test('without the permission nothing is read, and the work still ends', async () => {
  const {ask, calls} = mac(i =>
    i.method === 'start' ? {ok: false, trusted: false} : {},
  );

  assert.equal((await ask(1, false)).ok, false);
  assert.deepEqual(
    calls.map(c => c.method),
    ['open', 'start', 'trust', 'finish'],
  );
});

test('Escape twice stops the work in other apps', async () => {
  const {ask, calls} = mac(i =>
    i.method === 'act' ? {ok: false, stopped: true, needsYes: undefined} : {},
  );

  assert.deepEqual(await ask(1, false), {ok: false, summary: 'Stopped'});
  assert.equal(calls.at(-1)?.method, 'finish');
});
