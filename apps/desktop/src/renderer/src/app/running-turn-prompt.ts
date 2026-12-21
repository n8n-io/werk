import type {CoreEvent} from '@n8n-werk/protocol';

/**
 * Returns the user-authored prompt text of a thread's currently running turn, or null if no user
 * turn is in flight (e.g. finished, or started by an app intent / external trigger).
 */
export function runningTurnPrompt(events: readonly CoreEvent[]): string | null {
  let prompt: string | null = null;

  for (const event of events) {
    if (event.type === 'turn.started') {
      prompt = event.intent || event.external ? null : event.text;
    } else if (event.type === 'turn.finished') {
      prompt = null;
    }
  }

  return prompt;
}
