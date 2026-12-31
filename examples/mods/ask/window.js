// Built from src/ by build.mjs: change that and build again.
(() => {
  // src/flow.ts
  const MAX_DRAFTS = 30;
  const MAX_DRAFT_CHARS = 4e5;
  const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1e3;
  const nothing = () => ({picked: []});
  const optionsOf = item => [
    ...item.options.filter(o => o.recommended),
    ...item.options.filter(o => !o.recommended),
  ];

  const hasSummary = q => q.questions.length > 1;
  const lastStep = q => (hasSummary(q) ? q.questions.length : 0);

  function draftFor(q, stored, now) {
    const given = {};

    for (const item of q.questions) {
      const before = stored?.given?.[item.id];
      const labels = item.options.map(o => o.label);
      if (before) {
        given[item.id] = {
          picked: (before.picked ?? []).filter(l => labels.includes(l)),
          ...(typeof before.own === 'string' ? {own: before.own} : {}),
          ...(before.skipped ? {skipped: true} : {}),
        };
      } else if (item.type === 'text' && item.default) {
        given[item.id] = {picked: [], own: item.default};
      } else given[item.id] = nothing();
    }

    return {
      thread: q.thread,
      step: Math.max(0, Math.min(lastStep(q), stored?.step ?? 0)),
      given,
      ...(stored?.away ? {away: true} : {}),
      at: stored?.at ?? now,
    };
  }

  function pick(item, given, label) {
    if (!item.multiple) return {picked: [label]};
    const on = !given.picked.includes(label);

    return {
      // In the options' order, whatever order they were picked in.
      picked: item.options
        .map(o => o.label)
        .filter(l => (l === label ? on : given.picked.includes(l))),
      ...(given.own === void 0 ? {} : {own: given.own}),
    };
  }

  function writeOwn(item, given) {
    if (!item.multiple) return {picked: [], own: given.own ?? ''};

    return given.own === void 0
      ? {picked: given.picked, own: ''}
      : {picked: given.picked};
  }

  function valueOf(item, given) {
    if (given.skipped) return void 0;
    const own = given.own?.trim();

    if (item.multiple) {
      const all = [...given.picked, ...(own ? [own] : [])];

      return all.length ? all : void 0;
    }

    if (item.type === 'text' || given.own !== void 0) return own || void 0;

    return given.picked[0];
  }

  function answersOf(q, draft) {
    const out = {};

    for (const item of q.questions) {
      const value = valueOf(item, draft.given[item.id] ?? nothing());
      if (value !== void 0) out[item.id] = value;
    }

    return out;
  }

  function words(item, given) {
    const value = valueOf(item, given);

    return value === void 0 ? 'Skipped' : [value].flat().join(', ');
  }

  function actionFor(e, at2) {
    if (e.isComposing) return void 0;
    if (e.key === 'Enter' && e.repeat) return {do: 'swallow'};
    const command = (e.metaKey || e.ctrlKey) && !e.altKey;
    if (e.key === 'Enter' && command) return {do: 'next'};
    if (e.metaKey || e.ctrlKey || e.altKey) return void 0;
    const field2 = at2 === 'field' || at2 === 'area';
    if (e.key === 'Escape') return {do: field2 ? 'leave-field' : 'away'};
    if (e.shiftKey) return void 0;

    if (field2) {
      return e.key === 'Enter' && at2 === 'field' ? {do: 'next'} : void 0;
    }

    if (/^[1-9]$/.test(e.key)) return {do: 'option', index: Number(e.key) - 1};
    if (e.key === 'ArrowDown') return {do: 'move', by: 1};
    if (e.key === 'ArrowUp') return {do: 'move', by: -1};
    if (e.key === 'ArrowLeft') return {do: 'back'};
    if (e.key === 'ArrowRight') return {do: 'next'};
    if (e.key === 'Enter' && at2 === 'row') return {do: 'choose'};

    return void 0;
  }

  function prune(drafts2, now) {
    const out = {};
    let size = 0;
    let count = 0;

    for (const [id, draft] of Object.entries(drafts2).sort(
      ([, a], [, b]) => b.at - a.at,
    )) {
      if (now - draft.at > MAX_AGE_MS || count >= MAX_DRAFTS) continue;
      size += JSON.stringify(draft).length;
      if (size > MAX_DRAFT_CHARS && count) continue;
      out[id] = draft;
      count++;
    }

    return out;
  }

  // src/style.ts
  const hover = 'color-mix(in srgb, var(--color-ink) 5%, transparent)';
  const picked = 'color-mix(in srgb, var(--color-ink) 9%, transparent)';
  const CSS_TEXT = `
/* The app's own card gives way only while the panel is really there to answer on. */
body:has(.werk-ask[data-hides]) [data-nav-region="transcript"] [data-werk-ask-hidden] { display: none !important; }
.werk-ask { display: flex; flex-direction: column; flex-shrink: 0; min-height: 0; max-height: min(55vh, 32rem);
  overflow: hidden; border: 1px solid var(--color-hairline); border-radius: var(--radius-card);
  background: var(--color-surface); box-shadow: var(--shadow-md); color: var(--color-ink);
  font-size: var(--text-small-size); outline: none; }
.werk-ask:focus-visible { border-color: var(--color-focus-ring); }
.werk-ask :focus-visible { outline: 2px solid var(--color-focus-ring); outline-offset: -2px; }
.werk-ask-head { display: flex; align-items: baseline; gap: 8px; padding: 12px 16px 8px; }
.werk-ask-prompt { flex: 1; min-width: 0; margin: 0; max-height: 8em; overflow-y: auto; white-space: pre-wrap;
  overflow-wrap: anywhere; font-size: var(--text-body-size); font-weight: 500; }
.werk-ask-quiet { color: var(--color-muted-ink); }
.werk-ask-count { flex-shrink: 0; font-variant-numeric: tabular-nums; }
.werk-ask-body { display: flex; flex-direction: column; gap: 2px; min-height: 0; overflow-y: auto; padding: 0 8px 8px; }
.werk-ask-details { flex-shrink: 0; max-height: 9em; overflow-y: auto; padding: 0 8px 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
.werk-ask-row { display: flex; flex-shrink: 0; align-items: flex-start; gap: 10px; width: 100%; padding: 7px 8px;
  border-radius: var(--radius-control); text-align: start; }
.werk-ask-row:hover { background: ${hover}; }
.werk-ask-row[aria-checked="true"] { background: ${picked}; }
.werk-ask-key { flex-shrink: 0; width: 20px; border: 1px solid var(--color-hairline); border-radius: 5px;
  text-align: center; font-size: var(--text-caption-size); color: var(--color-muted-ink); }
.werk-ask-mark { display: flex; flex-shrink: 0; align-items: center; justify-content: center; width: 14px; height: 14px;
  margin-top: 3px; border: 1px solid var(--color-muted-soft); border-radius: 50%; font-size: 10px; line-height: 1; }
[role="checkbox"] > .werk-ask-mark { border-radius: 4px; }
[aria-checked="true"] > .werk-ask-mark { border-color: var(--color-ink); background: var(--color-ink); color: var(--color-canvas); }
.werk-ask-words { display: flex; flex: 1; flex-direction: column; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.werk-ask-tag { flex-shrink: 0; border-radius: var(--radius-pill); padding: 0 8px; background: var(--color-success-soft);
  color: var(--color-success-ink); font-size: var(--text-caption-size); }
.werk-ask-field { flex-shrink: 0; width: 100%; margin-top: 4px; padding: 8px 10px; resize: none;
  border: 1px solid var(--color-hairline); border-radius: var(--radius-control); background: transparent; color: var(--color-ink); }
.werk-ask-foot { display: flex; flex-shrink: 0; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 8px;
  border-top: 1px solid var(--color-hairline-soft); background: var(--color-surface-soft); }
.werk-ask-push { margin-left: auto; }
.werk-ask-button { height: 28px; padding: 0 10px; border-radius: var(--radius-control); color: var(--color-muted-ink); }
.werk-ask-button:hover:enabled { background: var(--color-surface-strong); color: var(--color-ink); }
.werk-ask-button:disabled { opacity: 0.4; }
.werk-ask-primary, .werk-ask-primary:hover:enabled { background: var(--color-ink); color: var(--color-canvas); }
.werk-ask-error { padding: 0 16px 8px; color: var(--color-error-ink); }
.werk-ask[data-away] { flex-direction: row; align-items: center; gap: 8px; padding: 4px 8px 4px 16px; box-shadow: none; }
`;

  // src/view.ts
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);

    for (const [name, value] of Object.entries(attrs)) {
      if (value === void 0 || value === false) continue;
      node.setAttribute(name, value === true ? '' : value);
    }

    node.append(...children.filter(c => c !== false && c !== void 0));

    return node;
  }

  function button(label, key, onClick, attrs = {}) {
    const {class: extra, ...rest} = attrs;
    const node = el(
      'button',
      {
        type: 'button',
        class: `werk-ask-button ${extra ?? ''}`.trim(),
        'data-key': key,
        ...rest,
      },
      label,
    );

    node.addEventListener('click', onClick);

    return node;
  }

  const rowCount = item =>
    item.type === 'text' ? 0 : item.options.length + (item.allowsText ? 1 : 0);

  function row(
    index,
    multiple,
    checked,
    onClick,
    label,
    description,
    recommended,
  ) {
    const node = el(
      'button',
      {
        type: 'button',
        class: 'werk-ask-row',
        role: multiple ? 'checkbox' : 'radio',
        'aria-checked': String(checked),
        'data-key': `row-${index}`,
        'data-row': true,
      },
      el(
        'span',
        {class: 'werk-ask-key', 'aria-hidden': 'true'},
        String(index + 1),
      ),
      el(
        'span',
        {class: 'werk-ask-mark', 'aria-hidden': 'true'},
        checked ? '✓' : '',
      ),
      el(
        'span',
        {class: 'werk-ask-words'},
        el('span', {}, label),
        description
          ? el('span', {class: 'werk-ask-quiet'}, description)
          : false,
      ),
      recommended ? el('span', {class: 'werk-ask-tag'}, 'Recommended') : false,
    );

    node.addEventListener('click', onClick);

    return node;
  }

  function field(item, given, view) {
    const long = item.type === 'text' && item.multiline;
    const node = el(long ? 'textarea' : 'input', {
      class: 'werk-ask-field',
      'data-key': 'own',
      'data-field': long ? 'area' : 'field',
      'aria-label': item.type === 'text' ? item.prompt : 'Your own answer',
      placeholder:
        item.placeholder ??
        (item.type === 'text' ? 'Type your answer…' : 'In your own words…'),
      maxlength: '10000',
      rows: long ? '4' : void 0,
    });

    node.value = given.own ?? '';
    node.addEventListener('input', () => view.on.typed(node.value));

    return node;
  }

  function questionBody(item, given, view) {
    const rows = optionsOf(item).map((option, i) =>
      row(
        i,
        item.multiple,
        given.picked.includes(option.label),
        () => view.on.option(i),
        option.label,
        option.description,
        option.recommended,
      ),
    );

    if (item.type !== 'text' && item.allowsText) {
      const i = rows.length;
      rows.push(
        row(
          i,
          item.multiple,
          given.own !== void 0,
          () => view.on.option(i),
          'Something else…',
        ),
      );
    }

    return el(
      'div',
      {class: 'werk-ask-body'},
      item.details
        ? el('div', {class: 'werk-ask-details werk-ask-quiet'}, item.details)
        : false,
      rows.length
        ? el(
            'div',
            {
              role: item.multiple ? 'group' : 'radiogroup',
              'aria-label': item.prompt,
              class: 'werk-ask-body',
              style: 'padding:0;overflow:visible;flex-shrink:0',
            },
            ...rows,
          )
        : false,
      item.type === 'text' || given.own !== void 0
        ? field(item, given, view)
        : false,
    );
  }

  function summary(view) {
    const {question, draft} = view;

    return el(
      'div',
      {class: 'werk-ask-body'},
      ...question.questions.map((item, i) => {
        const given = draft.given[item.id] ?? nothing();
        const node = el(
          'button',
          {
            type: 'button',
            class: 'werk-ask-row',
            'data-key': `told-${i}`,
            title: 'Change this answer',
          },
          el(
            'span',
            {class: 'werk-ask-key', 'aria-hidden': 'true'},
            String(i + 1),
          ),
          el(
            'span',
            {class: 'werk-ask-words'},
            el('span', {class: 'werk-ask-quiet'}, item.prompt),
            el('span', {}, words(item, given)),
          ),
        );

        node.addEventListener('click', () => view.on.goTo(i));

        return node;
      }),
    );
  }

  function content(view) {
    const {question, draft, sending: sending2, on} = view;

    if (draft.away) {
      return [
        el(
          'span',
          {class: 'werk-ask-quiet'},
          "Answering on the thread's own card.",
        ),
        button('Answer one at a time', 'return', () => on.away(false), {
          class: 'werk-ask-push',
        }),
      ];
    }

    const total = question.questions.length;
    const atSummary = hasSummary(question) && draft.step === total;
    const item = question.questions[Math.min(draft.step, total - 1)];
    const given = draft.given[item.id] ?? nothing();
    const last = draft.step === lastStep(question);
    const answered = question.questions.some(
      i => valueOf(i, draft.given[i.id] ?? nothing()) !== void 0,
    );

    const head = el(
      'div',
      {class: 'werk-ask-head'},
      el(
        'h2',
        {class: 'werk-ask-prompt', dir: 'auto'},
        atSummary ? 'Check your answers' : item.prompt,
      ),
      !atSummary && item.multiple
        ? el('span', {class: 'werk-ask-quiet'}, 'Pick any')
        : false,
      !atSummary && total > 1
        ? el(
            'span',
            {class: 'werk-ask-quiet werk-ask-count'},
            `${draft.step + 1} of ${total}`,
          )
        : false,
      view.more
        ? el('span', {class: 'werk-ask-quiet'}, `${view.more} more waiting`)
        : false,
    );

    const foot = el(
      'div',
      {class: 'werk-ask-foot'},
      button('Answer in the thread', 'away', () => on.away(true), {
        title: 'Put this panel away (Esc)',
      }),
      el('span', {class: 'werk-ask-push'}),
      draft.step > 0
        ? button('Back', 'back', on.back, {disabled: sending2})
        : false,
      total > 1 && !atSummary
        ? button('Skip', 'skip', on.skip, {disabled: sending2})
        : false,
      button(sending2 ? 'Sending…' : last ? 'Send' : 'Next', 'next', on.next, {
        class: 'werk-ask-primary',
        disabled:
          sending2 ||
          (atSummary
            ? !answered
            : valueOf(item, {...given, skipped: false}) === void 0),
      }),
    );

    const error =
      atSummary && !answered
        ? 'Every question was skipped. To skip them all, use the card in the thread.'
        : view.error;

    return [
      head,
      atSummary ? summary(view) : questionBody(item, given, view),
      ...(error
        ? [el('div', {class: 'werk-ask-error', role: 'alert'}, error)]
        : []),
      foot,
    ];
  }

  // src/main.ts
  const HIDDEN = 'data-werk-ask-hidden';
  const NOT_SENT =
    "That didn't go through. Try again, or answer on the card in the thread.";

  const SEND_TIMEOUT_MS = 5e3;
  const SAVE_DELAY_MS = 200;
  let questions = [];
  let drafts = werk.storage.get('drafts') ?? {};
  let panel = null;
  let shown = null;
  let sending = null;
  let failed = null;
  let saving = 0;
  let commandOff = null;
  let broken = false;
  werk.ui.style(CSS_TEXT);
  const current = () => questions[0];
  const draftOf = q => draftFor(q, drafts[q.id], Date.now());

  function flush() {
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

  function keep(id, draft) {
    drafts[id] = {...draft, at: Date.now()};
    clearTimeout(saving);
    saving = window.setTimeout(flush, SAVE_DELAY_MS);
  }

  function forget(id) {
    if (!drafts[id]) return;
    delete drafts[id];
    saving ||= window.setTimeout(flush, SAVE_DELAY_MS);
  }

  function composerBox() {
    const transcript = document.querySelector('[data-nav-region="transcript"]');
    let best = null;

    for (const input of document.querySelectorAll('[data-composer-input]')) {
      const box = input.closest('[data-composer-box]');
      if (!transcript || !box?.parentElement || !input.offsetParent) continue;
      let far = 0;
      for (
        let at2 = box;
        at2 && !at2.contains(transcript);
        at2 = at2.parentElement
      )
        far++;
      if (!best || far < best.far) best = {box, far};
    }

    return best?.box ?? null;
  }

  function cardsOf(q) {
    const all = document.querySelectorAll(
      '[data-nav-region="transcript"] [data-question-card]',
    );

    return [...all].filter(card => {
      const heading = card.querySelector('h2')?.textContent ?? '';

      return q.questions.some(
        item => heading === item.prompt || heading === `${item.prompt}Pick any`,
      );
    });
  }

  function unhide(keepThese = []) {
    for (const card of document.querySelectorAll(`[${HIDDEN}]`))
      if (!keepThese.includes(card)) card.removeAttribute(HIDDEN);
  }

  function place() {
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

    if (!above) box.parentElement.insertBefore(panel, box);
    const hides = !draftOf(q).away && failed !== q.id;
    const cards = hides ? cardsOf(q) : [];
    unhide(cards);
    for (const card of cards)
      if (!card.hasAttribute(HIDDEN)) card.setAttribute(HIDDEN, '');
    panel.toggleAttribute('data-hides', hides);

    return true;
  }

  const inPanel = () => Boolean(panel?.contains(document.activeElement));

  function remove() {
    panel?.remove();
    panel = null;
    unhide();
  }

  function render(focus) {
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
      ? (document.activeElement.dataset.key ?? '')
      : void 0;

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
    if (target !== void 0) moveTo(target);
  }

  function moveTo(key) {
    if (!panel) return;
    const byKey = k => panel.querySelector(`[data-key="${k}"]:enabled`);
    let to = byKey(key);

    if (key === 'start') {
      const picked2 = panel.querySelector('[data-row][aria-checked="true"]');

      const written = panel.querySelector('[data-field]');
      const rows = panel.querySelector('[data-row]');
      to = picked2 ?? rows ?? written ?? byKey('next') ?? byKey('return');
    }

    (to ?? panel).focus({preventScroll: true});
    to?.scrollIntoView({block: 'nearest'});
  }

  function step() {
    const q = current();
    if (!q) return null;
    const draft = draftOf(q);
    const item = q.questions[draft.step];

    return {q, draft, item, given: (item && draft.given[item.id]) || nothing()};
  }

  function change(s, given) {
    keep(s.q.id, {...s.draft, given: {...s.draft.given, [s.item.id]: given}});
  }

  function choose(index, clicked = false) {
    const s = step();
    if (!s?.item || sending || index >= rowCount(s.item)) return;
    const option = optionsOf(s.item)[index];
    const given = option
      ? pick(s.item, s.given, option.label)
      : writeOwn(s.item, s.given);

    change(s, given);
    if (!option && given.own !== void 0) return render('own');
    if (clicked && option && !s.item.multiple && hasSummary(s.q))
      return goTo(s.draft.step + 1);
    render(`row-${index}`);
  }

  function typed(text) {
    const s = step();
    if (!s?.item) return;
    const given = {picked: s.item.multiple ? s.given.picked : [], own: text};
    change(s, given);
    const button2 = panel?.querySelector('[data-key="next"]');
    if (button2) button2.disabled = valueOf(s.item, given) === void 0;

    if (!s.item.multiple) {
      for (const row2 of panel?.querySelectorAll('[role="radio"]') ?? []) {
        const own =
          row2.getAttribute('data-key') === `row-${s.item.options.length}`;

        row2.setAttribute('aria-checked', String(own));
        row2.querySelector('.werk-ask-mark').textContent = own ? '✓' : '';
      }
    }
  }

  function goTo(to) {
    const s = step();
    if (!s || sending) return;
    const at2 = Math.max(0, Math.min(lastStep(s.q), to));
    keep(s.q.id, {...s.draft, step: at2});
    render(hasSummary(s.q) && at2 === s.q.questions.length ? 'next' : 'start');
  }

  function next() {
    const s = step();
    if (!s || sending) return;
    const summary2 = hasSummary(s.q) && s.draft.step === s.q.questions.length;

    if (!summary2) {
      if (!s.item) return;
      const given = {...s.given};
      delete given.skipped;
      if (valueOf(s.item, given) === void 0) return;
      change(s, given);
      if (hasSummary(s.q)) return goTo(s.draft.step + 1);
    }

    send();
  }

  function skip() {
    const s = step();
    if (!s?.item || sending) return;
    change(s, {picked: [], skipped: true});
    goTo(s.draft.step + 1);
  }

  function send() {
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

    render(had ? 'panel' : void 0);
  }

  function setAway(away) {
    const q = current();
    if (!q) return;
    keep(q.id, {...draftOf(q), away});
    flush();
    render(away ? void 0 : 'start');
    if (away) cardsOf(q)[0]?.querySelector('input, textarea')?.focus();
  }

  function open() {
    const q = current();
    if (!q) return;
    broken = false;
    if (draftOf(q).away) keep(q.id, {...draftOf(q), away: false});
    const s = draftOf(q);
    render(hasSummary(q) && s.step === q.questions.length ? 'next' : 'start');
  }

  function at(target) {
    const node = target;
    if (node.dataset.field) return node.dataset.field;
    if (node.hasAttribute('data-row')) return 'row';

    return node === panel ? 'panel' : 'button';
  }

  function onKey(event) {
    safely(() => {
      const where = at(event.target);
      const action = actionFor(event, where);
      const s = step();
      if (!action || !s || (draftOf(s.q).away && action.do !== 'swallow'))
        return;
      event.preventDefault();
      event.stopPropagation();
      const rows = [
        ...(panel?.querySelectorAll('.werk-ask-body button') ?? []),
      ];

      const index = rows.indexOf(event.target);

      switch (action.do) {
        case 'option':
          return choose(action.index);

        case 'move': {
          const to =
            index < 0
              ? action.by > 0
                ? 0
                : rows.length - 1
              : index + action.by;

          const row2 = rows[Math.max(0, Math.min(rows.length - 1, to))];
          row2?.focus({preventScroll: true});

          return row2?.scrollIntoView({block: 'nearest'});
        }

        case 'choose': {
          const i = Number(event.target.dataset.key?.slice(4));
          if (!s.item) return;
          const onOwn = i >= s.item.options.length;
          if (onOwn && !s.given.own?.trim() && s.given.picked.length === 0)
            return choose(i);

          if (s.item.multiple) {
            return valueOf(s.item, {...s.given, skipped: false}) === void 0
              ? choose(i)
              : next();
          }

          if (onOwn) return s.given.own?.trim() ? next() : choose(i);
          change(s, pick(s.item, s.given, optionsOf(s.item)[i].label));

          return next();
        }

        case 'next':
          return next();
        case 'back':
          return goTo(s.draft.step - 1);
        case 'leave-field':
          return s.item?.type === 'text'
            ? panel?.focus()
            : moveTo(`row-${s.item.options.length}`);
        case 'away':
          return setAway(true);
        case 'swallow':
          return;
      }
    })();
  }

  const observer = new MutationObserver(
    safely(() => {
      if (current() && panel) place();
      else if (current()) render();
    }),
  );

  function safely(fn) {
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

  function onQuestions(next_) {
    const had = inPanel();
    questions = next_;
    const q = current();

    if (sending && !next_.some(n => n.id === sending.id)) {
      clearTimeout(sending.timer);
      forget(sending.id);
      sending = null;
    }

    if (q) {
      for (const [id, draft] of Object.entries(drafts))
        if (draft.thread === q.thread && !next_.some(n => n.id === id))
          forget(id);
    }

    if (!q) {
      observer.disconnect();
      commandOff?.();
      commandOff = null;
      shown = null;
      remove();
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
    const active = document.activeElement;
    const free =
      !active ||
      active === document.body ||
      cardsOf(q).some(card => card.contains(active));

    const takes = arrived && !draftOf(q).away && (free || had);
    render();

    if (takes && panel?.isConnected) {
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
})();
