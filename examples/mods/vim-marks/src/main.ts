/**
 * Marks for the Vim mod: `m` and a letter remembers the place under the cursor, `'` and the letter goes back. A lower
 * case letter is the thread's own, an upper case one is found from any thread. Give the commands keys in Settings →
 * Mods → Vim → Your own keys (README.md).
 */
import type {WerkWindow} from '../../../../packages/protocol/src/host-api/window-mods';
import {type Going, goTo} from './find';
import {currentThread, here, type Mark, transcript} from './place';
import {CSS_TEXT} from './style';

declare const werk: WerkWindow;

/** Where the last jump was made from, for `' '`. */
let before: Mark | undefined;
/** The prompt for a letter or the list, while one is open. */
let panel: HTMLElement | undefined;
let back = () => false;
/** Goes up with each command, so that an earlier jump still on its way gives up. */
let run = 0;
let noteTimer: ReturnType<typeof setTimeout> | undefined;

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = '',
): HTMLElementTagNameMap[K] =>
  Object.assign(document.createElement(tag), {textContent: text});

const note = element('div');
note.className = 'vim-marks vim-marks-note';
note.setAttribute('role', 'status');
werk.ui.style(CSS_TEXT);

/** What just happened or couldn't, for a moment; empty takes it away. */
function say(text: string): void {
  clearTimeout(noteTimer);
  note.textContent = text;
  if (!text) return void note.remove();
  werk.ui.root().append(note);
  noteTimer = setTimeout(() => note.remove(), 3000);
}

/** By `<thread> <letter>`, and by the letter alone for upper case. */
const marks = (): Record<string, Mark> => ({
  ...werk.storage.get<Record<string, Mark>>('marks'),
});

const isUpper = (letter: string) => letter === letter.toUpperCase();
const keyOf = (letter: string, thread = '') =>
  isUpper(letter) ? letter : `${thread} ${letter}`;

/** The marks that can be gone to from here: the thread's own, then the upper case ones. */
function shown(): [letter: string, mark: Mark][] {
  const thread = currentThread()?.id;

  return Object.entries(marks())
    .filter(([key]) => key.length === 1 || key.startsWith(`${thread} `))
    .map(([key, mark]): [string, Mark] => [key.slice(-1), mark])
    .sort(
      ([a], [b]) =>
        Number(isUpper(a)) - Number(isUpper(b)) || a.localeCompare(b),
    );
}

/** The cursor is lent only to a command run by a key of the Vim mod, which also says its count then. */
const lent = () => document.documentElement.dataset.vimCount !== undefined;

async function go(mark: Mark, from = here()): Promise<void> {
  const mine = ++run;

  const going: Going = {
    over: () => mine !== run,
    say,
    palette: query => werk.palette.open(query),
    focusTranscript: () => void werk.focus.set('transcript'),
  };

  if (await goTo(going, mark)) before = from ?? before;
}

/** Without `restore` the keyboard stays where it went meanwhile. */
function close(restore = true): void {
  if (!panel) return;
  const old = panel;
  panel = undefined; // before it's removed, which blurs it
  old.remove();
  if (restore && !back()) werk.focus.set('transcript');
}

/** A panel of the mod's own with the keyboard, so that no other mod reads the keys typed into it. */
function show(
  className: string,
  keys: (event: KeyboardEvent) => void,
): HTMLElement {
  close();
  say('');
  back = werk.focus.save();
  const own = element('div');
  own.className = `vim-marks ${className}`;
  own.tabIndex = -1;
  own.setAttribute('role', 'dialog');
  own.setAttribute('aria-label', 'Marks');

  own.onkeydown = event => {
    if (event.metaKey || ['Shift', 'CapsLock', 'AltGraph'].includes(event.key))
      return;
    event.preventDefault();
    keys(event);
  };

  // A click or a dialog took the keyboard.
  own.onblur = () => void (panel === own && close(false));
  panel = own;
  werk.ui.root().append(own);
  own.focus();

  return own;
}

/** Waits for one more key. */
function ask(label: string, take: (key: string) => void): void {
  show('vim-marks-ask', event => {
    close();
    // `'` is a dead key on some layouts, such as US International.
    const key =
      event.key === 'Dead' && event.code === 'Quote' ? "'" : event.key;

    if (key !== 'Escape') take(key);
  }).textContent = label;
}

function set(): void {
  run++;
  if (!lent()) return say('Set a mark with its key, m: Cmd+K has no cursor');
  const mark = here();

  if (!mark) {
    const unknown = transcript() && !currentThread();

    return say(
      unknown
        ? 'No mark here: this thread has no row in the sidebar'
        : 'Marks are set in a conversation',
    );
  }

  ask('m  – a letter marks this place', letter => {
    if (!/^[a-z]$/i.test(letter)) return say('A mark is a letter');
    werk.storage.set('marks', {...marks(), [keyOf(letter, mark.thread)]: mark});
    say(`Mark ${letter} set`);
  });
}

function jump(): void {
  run++;
  const thread = currentThread()?.id;
  const letters = shown()
    .map(([letter]) => letter)
    .join(' ');

  ask(`'  – ${letters || 'no marks yet'}`, key => {
    if (key === "'" || key === '`')
      return before ? void go(before) : say('No jump to go back from');
    if (!/^[a-z]$/i.test(key)) return say('A mark is a letter');
    const mark = marks()[keyOf(key, thread)];
    if (mark) return void go(mark);
    say(`No mark ${key}${isUpper(key) ? '' : ' in this thread'}`);
  });
}

function list(): void {
  run++;
  let selected = 0;
  let rows = shown();
  const from = lent() ? here() : undefined;

  const pick = () => {
    const mark = rows[selected]?.[1];
    close();
    if (mark) void go(mark, from);
  };

  const remove = () => {
    const [letter, mark] = rows[selected] ?? [];
    if (!letter || !mark) return;
    const all = marks();
    delete all[keyOf(letter, mark.thread)];
    werk.storage.set('marks', all);
    rows = shown();
    selected = Math.max(0, Math.min(selected, rows.length - 1));
    draw();
  };

  const move = (step: number) => {
    selected = Math.max(0, Math.min(rows.length - 1, selected + step));
    draw();
  };

  const keys: Record<string, () => void> = {
    j: () => move(1),
    ArrowDown: () => move(1),
    k: () => move(-1),
    ArrowUp: () => move(-1),
    Enter: pick,
    d: remove,
    x: remove,
    Delete: remove,
    Backspace: remove,
    Escape: () => close(),
    q: () => close(),
  };

  const own = show('vim-marks-list', ({key}) => keys[key]?.());

  const draw = () => {
    const lines = rows.map(([letter, mark], i) => {
      const row = element('div');
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(i === selected));
      row.append(
        element('kbd', letter),
        element('span', mark.line.trim()),
        element('small', isUpper(letter) ? mark.title : ''),
      );

      row.onclick = () => {
        selected = i;
        pick();
      };

      return row;
    });

    const help = rows.length
      ? 'j k move · Enter goes · d deletes · Esc closes'
      : 'No marks here yet. m and a letter sets one.';

    own.replaceChildren(...lines, element('p', help));
    lines[selected]?.scrollIntoView({block: 'nearest'});
  };

  draw();
}

werk.commands.register({id: 'set', title: 'Marks: set a mark here', run: set});
werk.commands.register({id: 'jump', title: 'Marks: go to a mark', run: jump});
werk.commands.register({
  id: 'list',
  title: 'Marks: show and delete',
  keywords: 'vim mark bookmark',
  run: list,
});

// The Vim mod reads these: where, the keys, a command above, and a name for its menu.
werk.ui.root().dataset.vimKeys = `
  text m = set (Set a mark)
  normal ' = jump (Go to a mark)
  normal Leader ' = list (Marks)
`;

werk.onStop(() => {
  run++;
  clearTimeout(noteTimer);
  note.remove();
  panel?.remove();
  panel = undefined;
});
