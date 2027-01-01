// Built from src/ by build.mjs: change that and build again.
(() => {
  // src/place.ts
  const TRANSCRIPT = '[data-nav-region=transcript]';
  const CURRENT = '[data-archive-row] [data-thread-row][aria-current=page]';
  const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, div';

  function currentThread() {
    const button = document.querySelector(CURRENT);
    const row = button?.closest('[data-archive-row]');
    const id = row?.getAttribute('data-archive-row');
    const title = button?.querySelector('[dir=auto]') ?? button;

    return id ? {id, title: title?.textContent?.trim() ?? ''} : void 0;
  }

  const transcript = () =>
    [...document.querySelectorAll(TRANSCRIPT)].find(each =>
      each.checkVisibility(),
    );

  function placeAt(lines, node, offset) {
    for (let index = lines.length - 1; index >= 0; index--) {
      const part = lines[index].parts.findLast(
        p => p.node === node && p.from <= offset,
      );

      if (part)
        return {
          index,
          column: part.at + Math.min(offset - part.from, part.length),
        };
    }

    return void 0;
  }

  function linesOf(turn) {
    const lines = [];
    const walker = document.createTreeWalker(turn, NodeFilter.SHOW_TEXT);
    let block = null;
    let line;

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      if (!parent || parent.closest('time, [aria-hidden=true]')) continue;
      const own = parent.closest('pre') ?? parent.closest(BLOCK);
      if (own !== block) line = void 0;
      block = own;
      let from = 0;

      for (const [i, piece] of node.data.split('\n').entries()) {
        if (i > 0) line = void 0;
        if (!line) lines.push((line = {text: '', parts: []}));
        line.parts.push({
          node,
          from,
          at: line.text.length,
          length: piece.length,
        });

        line.text += piece;
        from += piece.length + 1;
      }
    }

    return lines.filter(each => each.text.trim() !== '');
  }

  function pickLine(texts, mark) {
    const where = fits => texts.flatMap((text, i) => (fits(text) ? [i] : []));
    let found = where(text => text === mark.line);
    if (!found.length && mark.line.length >= 12)
      found = where(text => text.startsWith(mark.line));

    return found[Math.min(mark.nth, found.length - 1)] ?? -1;
  }

  function here() {
    const selection = getSelection();
    const node = selection?.focusNode;
    const thread = currentThread();
    if (!selection || !(node instanceof Text) || !thread) return void 0;
    const turn = node.parentElement?.closest('[data-turn]');
    if (!turn?.closest(TRANSCRIPT) || !turn.checkVisibility()) return void 0;
    let offset = selection.focusOffset;

    if (!selection.isCollapsed && selection.anchorNode) {
      const anchor = document.createRange();
      anchor.setStart(selection.anchorNode, selection.anchorOffset);
      if (anchor.comparePoint(node, offset) > 0)
        offset = Math.max(0, offset - 1);
    }

    const lines = linesOf(turn);
    const place = placeAt(lines, node, offset);
    if (!place) return void 0;
    const {text} = lines[place.index];

    return {
      thread: thread.id,
      title: thread.title,
      turn: Number(turn.getAttribute('data-turn')),
      line: text,
      nth: lines.slice(0, place.index).filter(each => each.text === text)
        .length,
      column: place.column,
    };
  }

  // src/find.ts
  const sleep = ms => new Promise(done => setTimeout(done, ms));

  async function until(going, find, ms) {
    const end = performance.now() + ms;

    while (!going.over()) {
      const found = find();
      if (found || performance.now() > end) return found;
      await sleep(30);
    }

    return void 0;
  }

  async function drawn(going, index) {
    const region = await until(going, transcript, 1e3);
    if (!region) return void 0;
    const first = () =>
      Number(
        region.querySelector('[data-turn]')?.getAttribute('data-turn') ?? NaN,
      );

    await until(going, () => !Number.isNaN(first()), 3e3);

    if (first() > index) {
      let scroller = region;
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
        scroller.scrollTop = scroller.clientHeight * 2;
        await sleep(50);
        scroller.scrollTop = 0;
        if (await until(going, () => first() < was, 700)) tries = -1;
      }
    }

    const turn = region.querySelector(`[data-turn="${index}"]`);
    if (!turn) return void 0;
    if (!turn.textContent) turn.scrollIntoView({block: 'center'});
    await until(going, () => turn.textContent, 1e3);

    return turn;
  }

  async function land(going, mark) {
    const turn = await drawn(going, mark.turn);

    const marked = () => {
      const lines = turn ? linesOf(turn) : [];
      const texts = lines.map(each => each.text);

      return lines[pickLine(texts, mark)];
    };

    const line = await until(going, marked, 800);
    if (going.over()) return false;
    const column = Math.min(mark.column, (line?.text.length ?? 1) - 1);
    const part = line?.parts.findLast(p => p.at <= column);

    if (!part) {
      going.say('That place is gone');

      return false;
    }

    part.node.parentElement?.scrollIntoView({
      block: 'center',
      inline: 'nearest',
    });

    getSelection()?.collapse(part.node, part.from + column - part.at);
    document.dispatchEvent(new Event('vim-follow'));
    going.say('');

    return true;
  }

  async function open(going, mark) {
    const row = document.querySelector(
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

    if (!(await until(going, there, row ? 3e3 : 2e4))) {
      if (row && !going.over()) going.say('That thread couldn’t be opened');

      return false;
    }

    const on = inThread(going, mark);
    await sleep(400);
    if (!on.over()) on.focusTranscript();

    return !on.over();
  }

  const inThread = (going, mark) => ({
    ...going,
    over: () => going.over() || currentThread()?.id !== mark.thread,
  });

  async function goTo(going, mark) {
    if (currentThread()?.id !== mark.thread && !(await open(going, mark)))
      return false;

    if (!transcript()) {
      going.say('Show the conversation first');

      return false;
    }

    return land(inThread(going, mark), mark);
  }

  // src/style.ts
  const CSS_TEXT = `
.vim-marks {
  position: absolute; left: 50%; translate: -50%; box-sizing: border-box; pointer-events: auto; outline: none;
  background: var(--color-surface); color: var(--color-ink); border: 1px solid var(--color-hairline-strong);
  border-radius: var(--radius-card); box-shadow: var(--shadow-lg); font: var(--text-small-size) var(--font-sans);
}
.vim-marks-note, .vim-marks-ask { top: 56px; padding: 6px 12px; white-space: nowrap; }
.vim-marks-list { top: 96px; width: min(560px, 90vw); max-height: 60vh; overflow: auto; padding: 6px; }
.vim-marks-list div { display: flex; gap: 10px; padding: 7px 8px; border-radius: 6px; }
.vim-marks-list div[aria-selected=true] { background: var(--color-selected); color: var(--color-on-selected); }
.vim-marks kbd { font-family: var(--font-mono); min-width: 1ch; }
.vim-marks-list span { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.vim-marks small { max-width: 30%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; opacity: 0.6; }
.vim-marks p { margin: 0; padding: 6px 8px 2px; color: var(--color-muted-ink); }
`;

  // src/main.ts
  let before;
  let panel;
  let back = () => false;
  let run = 0;
  let noteTimer;
  const element = (tag, text = '') =>
    Object.assign(document.createElement(tag), {textContent: text});

  const note = element('div');
  note.className = 'vim-marks vim-marks-note';
  note.setAttribute('role', 'status');
  werk.ui.style(CSS_TEXT);

  function say(text) {
    clearTimeout(noteTimer);
    note.textContent = text;
    if (!text) return void note.remove();
    werk.ui.root().append(note);
    noteTimer = setTimeout(() => note.remove(), 3e3);
  }

  const marks = () => ({
    ...werk.storage.get('marks'),
  });

  const isUpper = letter => letter === letter.toUpperCase();
  const keyOf = (letter, thread = '') =>
    isUpper(letter) ? letter : `${thread} ${letter}`;

  function shown() {
    const thread = currentThread()?.id;

    return Object.entries(marks())
      .filter(([key]) => key.length === 1 || key.startsWith(`${thread} `))
      .map(([key, mark]) => [key.slice(-1), mark])
      .sort(
        ([a], [b]) =>
          Number(isUpper(a)) - Number(isUpper(b)) || a.localeCompare(b),
      );
  }

  const lent = () => document.documentElement.dataset.vimCount !== void 0;

  async function go(mark, from = here()) {
    const mine = ++run;
    const going = {
      over: () => mine !== run,
      say,
      palette: query => werk.palette.open(query),
      focusTranscript: () => void werk.focus.set('transcript'),
    };

    if (await goTo(going, mark)) before = from ?? before;
  }

  function close(restore = true) {
    if (!panel) return;
    const old = panel;
    panel = void 0;
    old.remove();
    if (restore && !back()) werk.focus.set('transcript');
  }

  function show(className, keys) {
    close();
    say('');
    back = werk.focus.save();
    const own = element('div');
    own.className = `vim-marks ${className}`;
    own.tabIndex = -1;
    own.setAttribute('role', 'dialog');
    own.setAttribute('aria-label', 'Marks');

    own.onkeydown = event => {
      if (
        event.metaKey ||
        ['Shift', 'CapsLock', 'AltGraph'].includes(event.key)
      )
        return;
      event.preventDefault();
      keys(event);
    };

    own.onblur = () => void (panel === own && close(false));
    panel = own;
    werk.ui.root().append(own);
    own.focus();

    return own;
  }

  function ask(label, take) {
    show('vim-marks-ask', event => {
      close();
      const key =
        event.key === 'Dead' && event.code === 'Quote' ? "'" : event.key;

      if (key !== 'Escape') take(key);
    }).textContent = label;
  }

  function set() {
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
      werk.storage.set('marks', {
        ...marks(),
        [keyOf(letter, mark.thread)]: mark,
      });

      say(`Mark ${letter} set`);
    });
  }

  function jump() {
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

  function list() {
    run++;
    let selected = 0;
    let rows = shown();
    const from = lent() ? here() : void 0;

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

    const move = step => {
      selected = Math.max(0, Math.min(rows.length - 1, selected + step));
      draw();
    };

    const keys = {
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

  werk.commands.register({
    id: 'set',
    title: 'Marks: set a mark here',
    run: set,
  });

  werk.commands.register({id: 'jump', title: 'Marks: go to a mark', run: jump});
  werk.commands.register({
    id: 'list',
    title: 'Marks: show and delete',
    keywords: 'vim mark bookmark',
    run: list,
  });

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
    panel = void 0;
  });
})();
