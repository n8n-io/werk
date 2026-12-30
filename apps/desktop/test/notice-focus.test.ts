import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';

interface Notices {
  showNotice(notice: {
    id?: string;
    tone: 'info';
    title: string;
    duration: number;
    waitForFocus?: boolean;
    onDismiss: () => void;
  }): string | number;
  dismissAllNotices(): void;
  subscribeNotices(listener: () => void): () => void;
}

// The path goes through a variable as this project's types don't cover the window's .tsx files.
const file = '../src/renderer/src/lib/notify.tsx';
let notices: Notices;

before(async () => {
  notices = (await import(file)) as Notices;
});

const page = new EventTarget();
let focused = false;
const globals = globalThis as {window?: unknown; document?: unknown};
globals.window = page;
globals.document = {hasFocus: () => focused};

after(() => {
  delete globals.window;
  delete globals.document;
});

function setup(t: import('node:test').TestContext, inWindow: boolean) {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  focused = inWindow;
  const gone: string[] = [];
  t.after(() => notices.dismissAllNotices());

  return {
    gone,
    show: (title: string, opts: {id?: string; waitForFocus?: boolean} = {}) =>
      notices.showNotice({
        tone: 'info',
        title,
        duration: 1000,
        ...opts,
        onDismiss: () => gone.push(title),
      }),
    comeBack: () => {
      focused = true;
      page.dispatchEvent(new Event('focus'));
    },
  };
}

test('a notice that waits for the user stays until they are back, then runs out', t => {
  const {gone, show, comeBack} = setup(t, false);
  let updates = 0;
  t.after(notices.subscribeNotices(() => updates++));

  show('waits', {waitForFocus: true});
  t.mock.timers.tick(60_000);
  assert.deepEqual(gone, []);

  comeBack();
  assert.equal(updates, 2, 'the countdown is drawn once it starts');
  t.mock.timers.tick(999);
  assert.deepEqual(gone, []);
  t.mock.timers.tick(1);
  assert.deepEqual(gone, ['waits']);
});

test('without the option, or with the user in the window, a notice runs out as usual', t => {
  const {gone, show} = setup(t, false);
  show('plain');
  t.mock.timers.tick(1000);
  focused = true;
  show('in the window', {waitForFocus: true});
  t.mock.timers.tick(1000);
  assert.deepEqual(gone, ['plain', 'in the window']);
});

test('an update that does not wait takes the place of one that did', t => {
  const {gone, show, comeBack} = setup(t, false);
  show('first', {id: 'a', waitForFocus: true});
  show('second', {id: 'a'});
  t.mock.timers.tick(500);
  comeBack();
  t.mock.timers.tick(500);
  assert.deepEqual(gone, ['second'], 'coming back does not start it over');
});

test('only the 20 latest wait, and a notice that is not waiting is not dropped for them', t => {
  const {gone, show, comeBack} = setup(t, false);
  notices.showNotice({
    tone: 'info',
    title: 'stays',
    duration: Infinity,
    onDismiss: () => gone.push('stays'),
  });

  for (let i = 1; i <= 22; i++) show(`n${i}`, {waitForFocus: true});
  assert.deepEqual(gone, ['n1', 'n2']);

  comeBack();
  t.mock.timers.tick(1000);
  assert.equal(gone.length, 22);
  assert.ok(!gone.includes('stays'));
});
