import type {PlainThreadPreview} from '@n8n-werk/protocol/host-api/link-preview';

import {parsePlainThreadRecord} from '../todos/adapters';
import {type LinkPreviewResolver, outcome} from './resolvers';

const PLAIN_NOT_FOUND = /thread not found|could not find|does not exist/i;

export function mapPlainThread(
  raw: unknown,
  target: {key: string; url: string},
): PlainThreadPreview | undefined {
  const rec = parsePlainThreadRecord(raw);
  if (!rec) return undefined;
  const plain = rec.sourceMeta?.plain;

  return {
    source: 'plain',
    kind: 'thread',
    key: rec.key ?? target.key,
    title: rec.title,
    url: rec.url ?? target.url,
    ...(rec.remoteStatus
      ? {status: {name: rec.remoteStatus.label, type: rec.remoteStatus.type}}
      : {}),
    ...(plain?.customerName ? {customer: plain.customerName} : {}),
    ...(plain?.companyName ? {company: plain.companyName} : {}),
    ...(rec.priority ? {priority: rec.priority} : {}),
    updatedAt: rec.updatedAt,
  };
}

export const plainResolver: LinkPreviewResolver = {
  server: 'plain',
  async fetch(mcp, target, signal) {
    if (!mcp) return {state: 'unsupported'};
    const tools = mcp.server('plain')?.tools ?? [];
    const names = new Set(tools.map(t => t.name));
    const tool =
      ['get_thread', 'getThread', 'thread'].find(c => names.has(c)) ??
      'get_thread';

    const res = await mcp.callToolRaw(
      'plain',
      tool,
      {threadId: target.key, id: target.key},
      signal,
    );

    return outcome(res, {
      map: raw => mapPlainThread(raw, target),
      notFound: PLAIN_NOT_FOUND,
      noTitle: 'Could not read Plain thread details.',
    });
  },
};
