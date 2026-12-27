import type {
  ModTriggerEvent,
  TriggerEvent,
} from '@n8n-werk/protocol/host-api/triggers';

import type {TriggerSource} from './trigger-hub';

/**
 * Trigger source for events emitted by active host mods via `ctx.triggers.emit(...)`.
 * Mods push sanitized `ModTriggerEvent`s here; the hub routes them to listening bots.
 */
export class ModTriggerSource implements TriggerSource {
  readonly id = 'mod' as const;
  private sink: ((event: TriggerEvent) => void) | undefined;

  start(emit: (event: TriggerEvent) => void): void {
    this.sink = emit;
  }

  stop(): void {
    this.sink = undefined;
  }

  emit(event: ModTriggerEvent): void {
    this.sink?.(event);
  }
}
