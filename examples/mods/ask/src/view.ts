import type {
  WerkQuestion,
  WerkQuestionItem,
} from '../../../../packages/host/skills/mod-author/werk';
/** The panel's elements for one state. Text only ever goes in as text. */
import {
  type Draft,
  type Given,
  hasSummary,
  lastStep,
  nothing,
  optionsOf,
  valueOf,
  words,
} from './flow';

export interface View {
  question: WerkQuestion;
  draft: Draft;
  /** How many more cards wait after this one. */
  more: number;
  sending: boolean;
  error: string;
  on: {
    option(index: number): void;
    typed(text: string): void;
    back(): void;
    next(): void;
    skip(): void;
    goTo(step: number): void;
    away(away: boolean): void;
  };
}

type Attrs = Record<string, string | boolean | undefined>;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string | false | undefined)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);

  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    node.setAttribute(name, value === true ? '' : value);
  }

  node.append(...children.filter(c => c !== false && c !== undefined));

  return node;
}

function button(
  label: string,
  key: string,
  onClick: () => void,
  attrs: Attrs = {},
): HTMLButtonElement {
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

/** How many rows the question has to pick from, the one for own words included. */
export const rowCount = (item: WerkQuestionItem): number =>
  item.type === 'text' ? 0 : item.options.length + (item.allowsText ? 1 : 0);

function row(
  index: number,
  multiple: boolean,
  checked: boolean,
  onClick: () => void,
  label: string,
  description?: string,
  recommended?: boolean,
): HTMLElement {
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
      description ? el('span', {class: 'werk-ask-quiet'}, description) : false,
    ),
    recommended ? el('span', {class: 'werk-ask-tag'}, 'Recommended') : false,
  );

  node.addEventListener('click', onClick);

  return node;
}

function field(item: WerkQuestionItem, given: Given, view: View): HTMLElement {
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
    rows: long ? '4' : undefined,
  });

  node.value = given.own ?? '';
  node.addEventListener('input', () => view.on.typed(node.value));

  return node;
}

function questionBody(
  item: WerkQuestionItem,
  given: Given,
  view: View,
): HTMLElement {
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
        given.own !== undefined,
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
    item.type === 'text' || given.own !== undefined
      ? field(item, given, view)
      : false,
  );
}

function summary(view: View): HTMLElement {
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

/** What goes inside the panel. */
export function content(view: View): Node[] {
  const {question, draft, sending, on} = view;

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
  const item = question.questions[Math.min(draft.step, total - 1)]!;
  const given = draft.given[item.id] ?? nothing();
  const last = draft.step === lastStep(question);
  const answered = question.questions.some(
    i => valueOf(i, draft.given[i.id] ?? nothing()) !== undefined,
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
      ? button('Back', 'back', on.back, {disabled: sending})
      : false,
    total > 1 && !atSummary
      ? button('Skip', 'skip', on.skip, {disabled: sending})
      : false,
    button(sending ? 'Sending…' : last ? 'Send' : 'Next', 'next', on.next, {
      class: 'werk-ask-primary',
      disabled:
        sending ||
        (atSummary
          ? !answered
          : valueOf(item, {...given, skipped: false}) === undefined),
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
