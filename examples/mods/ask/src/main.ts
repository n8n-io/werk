/**
 * The agent's questions one at a time, above the message box. It never answers by itself: `send` runs only from the
 * user's own key or click, which the app also checks.
 */
import type {
  WerkQuestion,
  WerkQuestionItem,
} from '../../../../packages/host/skills/mod-author/werk';
import {
  actionFor,
  answersOf,
  type At,
  type Draft,
  draftFor,
  type Given,
  hasSummary,
  lastStep,
  nothing,
  optionsOf,
  pick,
  prune,
  valueOf,
  writeOwn,
} from './flow';
import {CSS_TEXT} from './style';
import {content, rowCount} from './view';

const HIDDEN = 'data-werk-ask-hidden';
const NOT_SENT =
  "That didn't go through. Try again, or answer on the card in the thread.";

const SEND_TIMEOUT_MS = 5000;
const SAVE_DELAY_MS = 200;

let questions: WerkQuestion[] = [];
let drafts = werk.storage.get<Record<string, Draft>>('drafts') ?? {};
let panel: HTMLElement | null = null;
/** The card the panel was last shown for, so only a new one may take the keyboard. */
let shown: string | null = null;
let sending: {id: string; timer: number} | null = null;
let failed: string | null = null;
let saving = 0;
let commandOff: (() => void) | null = null;
/** Something went wrong: the panel stays away and the app's card is the way to answer. */
let broken = false;

werk.ui.style(CSS_TEXT);

const current = (): WerkQuestion | undefined => questions[0];

const draftOf = (q: WerkQuestion): Draft =>
  draftFor(q, drafts[q.id], Date.now());

// ---- Keeping what was picked ----

function flush(): void {
  if (!saving) return;
  clearTimeout(saving);
  saving = 0;

  try {
    drafts = prune(drafts, Date.now());
    werk.storage.set('drafts', drafts);
  } catch (err) {
    console.warn('Ask: the draft was not kept:', err);
  }
}

function keep(id: string, draft: Draft): void {
  drafts[id] = {...draft, at: Date.now()};
  clearTimeout(saving);
  saving = window.setTimeout(flush, SAVE_DELAY_MS);
}

function forget(id: string): void {
  if (!drafts[id]) return;
  delete drafts[id];
  saving ||= window.setTimeout(flush, SAVE_DELAY_MS);
}

// ---- The page ----

/** The message box beside the transcript, where there are several. */
function composerBox(): HTMLElement | null {
  const transcript = document.querySelector('[data-nav-region="transcript"]');
  let best: {box: HTMLElement; far: number} | null = null;

  for (const input of document.querySelectorAll<HTMLElement>(
    '[data-composer-input]',
  )) {
    const box = input.closest<HTMLElement>('[data-composer-box]');
    if (!transcript || !box?.parentElement || !input.offsetParent) continue;
    let far = 0;
    for (
      let at: Element | null = box;
      at && !at.contains(transcript);
      at = at.parentElement
    )
      far++;
    if (!best || far < best.far) best = {box, far};
  }

  return best?.box ?? null;
}

/** The app's own cards for this question: those in the transcript that ask one of its prompts. */
function cardsOf(q: WerkQuestion): HTMLElement[] {
  const all = document.querySelectorAll<HTMLElement>(
    '[data-nav-region="transcript"] [data-question-card]',
  );

  return [...all].filter(card => {
    const heading = card.querySelector('h2')?.textContent ?? '';

    return q.questions.some(
      item => heading === item.prompt || heading === `${item.prompt}Pick any`,
    );
  });
}

function unhide(keepThese: readonly Element[] = []): void {
  for (const card of document.querySelectorAll(`[${HIDDEN}]`))
    if (!keepThese.includes(card)) card.removeAttribute(HIDDEN);
}

/** Puts the panel above the message box and lets the app's card give way. Safe to run at any time. */
function place(): boolean {
  const q = current();
  const box = composerBox();

  if (!q || !panel || !box) {
    panel?.remove();
    unhide();

    return false;
  }

  const above =
    panel.parentElement === box.parentElement &&
    panel.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING;

  if (!above) box.parentElement!.insertBefore(panel, box);
  const hides = !draftOf(q).away && failed !== q.id;
  const cards = hides ? cardsOf(q) : [];
  unhide(cards);
  for (const card of cards)
    if (!card.hasAttribute(HIDDEN)) card.setAttribute(HIDDEN, '');
  panel.toggleAttribute('data-hides', hides);

  return true;
}

const inPanel = (): boolean => Boolean(panel?.contains(document.activeElement));

function remove(): void {
  panel?.remove();
  panel = null;
  unhide();
}

/** Draws the panel again. `focus` moves the keyboard: the key of an element, or `start` for the step's own. */
function render(focus?: string): void {
  const q = current();

  if (!q || broken) {
    remove();

    return;
  }

  if (!panel) {
    panel = document.createElement('section');
    panel.className = 'werk-ask';
    panel.dataset.werkMod = werk.mod.id;
    panel.tabIndex = -1;
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', 'Questions from the agent');
    panel.addEventListener('keydown', onKey);
  }

  const before = inPanel()
    ? ((document.activeElement as HTMLElement).dataset.key ?? '')
    : undefined;

  const draft = draftOf(q);
  panel.toggleAttribute('data-away', Boolean(draft.away));
  panel.replaceChildren(
    ...content({
      question: q,
      draft,
      more: questions.length - 1,
      sending: sending?.id === q.id,
      error: failed === q.id ? NOT_SENT : '',
      on: {
        option: safely(index => choose(index, true)),
        typed: safely(typed),
        back: safely(() => goTo(draftOf(q).step - 1)),
        next: safely(next),
        skip: safely(skip),
        goTo: safely(goTo),
        away: safely(setAway),
      },
    }),
  );

  if (!place()) return;
  const target = focus ?? before;
  if (target !== undefined) moveTo(target);
}

function moveTo(key: string): void {
  if (!panel) return;
  const byKey = (k: string) =>
    panel!.querySelector<HTMLElement>(`[data-key="${k}"]:enabled`);

  let to = byKey(key);

  if (key === 'start') {
    const picked = panel.querySelector<HTMLElement>(
      '[data-row][aria-checked="true"]',
    );

    const written = panel.querySelector<HTMLElement>('[data-field]');
    const rows = panel.querySelector<HTMLElement>('[data-row]');
    to = picked ?? rows ?? written ?? byKey('next') ?? byKey('return');
  }

  (to ?? panel).focus({preventScroll: true});
  to?.scrollIntoView({block: 'nearest'});
}

// ---- What the user does ----

interface Step {
  q: WerkQuestion;
  draft: Draft;
  item: WerkQuestionItem | undefined;
  given: Given;
}

function step(): Step | null {
  const q = current();
  if (!q) return null;
  const draft = draftOf(q);
  const item = q.questions[draft.step];

  return {q, draft, item, given: (item && draft.given[item.id]) || nothing()};
}

function change(s: Step, given: Given): void {
  keep(s.q.id, {...s.draft, given: {...s.draft.given, [s.item!.id]: given}});
}

function choose(index: number, clicked = false): void {
  const s = step();
  if (!s?.item || sending || index >= rowCount(s.item)) return;
  const option = optionsOf(s.item)[index];
  const given = option
    ? pick(s.item, s.given, option.label)
    : writeOwn(s.item, s.given);

  change(s, given);

  if (!option && given.own !== undefined) return render('own');
  // A click on the one answer goes on, where there's still a look at them all before sending.
  if (clicked && option && !s.item.multiple && hasSummary(s.q))
    return goTo(s.draft.step + 1);
  render(`row-${index}`);
}

/** Words typed: kept, without drawing the field again under the cursor. */
function typed(text: string): void {
  const s = step();
  if (!s?.item) return;
  const given = {picked: s.item.multiple ? s.given.picked : [], own: text};
  change(s, given);
  const button = panel?.querySelector<HTMLButtonElement>('[data-key="next"]');
  if (button) button.disabled = valueOf(s.item, given) === undefined;

  if (!s.item.multiple) {
    for (const row of panel?.querySelectorAll('[role="radio"]') ?? []) {
      const own =
        row.getAttribute('data-key') === `row-${s.item.options.length}`;

      row.setAttribute('aria-checked', String(own));
      row.querySelector('.werk-ask-mark')!.textContent = own ? '✓' : '';
    }
  }
}

function goTo(to: number): void {
  const s = step();
  if (!s || sending) return;
  const at = Math.max(0, Math.min(lastStep(s.q), to));
  keep(s.q.id, {...s.draft, step: at});
  // The summary's keyboard is on Send.
  render(hasSummary(s.q) && at === s.q.questions.length ? 'next' : 'start');
}

function next(): void {
  const s = step();
  if (!s || sending) return;
  const summary = hasSummary(s.q) && s.draft.step === s.q.questions.length;

  if (!summary) {
    if (!s.item) return;
    // Coming back to a skipped question and going on answers it again.
    const given = {...s.given};
    delete given.skipped;
    if (valueOf(s.item, given) === undefined) return;
    change(s, given);
    if (hasSummary(s.q)) return goTo(s.draft.step + 1);
  }

  send();
}

function skip(): void {
  const s = step();
  if (!s?.item || sending) return;
  change(s, {picked: [], skipped: true});
  goTo(s.draft.step + 1);
}

/** Only ever reached from a press of the user's own. */
function send(): void {
  const q = current();
  if (!q) return;
  const answers = answersOf(q, draftOf(q));
  if (!Object.keys(answers).length) return;
  flush();

  if (!werk.questions.answer(q.id, answers)) {
    failed = q.id;

    return render('next');
  }

  failed = null;
  const had = inPanel();
  sending = {
    id: q.id,
    timer: window.setTimeout(
      safely(() => {
        sending = null;
        failed = q.id;
        render();
      }),
      SEND_TIMEOUT_MS,
    ),
  };

  render(had ? 'panel' : undefined);
}

function setAway(away: boolean): void {
  const q = current();
  if (!q) return;
  keep(q.id, {...draftOf(q), away});
  flush();
  render(away ? undefined : 'start');
  // Over to the app's card.
  if (away)
    cardsOf(q)[0]?.querySelector<HTMLElement>('input, textarea')?.focus();
}

function open(): void {
  const q = current();
  if (!q) return;
  broken = false;
  if (draftOf(q).away) keep(q.id, {...draftOf(q), away: false});
  const s = draftOf(q);
  render(hasSummary(q) && s.step === q.questions.length ? 'next' : 'start');
}

function at(target: EventTarget | null): At {
  const node = target as HTMLElement;
  if (node.dataset.field) return node.dataset.field as At;
  if (node.hasAttribute('data-row')) return 'row';

  return node === panel ? 'panel' : 'button';
}

function onKey(event: KeyboardEvent): void {
  safely(() => {
    const where = at(event.target);
    const action = actionFor(event, where);
    const s = step();
    if (!action || !s || (draftOf(s.q).away && action.do !== 'swallow')) return;
    event.preventDefault();
    event.stopPropagation();
    const rows = [
      ...(panel?.querySelectorAll<HTMLElement>('.werk-ask-body button') ?? []),
    ];

    const index = rows.indexOf(event.target as HTMLElement);

    switch (action.do) {
      case 'option':
        return choose(action.index);

      case 'move': {
        const to =
          index < 0 ? (action.by > 0 ? 0 : rows.length - 1) : index + action.by;

        const row = rows[Math.max(0, Math.min(rows.length - 1, to))];
        row?.focus({preventScroll: true});

        return row?.scrollIntoView({block: 'nearest'});
      }

      case 'choose': {
        const i = Number((event.target as HTMLElement).dataset.key?.slice(4));
        if (!s.item) return;
        const onOwn = i >= s.item.options.length;
        // Nothing written yet: to the field. Where several may be picked and some are, Enter goes on with them.
        if (onOwn && !s.given.own?.trim() && s.given.picked.length === 0)
          return choose(i);

        if (s.item.multiple) {
          return valueOf(s.item, {...s.given, skipped: false}) === undefined
            ? choose(i)
            : next();
        }

        if (onOwn) return s.given.own?.trim() ? next() : choose(i);
        change(s, pick(s.item, s.given, optionsOf(s.item)[i]!.label));

        return next();
      }

      case 'next':
        return next();
      case 'back':
        return goTo(s.draft.step - 1);
      case 'leave-field':
        return s.item?.type === 'text'
          ? panel?.focus()
          : moveTo(`row-${s.item!.options.length}`);
      case 'away':
        return setAway(true);
      case 'swallow':
        return;
    }
  })();
}

// ---- When to show ----

const observer = new MutationObserver(
  safely(() => {
    if (current() && panel) place();
    else if (current()) render();
  }),
);

/** Whatever goes wrong in here, the app's own card comes back. */
function safely<A extends unknown[]>(
  fn: (...args: A) => unknown,
): (...args: A) => void {
  return (...args) => {
    try {
      fn(...args);
    } catch (err) {
      broken = true;
      observer.disconnect();
      remove();
      throw err;
    }
  };
}

function onQuestions(next_: WerkQuestion[]): void {
  const had = inPanel();
  questions = next_;
  const q = current();

  if (sending && !next_.some(n => n.id === sending!.id)) {
    // Gone from the list: answered, unless the user only left its thread.
    clearTimeout(sending.timer);
    forget(sending.id);
    sending = null;
  }

  // What this thread no longer asks was answered or given up.
  if (q)
    for (const [id, draft] of Object.entries(drafts))
      if (draft.thread === q.thread && !next_.some(n => n.id === id))
        forget(id);

  if (!q) {
    observer.disconnect();
    commandOff?.();
    commandOff = null;
    shown = null;
    remove();
    // The panel had the keyboard, so it goes back to where one types.
    if (had) werk.focus.set('composer');

    return;
  }

  commandOff ??= werk.commands.register({
    id: 'answer',
    title: "Answer the agent's questions one at a time",
    keywords: 'ask question panel',
    run: safely(open),
  });

  observer.observe(document.body, {childList: true, subtree: true});

  const arrived = shown !== q.id;
  shown = q.id;
  // Like the app's card, it takes the keyboard only when nothing else has it, or that card did.
  const active = document.activeElement;
  const free =
    !active ||
    active === document.body ||
    cardsOf(q).some(card => card.contains(active));

  const takes = arrived && !draftOf(q).away && (free || had);
  render();

  if (takes && panel?.isConnected) {
    // Not onto a choice: a stray Enter must send nothing.
    const written = q.questions[draftOf(q).step]?.type === 'text';
    moveTo(written ? 'own' : 'panel');
  }
}

werk.questions.watch(safely(onQuestions));

werk.keys.on('Alt+q', safely(open));

werk.onStop(() => {
  flush();
  observer.disconnect();
  if (sending) clearTimeout(sending.timer);
  remove();
});
