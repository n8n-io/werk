import type {CoreEvent} from '@n8n-werk/protocol';

/**
 * Returns the user-authored prompt text of a thread's currently running turn, or null if no user
 * turn is in flight (e.g. finished, or started by an app intent / external trigger).
 */
export function runningTurnPrompt(events: readonly CoreEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.type === 'turn.finished') return null;

    if (event.type === 'turn.started') {
      return event.intent || event.external ? null : event.text;
    }
  }

  return null;
}
