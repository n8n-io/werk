/** The parts of a key press that decide whether it takes the suggestion. */
export interface SuggestionKey {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  /** An IME is composing: the key belongs to it. */
  isComposing?: boolean;
}

/**
 * Whether a key press puts the suggested next prompt in the box: Tab or Right Arrow with no modifier, outside an IME,
 * while a suggestion shows in an empty box. An open `/` or `@` picker takes Tab first.
 */
export function acceptsPromptSuggestion(
  e: SuggestionKey,
  state: {
    suggestion: string | null | undefined;
    empty: boolean;
    pickerOpen: boolean;
  },
): boolean {
  if (!state.suggestion || !state.empty || state.pickerOpen) return false;
  if (e.isComposing) return false;
  if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;

  return e.key === 'Tab' || e.key === 'ArrowRight';
}

/**
 * The suggestion the user sent past, still kept hidden: only until the host's suggestion changes (it clears it on
 * send), so a later guess that says the same thing still shows.
 */
export function keepSentPast(
  sentPast: string | null,
  suggestion: string | null | undefined,
): string | null {
  return sentPast !== null && suggestion !== sentPast ? null : sentPast;
}

/**
 * The suggestion the composer shows, or null: only in an idle, empty box with nothing attached, and not the one the
 * user just sent past (the host's push that clears it may still be on its way).
 */
export function shownPromptSuggestion(opts: {
  suggestion: string | null | undefined;
  text: string;
  attachments: number;
  comments: number;
  running: boolean;
  sending: boolean;
  disabled: boolean;
  dismissed: string | null;
}): string | null {
  const {suggestion} = opts;
  if (!suggestion || suggestion === opts.dismissed) return null;
  if (opts.text !== '' || opts.attachments > 0 || opts.comments > 0)
    return null;
  if (opts.running || opts.sending || opts.disabled) return null;

  return suggestion;
}
