import {createConfirmGate} from './screen-rules';
import type {VoiceToolResult} from './voice-types';

/** How a risky request came in: which spoken turn, and whether the model says the user agreed. */
export interface VoiceAsk {
  turn: number;
  confirmed: boolean;
}

/** Null when `what` may happen now, otherwise the answer that has the user asked first. */
export type VoiceConsent = (
  what: string,
  ask: VoiceAsk,
) => VoiceToolResult | null;

export const needsYes = (what: string): VoiceToolResult => ({
  ok: false,
  summary: `"${what}" needs a yes`,
  detail:
    'Nothing risky has happened yet. Ask the user to confirm in a few words and stop. After they say yes, call this again with confirmed: true.',
  data: {needsConfirmation: true},
});

/** One question at a time for everything voice does without the screen, answered only by the user speaking again. */
export function createConsent(): VoiceConsent {
  const allowed = createConfirmGate();

  return (what, {turn, confirmed}) =>
    allowed({word: what, key: what, inDialog: false, turn, confirmed})
      ? null
      : needsYes(what);
}
