import type {LinearIssuePreview} from '@n8n-werk/protocol/host-api/link-preview';
import type {WorkflowStatusType} from '@n8n-werk/protocol/host-api/workflow-status';

import {asRecord, asString} from '../mcp-results';
import {type LinkPreviewResolver, outcome} from './resolvers';

/** Just what the card shows, so a long description doesn't come over the wire. */
const LINEAR_FIELDS = [
  'id',
  'title',
  'url',
  'status',
  'statusType',
  'priority',
  'assignee',
  'team',
  'updatedAt',
];

/** What Linear's `get_issue` says for an issue that doesn't exist or the user can't see. */
const LINEAR_NOT_FOUND = /Could not find referenced Issue/i;

const LINEAR_STATUS_TYPES: Record<string, WorkflowStatusType> = {
  triage: 'backlog',
  backlog: 'backlog',
  unstarted: 'unstarted',
  started: 'started',
  completed: 'completed',
  canceled: 'canceled',
};

/** The name of a field that's a plain string, or an object with a name (older servers nest them). */
const named = (v: unknown): string | undefined =>
  asString(v) ?? asString(asRecord(v)?.name);

/** A Linear issue as `get_issue` returns it, in the card's shape; undefined when it has no title. */
export function mapLinearIssue(
  raw: unknown,
  target: {key: string; url: string},
): LinearIssuePreview | undefined {
  const outer = asRecord(raw);
  const r = asRecord(outer?.issue) ?? outer;
  const title = asString(r?.title);
  if (!r || !title) return undefined;

  const state = asRecord(r.state) ?? asRecord(r.status);
  const statusName = named(r.status) ?? named(r.state);
  const statusType =
    LINEAR_STATUS_TYPES[
      (asString(r.statusType) ?? asString(state?.type) ?? '').toLowerCase()
    ];

  const priority = asRecord(r.priority);
  const updatedAt = Date.parse(asString(r.updatedAt) ?? '');

  return {
    kind: 'issue',
    source: 'linear',
    key: asString(r.identifier) ?? target.key,
    title,
    url: asString(r.url) ?? target.url,
    ...(statusName
      ? {status: {name: statusName, ...(statusType ? {type: statusType} : {})}}
      : {}),
    ...(named(r.assignee) ? {assignee: named(r.assignee)} : {}),
    // "No priority" (0) says nothing on a card.
    ...(priority && priority.value !== 0 && asString(priority.name)
      ? {priority: asString(priority.name)}
      : {}),
    ...(named(r.team) ? {team: named(r.team)} : {}),
    ...(Number.isFinite(updatedAt) ? {updatedAt} : {}),
  };
}

export const linearResolver: LinkPreviewResolver = {
  server: 'linear',
  async fetch(mcp, target, signal) {
    // Only read through the server; the service doesn't ask without it.
    if (!mcp) return {state: 'unsupported'};

    const call = (args: Record<string, unknown>) =>
      mcp.callToolRaw('linear', 'get_issue', {id: target.key, ...args}, signal);

    let res = await call({fields: LINEAR_FIELDS});

    // Older servers take no field selection and reject arguments they don't know.
    if (
      !res.ok &&
      !res.needsAuth &&
      !signal.aborted &&
      /fields|argument|unrecognized|additional/i.test(res.error ?? '')
    )
      res = await call({});

    return outcome(res, {
      map: raw => mapLinearIssue(raw, target),
      notFound: LINEAR_NOT_FOUND,
      noTitle: 'Linear sent an issue with no title.',
    });
  },
};
