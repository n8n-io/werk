import {
  SUBSCRIPTION_ID_META_KEY,
  type StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import {
  EVENTS_ACTIVE_NOTIFICATION,
  EVENTS_STREAM_METHOD,
  EventsClientExtension,
} from '@modelcontextprotocol/client/ext/events';

/** SDK 2.6 resumes push streams internally, without an onResume callback. Observe only
 * the active edge on the existing transport. Payloads, cursors, gaps, authentication
 * and retries all go through the extension, never a second stream or a poll. */
export function eventExtension(
  transport: StreamableHTTPClientTransport,
  listeners: Set<(name: string, args: unknown) => void>,
): EventsClientExtension {
  const streams = new Map<unknown, {name: string; args: unknown}>();
  const send = transport.send.bind(transport);

  transport.send = (message, options) => {
    if (
      !Array.isArray(message) &&
      'method' in message &&
      message.method === EVENTS_STREAM_METHOD &&
      'id' in message
    ) {
      const {id, params} = message;

      if (typeof params?.name === 'string') {
        streams.set(id, {name: params.name, args: params.arguments});
        options?.requestSignal?.addEventListener(
          'abort',
          () => streams.delete(id),
          {once: true},
        );
      }
    }

    return send(message, options);
  };

  const prevOnMessage = transport.onmessage;

  transport.onmessage = message => {
    if ('method' in message && message.method === EVENTS_ACTIVE_NOTIFICATION) {
      const stream = streams.get(
        message.params?._meta?.[SUBSCRIPTION_ID_META_KEY],
      );

      if (stream && !message.params?.truncated) {
        for (const listener of listeners) {
          try {
            listener(stream.name, stream.args);
          } catch {
            // Never let a follow listener abort SDK message handling.
          }
        }
      }
    }

    prevOnMessage?.(message);
  };

  return new EventsClientExtension();
}
