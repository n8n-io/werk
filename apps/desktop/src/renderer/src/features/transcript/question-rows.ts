import {parseConfirmAnswer, type Question} from '@n8n-werk/protocol';

/** What the user has filled in for one question so far. */
export interface Draft {
  choices: string[];
  text: string;
  yes?: boolean;
}

/** One row of the menu. */
export interface Row {
  /**
   * option: one of the question's options. yes, no: a confirm's two answers. own: the "Add …" row made from what's
   * typed into the filter. added: the user's own answer, once given.
   */
  kind: 'option' | 'yes' | 'no' | 'own' | 'added';
  /** The option or the typed answer itself. */
  value: string;
  label: string;
  description?: string;
  recommended?: boolean;
  selected: boolean;
}

function confirmRows(q: Question, d: Draft): Row[] {
  return [true, false].map(yes => {
    const label = q.labels?.[yes ? 0 : 1] ?? (yes ? 'Yes' : 'No');

    return {
      kind: yes ? 'yes' : 'no',
      value: label,
      label,
      selected: d.yes === yes,
    };
  });
}

function optionRows(q: Question, d: Draft): Row[] {
  return (q.options ?? []).map(o => ({
    kind: 'option',
    value: o.label,
    label: o.label,
    description: o.description,
    recommended: o.label === q.recommended,
    selected: d.choices.includes(o.label),
  }));
}

/** The row that typing its whole label picks, or a plain yes or no for a confirm. */
function exactRow(q: Question, rows: Row[], typed: string): Row | undefined {
  if (q.type === 'confirm') {
    const {yes} = parseConfirmAnswer(q, typed);

    return rows.find(r => yes !== undefined && (r.kind === 'yes') === yes);
  }

  return rows.find(r => r.label.toLowerCase() === typed.toLowerCase());
}

/**
 * The row to pick when the user moves on (Send, Next, ⌘↵) with text still in the field, so it isn't dropped: the
 * current one, as Enter would. A pick-any question only takes text that can't be a filter, as its options are ticked
 * one by one.
 */
export function typedRow(
  q: Question,
  rows: Row[],
  at: number,
  query: string,
): Row | undefined {
  if (!query.trim()) return undefined;
  if (q.type === 'choice' && q.multiple)
    return rows[0]?.kind === 'own' ? rows[0] : undefined;

  return rows[at]?.selected ? undefined : rows[at];
}

/** A question's rows: its options narrowed by the filter, then the user's own answer, added or to add. */
export function rowsOf(q: Question, d: Draft, query: string): Row[] {
  if (q.type === 'text') return [];

  const typed = query.trim();
  const lower = typed.toLowerCase();
  const options = q.type === 'confirm' ? confirmRows(q, d) : optionRows(q, d);
  const exact = typed ? exactRow(q, options, typed) : undefined;
  // What was typed in full goes first, where Enter picks it: "no" is No, not the "Delete now" that contains it.
  const rows = options.filter(
    o => o !== exact && o.label.toLowerCase().includes(lower),
  );

  if (exact) rows.unshift(exact);

  const added = d.text.trim();
  if (typed && lower !== added.toLowerCase() && !exact)
    rows.push({
      kind: 'own',
      value: typed,
      label: `Add “${typed}”`,
      selected: false,
    });

  if (added && added.toLowerCase().includes(lower))
    rows.push({kind: 'added', value: added, label: added, selected: true});

  return rows;
}
