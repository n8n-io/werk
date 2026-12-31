/** Going to a mark: the thread opened, the turn drawn and the cursor put on it. */
import {currentThread, linesOf, type Mark, pickLine, transcript} from './place';

export interface Going {
  /** True once another command came, or the mod stopped: then this one gives up. */
  over(): boolean;
  say(text: string): void;
  /** Opens Werk's own palette with `query` typed. */
  palette(query: string): boolean;
  focusTranscript(): void;
}

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

/** What `find` gives, once it gives something; else what it gives after `ms`. */
async function until<T>(going: Going, find: () => T, ms: number) {
  const end = performance.now() + ms;

  while (!going.over()) {
    const found = find();
    if (found || performance.now() > end) return found;
    await sleep(30);
  }

  return undefined;
}

/**
 * Turn `index` with its text. The app draws the latest 20, brings in earlier ones as one scrolls up to them, and
 * empties those far from view.
 */
async function drawn(going: Going, index: number) {
  const region = await until(going, transcript, 1000);
  if (!region) return undefined;
  const first = () =>
    Number(
      region.querySelector('[data-turn]')?.getAttribute('data-turn') ?? NaN,
    );

  await until(going, () => !Number.isNaN(first()), 3000);

  if (first() > index) {
    let scroller: HTMLElement = region;
    while (
      scroller.parentElement &&
      !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement;

    for (
      let tries = 0;
      first() > index && tries < 4 && !going.over();
      tries++
    ) {
      const was = first();
      going.say('Loading earlier turns…');
      // Away from the top and back, for the app to see the top come into view.
      scroller.scrollTop = scroller.clientHeight * 2;
      await sleep(50);
      scroller.scrollTop = 0;
      if (await until(going, () => first() < was, 700)) tries = -1;
    }
  }

  const turn = region.querySelector(`[data-turn="${index}"]`);
  if (!turn) return undefined;
  if (!turn.textContent) turn.scrollIntoView({block: 'center'});
  await until(going, () => turn.textContent, 1000);

  return turn;
}

/** Puts the cursor on `mark`, in the thread on screen. */
async function land(going: Going, mark: Mark): Promise<boolean> {
  const turn = await drawn(going, mark.turn);

  const marked = () => {
    const lines = turn ? linesOf(turn) : [];
    const texts = lines.map(each => each.text);

    return lines[pickLine(texts, mark)];
  };

  // A thread that was just opened may still be drawing it.
  const line = await until(going, marked, 800);
  if (going.over()) return false;
  const column = Math.min(mark.column, (line?.text.length ?? 1) - 1);
  const part = line?.parts.findLast(p => p.at <= column);

  if (!part) {
    going.say('That place is gone');

    return false;
  }

  part.node.parentElement?.scrollIntoView({block: 'center', inline: 'nearest'});
  // Collapsed, this moves the cursor, and in visual mode the end of the selection.
  getSelection()?.collapse(part.node, part.from + column - part.at);
  document.dispatchEvent(new Event('vim-follow'));
  going.say('');

  return true;
}

/** Opens the thread of `mark` by its row in the sidebar, or by the palette when it has none. */
async function open(going: Going, mark: Mark): Promise<boolean> {
  const row = document.querySelector<HTMLElement>(
    `[data-archive-row="${CSS.escape(mark.thread)}"] [data-thread-row]`,
  );

  const there = () => currentThread()?.id === mark.thread && transcript();

  if (row) row.click();
  else {
    if (!going.palette(mark.title)) {
      going.say('That thread isn’t here');

      return false;
    }

    going.say(`Press Enter to open “${mark.title}”`);
  }

  if (!(await until(going, there, row ? 3000 : 20_000))) {
    if (row && !going.over()) going.say('That thread couldn’t be opened');

    return false;
  }

  const on = inThread(going, mark);
  // The app gives the message box the keyboard and scrolls to where the thread was left.
  await sleep(400);
  if (!on.over()) on.focusTranscript();

  return !on.over();
}

/** `going` for as long as the thread of `mark` is on screen: once the user is in another, nothing there is touched. */
export const inThread = (going: Going, mark: Pick<Mark, 'thread'>): Going => ({
  ...going,
  over: () => going.over() || currentThread()?.id !== mark.thread,
});

/** Goes to `mark`, wherever it is; false when it didn't get there. */
export async function goTo(going: Going, mark: Mark): Promise<boolean> {
  if (currentThread()?.id !== mark.thread && !(await open(going, mark)))
    return false;

  if (!transcript()) {
    going.say('Show the conversation first');

    return false;
  }

  return land(inThread(going, mark), mark);
}
