import type {MessageIntent} from '@n8n-werk/protocol';
import type {TelemetryEventMap} from '@n8n-werk/telemetry';

import type {ThreadMeta} from '../stores/workspace/types';
import type {
  MessageDelivery,
  MessageInputMethod,
  MessageSource,
  MessageThreadType,
} from './message-queue';

export function resolveThreadType(
  meta: ThreadMeta | undefined,
  isBot: boolean,
): MessageThreadType {
  if (meta?.reviewOf) return 'review';
  if (isBot) return 'bot';
  if (meta?.board) return 'board';

  return 'standard';
}

export function resolveMessageSource(opts: {
  intent?: MessageIntent;
  external?: unknown;
  explicit?: MessageSource;
}): MessageSource {
  if (opts.explicit) return opts.explicit;
  if (opts.external) return 'mod';

  switch (opts.intent?.kind) {
    case 'routine':
      return 'schedule';
    case 'trigger':
      return 'trigger';
    case 'bot':
    case 'bot-reply':
    case 'task':
      return 'bot';
    case 'goal':
    case 'thread':
    case 'task-reply':
      return 'agent';
    case 'board':
      return 'board';
    case 'commit':
    case 'resolve':
    case 'resume':
    case undefined:
      return 'user';
  }
}

export function resolveInputMethod(opts: {
  source: MessageSource;
  typed?: boolean;
  edited?: boolean;
  delivery?: MessageDelivery;
}): MessageInputMethod {
  if (opts.source === 'cli') return 'cli';
  if (opts.source !== 'user') return 'automated';
  if (opts.typed || opts.edited || opts.delivery === 'btw')
    return 'composer_typed';

  return 'ui_action';
}

export function buildMessageSentEvent(opts: {
  meta: ThreadMeta | undefined;
  isBot: boolean;
  delivery: MessageDelivery;
  intent?: MessageIntent;
  external?: unknown;
  typed?: boolean;
  edited?: boolean;
  explicitSource?: MessageSource;
  isNewThread: boolean;
  hasAttachments: boolean;
}): TelemetryEventMap['message_sent'] {
  const source = resolveMessageSource({
    intent: opts.intent,
    external: opts.external,
    explicit: opts.explicitSource,
  });

  return {
    source,
    delivery: opts.delivery,
    input_method: resolveInputMethod({
      source,
      typed: opts.typed,
      edited: opts.edited,
      delivery: opts.delivery,
    }),
    thread_type: resolveThreadType(opts.meta, opts.isBot),
    intent_kind: opts.intent?.kind ?? 'none',
    is_new_thread: opts.isNewThread,
    has_attachments: opts.hasAttachments,
  };
}
