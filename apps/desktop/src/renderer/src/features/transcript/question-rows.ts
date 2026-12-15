import type {Question} from '@n8n-loop/protocol';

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

/** A question's rows: its options narrowed by the filter, then the user's own answer, added or to add. */
export function rowsOf(q: Question, d: Draft, query: string): Row[] {
  if (q.type === 'confirm')
    return [true, false].map(yes => {
      const label = q.labels?.[yes ? 0 : 1] ?? (yes ? 'Yes' : 'No');

      return {
        kind: yes ? 'yes' : 'no',
        value: label,
        label,
        selected: d.yes === yes,
      };
    });
  if (q.type !== 'choice') return [];

  const typed = query.trim();
  const lower = typed.toLowerCase();
  const options = q.options ?? [];
  const rows: Row[] = options
    .filter(o => o.label.toLowerCase().includes(lower))
    .map(o => ({
      kind: 'option',
      value: o.label,
      label: o.label,
      description: o.description,
      recommended: o.label === q.recommended,
      selected: d.choices.includes(o.label),
    }));

  // The answer typed in stays in view as a picked row, for one answer as for any: picking it clears the field, and
  // without it the beat before the next question (or coming back to this one) would show nothing picked.
  // The filter narrows it like an option, so typing a different answer puts "Add …" under the cursor rather than the
  // answer it would replace.
  const added = d.text.trim();
  if (added && added.toLowerCase().includes(lower))
    rows.push({kind: 'added', value: added, label: added, selected: true});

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

  return rows;
}
