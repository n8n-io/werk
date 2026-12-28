import {AsyncLocalStorage} from 'node:async_hooks';

/**
 * Lets a model's transport say when a call sits in a queue on this computer, which isn't the provider's silence and
 * doesn't count as it.
 */
export const modelWait = new AsyncLocalStorage<{
  queued(): void;
  started(): void;
}>();
