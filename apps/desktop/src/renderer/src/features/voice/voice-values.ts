import type {AppSettings} from '@n8n-werk/protocol/host-api/types';

import {norm, scoreMatch} from './voice-match';

/** What a setting holds. */
export type Value = string | number | boolean | string[] | null;

export interface Choice {
  value: string;
  label: string;
}

/** What a setting takes. */
export type Kind =
  | {type: 'switch'}
  | {type: 'choice'; options: readonly Choice[]}
  /** Known only while the app runs, such as the user's own themes. */
  | {type: 'named'; what: string; options: () => readonly Choice[]}
  | {type: 'number'; min?: number; max?: number; unit?: string}
  | {type: 'model'; auto: string}
  | {type: 'text'; what: string}
  | {type: 'list'; what: string};

/** Something with a name and a value of one kind: a setting of the app or of a mod. */
export interface Named {
  /** As its page calls it. */
  title: string;
  kind: Kind;
}

export const plain = (...values: readonly string[]): readonly Choice[] =>
  values.map(value => ({value, label: value}));

/** The numbers it takes, or nothing when any will do. */
function range({min, max}: Extract<Kind, {type: 'number'}>): string {
  if (min !== undefined && max !== undefined) return `${min}-${max}`;
  if (min !== undefined) return `${min} or more`;

  return max === undefined ? '' : `up to ${max}`;
}

/** What the model may pass for a setting. */
export function accepts(kind: Kind): string {
  switch (kind.type) {
    case 'switch':
      return 'on/off';
    case 'choice':
      return kind.options.map(o => o.value).join('|');
    case 'number':
      return `${range(kind) || 'a number'}${kind.unit ? ` ${kind.unit}` : ''}`;
    case 'model':
      return `a model or "${kind.auto}"`;
    case 'named':
    case 'text':
      return kind.what;
    case 'list':
      return `list of ${kind.what}`;
  }
}

/** The option a word means: by its value, its exact label, then the closest one, the shortest of equals. */
export function pickChoice(
  options: readonly Choice[],
  wanted: string,
): Choice | undefined {
  const want = norm(wanted);

  return (
    options.find(o => norm(o.value) === want || norm(o.label) === want) ??
    options
      .map(option => ({
        option,
        score: Math.max(
          scoreMatch(option.label, wanted),
          scoreMatch(option.value, wanted),
        ),
      }))
      .filter(o => o.score >= 60)
      .sort(
        (a, b) =>
          b.score - a.score || a.option.label.length - b.option.label.length,
      )[0]?.option
  );
}

const ON = /^(?:on|true|yes|enabled?|1)$/i;
const OFF = /^(?:off|false|no|disabled?|0)$/i;

const modelChoices = (settings: Pick<AppSettings, 'models'>): Choice[] =>
  settings.models.map(m => ({value: m.id, label: m.name}));

/** The value to save for what the model passed, or why it can't be. */
export function parse(
  {title, kind}: Named,
  raw: unknown,
  settings: Pick<AppSettings, 'models'>,
): {value: Value} | {problem: string} {
  const text =
    typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';

  const among = (options: readonly Choice[]) => {
    const found = pickChoice(options, text);

    return found
      ? {value: found.value}
      : {
          problem: `${title} can be: ${options
            .map(o => o.label)
            .slice(0, 40)
            .join(', ')}.`,
        };
  };

  switch (kind.type) {
    case 'switch':
      if (typeof raw === 'boolean') return {value: raw};
      if (ON.test(text)) return {value: true};
      if (OFF.test(text)) return {value: false};

      return {problem: `${title} is on or off.`};

    case 'number': {
      const value = Number(text.replaceAll(',', ''));

      return text &&
        Number.isFinite(value) &&
        value >= (kind.min ?? -Infinity) &&
        value <= (kind.max ?? Infinity)
        ? {value}
        : {
            problem:
              kind.min !== undefined && kind.max !== undefined
                ? `${title} goes from ${kind.min} to ${kind.max}.`
                : `${title} takes ${range(kind) || 'a number'}.`,
          };
    }

    case 'choice':
      return among(kind.options);

    case 'named':
      return among(kind.options());

    case 'model':
      return raw === null ||
        /^auto(?:matic)?$/i.test(text) ||
        text === kind.auto
        ? {value: null}
        : among(modelChoices(settings));

    case 'text':
      return typeof raw === 'string'
        ? {value: raw.trim()}
        : {problem: `${title} is ${kind.what}.`};

    case 'list':
      return Array.isArray(raw) && raw.every(r => typeof r === 'string')
        ? {value: raw}
        : {problem: `${title} is a list of ${kind.what}.`};
  }
}

/** A saved value in the words the Settings page uses. */
export function inWords(
  {kind}: Pick<Named, 'kind'>,
  value: Value,
  settings: Pick<AppSettings, 'models'>,
): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (Array.isArray(value)) return value.join(', ') || 'none';

  if (kind.type === 'model') {
    return value === null
      ? kind.auto
      : (modelChoices(settings).find(m => m.value === value)?.label ??
          String(value));
  }

  const options =
    kind.type === 'choice'
      ? kind.options
      : kind.type === 'named'
        ? kind.options()
        : [];

  return (
    options.find(o => o.value === value)?.label ??
    (value === null || value === '' ? 'default' : String(value))
  );
}
