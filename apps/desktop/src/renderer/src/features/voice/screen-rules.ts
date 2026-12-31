import {norm, scoreMatch} from './voice-match';

export interface NamedControl {
  role: string;
  name: string;
  /** The row, card, dialog or section it sits in. */
  place: string;
  /** In an open menu, list or dialog, which the user is looking at. */
  onTop: boolean;
}

/** The options that fit a word equally well, and better than all others. Empty when none clearly does. */
export function bestOptions<T>(
  options: readonly T[],
  wanted: string,
  label: (option: T) => string,
): T[] {
  const scored = options.map(option => ({
    option,
    score: scoreMatch(label(option), wanted),
  }));

  const best = Math.max(60, ...scored.map(s => s.score));

  return scored.filter(s => s.score === best).map(s => s.option);
}

/** The option a word means, or undefined when none is clearly it or several are. */
export function pickOption<T>(
  options: readonly T[],
  wanted: string,
  label: (option: T) => string,
): T | undefined {
  const best = bestOptions(options, wanted, label);

  return best.length === 1 ? best[0] : undefined;
}

/** Whether most lines are still there: a saved switch or a new message is the same page, another view is not. */
export function isSamePage(before: string, after: string): boolean {
  const lines = before.split('\n').filter(Boolean);
  if (lines.length === 0) return after.trim() === '';
  const kept = new Set(after.split('\n'));

  return lines.filter(line => kept.has(line)).length / lines.length > 0.6;
}

/** Whether the words a step gives for a control are that control's, so a wrong id never presses something else. */
export function isNamed(control: string, words: string): boolean {
  return Math.max(scoreMatch(control, words), scoreMatch(words, control)) >= 60;
}

const RISKY =
  /\b(delete|remove|discard|erase|reset|revoke|uninstall|disconnect|overwrite|force|merge|publish|deploy|revert|sign out|log out|clear|quit|full access|always allow)\b/;

const HARMLESS =
  /\b((clear|reset) (the )?(search|filters?|selection|zoom|size|width)|remove (from )?(pin|pinned|favou?rites?|filter))\b/;

/** The word that makes a control risky to press, or null. */
export function riskyWord(name: string): string | null {
  const words = norm(name);
  if (HARMLESS.test(words)) return null;

  return RISKY.exec(words)?.[1] ?? null;
}

/** Switches that let agents or voice do more, and the way they do. */
const GRANTS: readonly {name: RegExp; turns: 'on' | 'off'}[] = [
  {name: /\bsandbox\b/, turns: 'off'},
  {name: /\bother mac apps\b/, turns: 'on'},
];

/** Buttons that let code of a repository run on this computer: a mod that came with it, or its MCP servers. */
const LETS_RUN = /^(approve and turn on|allow servers)$/;

/** Turning on a mod or a plugin starts code that may never have run here, so that waits for a yes. */
export const startsCode = (name: string, turns?: 'on' | 'off'): boolean =>
  turns === 'on' && /^toggle\b/.test(norm(name));

const FOR_GOOD =
  /\b(delete|remove|erase|reset|discard|uninstall|revoke|disconnect)\b/;

/** Outside a dialog these act at once, unless the name ends in "…": that one asks first. */
const AT_ONCE = /\b(delete|erase|uninstall)\b/;

/** Pickers that decide when something is deleted for good. A shorter time deletes it at the next cleanup. */
const DELETES_LATER = /\barchive window\b/;

/**
 * What voice leaves to the user's own hand: the press that removes something for good, now or at the next cleanup, and
 * letting agents loose. It gets them there, and a misheard word goes no further. Null when voice may do it.
 */
export function byHand(
  name: string,
  opts: {
    inDialog: boolean;
    choice?: string;
    /** What the open menu or list this is an option of belongs to. */
    pickedFor?: string;
    turns?: 'on' | 'off';
  },
): string | null {
  const lastPress = opts.inDialog
    ? FOR_GOOD.test(norm(name))
    : AT_ONCE.test(norm(name)) && !/(…|\.\.\.)$/.test(name.trim());

  if (lastPress) {
    return 'this removes something for good, so the user presses it. It is open for them';
  }

  const picker = opts.choice === undefined ? opts.pickedFor : name;

  if (picker && DELETES_LATER.test(norm(picker))) {
    return 'this decides when archived threads are deleted for good, so the user picks it. It is on screen for them';
  }

  if (
    LETS_RUN.test(norm(name)) ||
    /\bfull access\b/.test(norm(opts.choice ?? name)) ||
    GRANTS.some(g => g.turns === opts.turns && g.name.test(norm(name)))
  ) {
    return 'only the user can allow this. It is on screen for them';
  }

  return null;
}

/** A field whose contents voice neither reads out nor types: the user fills it in. */
export function isSecretField(type: string, name: string): boolean {
  return (
    type === 'password' ||
    /\b(api key|secret|token|password|passphrase|private key)\b/.test(
      norm(name),
    )
  );
}

export interface RiskyPress {
  word: string;
  key: string;
  inDialog: boolean;
  turn: number;
  confirmed: boolean;
}

/**
 * How long a question stays open, so an old one can't be answered by accident. Every pause starts another turn ("um …
 * yes … do it"), so a slow answer counts too while the question is fresh.
 */
const ANSWER_WITHIN_TURNS = 2;
const ANSWER_WITHIN_MS = 20_000;

/**
 * Lets a risky press through only when it was asked about in an earlier spoken turn and the user has spoken since, so
 * the model can't answer for them. The dialog such a press opens belongs to the same yes.
 */
export function createConfirmGate(
  now: () => number = Date.now,
): (press: RiskyPress) => boolean {
  let asked: {key: string; turn: number; at: number} | null = null;
  let granted: {word: string; turn: number} | null = null;

  const open = (press: RiskyPress) =>
    asked?.key === press.key &&
    (press.turn - asked.turn <= ANSWER_WITHIN_TURNS ||
      now() - asked.at <= ANSWER_WITHIN_MS);

  return press => {
    if (
      press.inDialog &&
      granted?.turn === press.turn &&
      granted.word === press.word
    ) {
      granted = null;

      return true;
    }

    if (press.confirmed && asked && open(press) && press.turn > asked.turn) {
      asked = null;
      granted = {word: press.word, turn: press.turn};

      return true;
    }

    if (!open(press)) {
      asked = {key: press.key, turn: press.turn, at: now()};
    }

    return false;
  };
}
