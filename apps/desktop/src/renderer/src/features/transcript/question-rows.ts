import type {Question} from '@n8n-werk/protocol';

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

/** A question's rows: its options narrowed by the filter, then the user's own answer, added or to add. */
export function rowsOf(q: Question, d: Draft, query: string): Row[] {
  if (q.type === 'text') return [];

  const typed = query.trim();
  const lower = typed.toLowerCase();
  const options = q.type === 'confirm' ? confirmRows(q, d) : optionRows(q, d);
  const rows = options.filter(o => o.label.toLowerCase().includes(lower));

  const added = d.text.trim();
  if (
    typed &&
    lower !== added.toLowerCase() &&
    !options.some(o => o.label.toLowerCase() === lower)
  )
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
