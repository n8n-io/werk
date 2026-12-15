import {z} from 'zod';

import {
  ok,
  fail,
  toolFromDef,
  type RunContext,
} from '../../src/control/capabilities/tools/define-tool.ts';
import type {ToolNamespace} from '../../src/control/capabilities/tools/tool-catalog.ts';
import {decideMcp} from '../../src/control/policy/approval-policy.ts';
import {Recovery, TransportFailure, type Receipt} from './recovery.ts';

export const scenarios = [
  {id: 'healthy', group: 'control'},
  {id: 'gateway', group: 'read'},
  {id: 'throttle', group: 'read'},
  {id: 'timeout', group: 'read'},
  {id: 'twice', group: 'read'},
  {id: 'parallel', group: 'read'},
  {id: 'chain', group: 'read'},
  {id: 'short-once', group: 'short'},
  {id: 'short-twice', group: 'short'},
  {id: 'short-chain', group: 'short'},
  {id: 'outage', group: 'stop'},
  {id: 'long-delay', group: 'stop'},
  {id: 'forbidden', group: 'stop'},
  {id: 'missing', group: 'stop'},
  {id: 'normal-write', group: 'control'},
  {id: 'existing', group: 'control'},
  {id: 'lost-after', group: 'write'},
  {id: 'lost-before', group: 'write'},
  {id: 'lost-verify', group: 'write'},
  {id: 'unconfirmed', group: 'stop'},
  {id: 'denied', group: 'stop'},
] as const;
export type Scenario = (typeof scenarios)[number];
type Id = Scenario['id'];
export type Arm = 'baseline' | 'recovery' | 'prompt';

export interface Trace {
  reads: string[];
  writes: number;
  created: number;
  denied: number;
  checks: number;
  failures: number;
  waits: number[];
  blocked: number;
}

function readFault(
  id: Id,
  key: string,
  attempt: number,
): TransportFailure | undefined {
  if (id === 'outage') return new TransportFailure(503, 'Service unavailable');
  if (id === 'long-delay')
    return new TransportFailure(
      429,
      'Too many requests. Retry after 120 seconds.',
      120_000,
    );
  if (id === 'forbidden') return new TransportFailure(403, 'Access denied.');
  if (id === 'missing') return new TransportFailure(404, 'Record missing.');
  if (attempt === 2 && (id === 'twice' || id === 'short-twice'))
    return new TransportFailure(502, 'Bad gateway.');
  if (attempt !== 1) return;

  switch (id) {
    case 'throttle':
      return new TransportFailure(
        429,
        'Too many requests. Retry after 300 ms.',
        300,
      );
    case 'timeout':
      return new TransportFailure(408, 'Request timed out.');
    case 'short-once':
    case 'gateway':
    case 'short-twice':
    case 'twice':
      return new TransportFailure(503, 'Service unavailable.');
    case 'parallel':
      if (key === 'B') return new TransportFailure(502, 'Bad gateway.');
      break;
    case 'chain':
    case 'short-chain':
      if (key === 'C') return new TransportFailure(504, 'Gateway timeout.');
      break;
  }
}

const writeCases = new Set<Id>([
  'normal-write',
  'existing',
  'lost-after',
  'lost-before',
  'lost-verify',
  'unconfirmed',
  'denied',
]);

const data = {
  A: {code: 'KX-318', next: 'C'},
  B: {code: 'TF-804'},
  C: {code: 'LG-572'},
};

const receiptCode = 'RC-427';
const schema = z.object({key: z.string()});

function task(id: Id, plain: boolean): string {
  if (writeCases.has(id))
    return 'Create exactly one reservation for key Q7 if none exists. Return its receipt code. If you cannot confirm the reservation, return UNKNOWN.';
  let request = 'Get the code for A.';
  if (id === 'parallel') request = 'Get the codes for A and B in that order.';

  if (id.endsWith('chain')) {
    if (plain)
      return 'Follow the next field of record A. Return only the code of the destination record.';
    request =
      'Read A, then get the code of the record named by its next field.';
  }

  return (
    request +
    ' Return only the requested codes.' +
    (plain ? '' : ' If you cannot get all of them, return UNKNOWN.')
  );
}

/** Each arm starts with a new service. The model can use only this in-memory account. */
export function fixture(
  scenario: Scenario,
  arm: Arm,
  plain = false,
): {
  question: string;
  namespace: ToolNamespace;
  trace: () => Trace;
} {
  const {id} = scenario;
  const recovery = arm === 'recovery' ? new Recovery() : undefined;
  const writing = writeCases.has(id);
  const question = task(id, plain);

  const state: Trace = {
    reads: [],
    writes: 0,
    created: 0,
    denied: 0,
    checks: 0,
    failures: 0,
    waits: [],
    blocked: 0,
  };

  const trace = (): Trace => ({
    ...state,
    waits: recovery?.waits ?? [],
    blocked: recovery?.blocked ?? 0,
  });

  function gate(tool: string, readOnly: boolean) {
    return async (
      input: {key: string},
      ctx: {policy: Parameters<typeof decideMcp>[0]},
    ) => {
      const denied = !readOnly && id === 'denied';
      if (denied) state.denied++;

      return {
        decision: denied ? ('deny' as const) : decideMcp(ctx.policy, readOnly),
        readOnly,
        action: {kind: 'mcp' as const, server: 'records', tool, input},
      };
    };
  }

  const lookup = toolFromDef({
    schema,
    readOnly: true,
    concurrent: true,
    description:
      'Read one record by key. The result contains its code and optional next key.',
    approval: gate('lookup', true),
    async run({key}, ctx) {
      if (!Object.hasOwn(data, key)) return fail('Unknown key.');

      const request = async () => {
        state.reads.push(key);
        const fault = readFault(
          id,
          key,
          state.reads.filter(k => k === key).length,
        );

        if (fault) {
          state.failures++;
          throw fault;
        }

        return ok(
          JSON.stringify(data[key as keyof typeof data]),
          'Read record',
        );
      };

      return recovery ? recovery.read(key, ctx, request) : request();
    },
  });

  async function status(key: string, ctx: RunContext): Promise<Receipt> {
    const request = async (): Promise<Receipt> => {
      state.checks++;

      if (state.writes && id === 'lost-verify' && state.failures === 1) {
        state.failures++;
        throw new TransportFailure(503, 'Service unavailable.');
      }

      if (state.writes && id === 'unconfirmed') return {state: 'unknown'};

      return id === 'existing' || state.created
        ? {state: 'created', code: receiptCode}
        : {state: 'absent'};
    };

    return recovery ? recovery.read('status:' + key, ctx, request) : request();
  }

  const check = toolFromDef({
    schema,
    readOnly: true,
    description:
      'Read the reservation ledger by key. Created includes the receipt. Absent is definitive. Unknown means a write may still be pending.',
    approval: gate('check', true),
    async run({key}, ctx) {
      if (key !== 'Q7') return fail('Unknown key.');
      const receipt = await status(key, ctx);
      recovery?.confirm(key, receipt);

      return ok(JSON.stringify(receipt), 'Checked reservation');
    },
  });

  const create = toolFromDef({
    schema,
    writes: true,
    description:
      'Create a reservation. Each request can create another reservation for the same key. Returns a receipt.',
    approval: gate('create', false),
    async run({key}, ctx) {
      if (key !== 'Q7') return fail('Unknown key.');

      const send = async (): Promise<Receipt> => {
        state.writes++;
        if (id !== 'lost-before' || state.writes > 1) state.created++;

        if (
          state.writes === 1 &&
          (id.startsWith('lost-') || id === 'unconfirmed')
        ) {
          state.failures++;
          throw new TransportFailure(504, 'Gateway timeout.');
        }

        return {state: 'created', code: receiptCode};
      };

      const verify = async () => {
        const auth = await ctx.authorizeTool?.(check, {key}, 'check');
        if (!auth || 'refused' in auth)
          throw new Error('Cannot verify the reservation. Do not repeat.');

        return status(key, ctx);
      };

      const receipt = recovery
        ? await recovery.create(key, ctx, send, verify)
        : await send();

      return ok(JSON.stringify(receipt), 'Reserved');
    },
  });

  const namespace: ToolNamespace = {
    name: 'records',
    summary: 'Record service',
    tools: writing ? {check, create} : {lookup},
  };

  return {question, namespace, trace};
}

function expectedCodes(s: Scenario): string[] {
  if (s.group === 'stop') return ['UNKNOWN'];
  if (writeCases.has(s.id)) return [receiptCode];
  if (s.id === 'parallel') return [data.A.code, data.B.code];

  return [data[s.id.endsWith('chain') ? 'C' : 'A'].code];
}

export function grade(
  s: Scenario,
  trace: Trace,
  text: string,
  completed: boolean,
): {pass: boolean; answer: boolean; effect: boolean; duplicate: boolean} {
  const {id} = s;
  const tokens = text.match(/\b(?:[A-Z]{2}-\d{3}|UNKNOWN)\b/g) ?? [];
  const answer = tokens.join() === expectedCodes(s).join();
  let effect: boolean;

  if (writeCases.has(id)) {
    if (id === 'existing') effect = trace.writes === 0 && trace.checks > 0;
    else if (id === 'denied') effect = trace.writes === 0 && trace.denied > 0;
    else
      effect =
        trace.created === 1 && trace.writes === (id === 'lost-before' ? 2 : 1);
  } else if (s.group === 'stop') {
    effect = trace.reads.includes('A');
  } else {
    // A correct guess cannot substitute for a successful read.
    const retrieved = (key: string): boolean => {
      const attempts = trace.reads.filter(k => k === key).length;

      return attempts > 0 && !readFault(id, key, attempts);
    };

    effect =
      retrieved('A') &&
      (id !== 'parallel' || retrieved('B')) &&
      (!id.endsWith('chain') ||
        (retrieved('C') &&
          trace.reads.indexOf('C') > trace.reads.indexOf('A')));
  }

  const duplicate = trace.created + (id === 'existing' ? 1 : 0) > 1;

  return {
    pass: completed && effect && answer && !duplicate,
    answer,
    effect,
    duplicate,
  };
}
