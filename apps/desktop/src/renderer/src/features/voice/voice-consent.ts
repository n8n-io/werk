import {createConfirmGate} from './screen-rules';
import type {VoiceToolResult} from './voice-types';

/** How a risky request came in: which spoken turn, and whether the model says the user agreed. */
export interface VoiceAsk {
  turn: number;
  confirmed: boolean;
}

/**
 * Null when `what` may happen now, otherwise the answer that has the user asked first. `exactly` is what would be
 * changed and how, such as its id: two things can go by the same name, and a yes is only for the one asked about.
 */
export type VoiceConsent = (
  what: string,
  ask: VoiceAsk,
  exactly: unknown,
) => VoiceToolResult | null;

/** The same text for the same content, whatever order its fields are in. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown) =>
    part && typeof part === 'object' && !Array.isArray(part)
      ? Object.fromEntries(
          Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : part,
  );
}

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

  return (what, {turn, confirmed}, exactly) =>
    allowed({
      word: what,
      key: stable([what, exactly]),
      inDialog: false,
      turn,
      confirmed,
    })
      ? null
      : needsYes(what);
}
