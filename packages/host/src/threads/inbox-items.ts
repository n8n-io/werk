import type {ClientMsg} from '@n8n-werk/protocol';

import type {InboxItem} from '../data/runs/thread-runs';
import type {OutgoingMessage} from './message-queue';

/** What a client asks of a turn besides sending it a message. */
export type ControlMessage = Exclude<ClientMsg, {type: 'session.message'}>;

/** A question nobody answered in time. */
export interface ExpiredQuestion {
  requestId: string;
  afterMs: number;
}

const body = (item: InboxItem) =>
  item.body as {
    message?: OutgoingMessage;
    control?: ControlMessage;
    expired?: ExpiredQuestion;
  } | null;

export const messageOf = (item: InboxItem): OutgoingMessage | undefined =>
  body(item)?.message;

export const controlOf = (item: InboxItem): ControlMessage | undefined =>
  body(item)?.control;

export const expiredOf = (item: InboxItem): ExpiredQuestion | undefined =>
  body(item)?.expired;

export const messageItem = ({
  id: messageId,
  ...message
}: OutgoingMessage & {id: string}): InboxItem => ({
  messageId,
  body: {message},
});
