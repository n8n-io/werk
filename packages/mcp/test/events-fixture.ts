import {randomUUID} from 'node:crypto';
import {createServer, type ServerResponse} from 'node:http';
import type {AddressInfo} from 'node:net';
import {json} from 'node:stream/consumers';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';

import {createMcpHandler, McpServer} from '@modelcontextprotocol/server';
import {
  type EventResult,
  EventsError,
  EventsExtension,
} from '@modelcontextprotocol/server/ext/events';
import {z} from 'zod';

interface EventsFixture {
  url: string;
  close(): Promise<void>;
  disconnect(): void;
  emit(data: Record<string, unknown>, eventId: string): void;
  questions: {
    runId: number;
    askId: number | string;
    question: string;
    jobId: number;
  }[];
  history: {runId: number; status: string; outcome: string}[];
  inbox: {runId: number; kind: string; since: string; reason?: string}[];
  calls: {name: string; args: Record<string, unknown>}[];
  cursors: (string | null)[];
  gap(): void;
  forbidden: boolean;
}

const standalone = process.argv[1] === fileURLToPath(import.meta.url);

function result(structuredContent: Record<string, unknown>) {
  return {
    structuredContent,
    content: [{type: 'text' as const, text: JSON.stringify(structuredContent)}],
  };
}

function registerTools(server: McpServer, fixture: EventsFixture) {
  const annotations = {readOnlyHint: true};
  const itemId = z.union([z.number().int(), z.string()]);

  server.registerTool(
    'list_conveyor_questions',
    {
      annotations,
      inputSchema: z.object({
        askId: itemId.optional(),
        before: z.number().optional(),
      }),
    },
    ({askId}) =>
      result({
        items: fixture.questions.filter(
          q => askId === undefined || q.askId === askId,
        ),
      }),
  );

  server.registerTool(
    'get_conveyor_run_history',
    {annotations, inputSchema: z.object({runId: z.number().int()})},
    ({runId}) =>
      result({items: fixture.history.filter(h => h.runId === runId)}),
  );

  server.registerTool(
    'list_conveyor_inbox',
    {
      annotations,
      inputSchema: z.object({
        scope: z.literal('mine'),
        before: z.string().optional(),
      }),
    },
    ({before}) => {
      const offset = Number(before ?? 0);

      return result({
        items: fixture.inbox.slice(offset, offset + 1),
        nextBefore:
          offset + 1 < fixture.inbox.length ? String(offset + 1) : null,
      });
    },
  );

  server.registerTool(
    'answer_conveyor_question',
    {inputSchema: z.object({askId: itemId, reply: z.string()})},
    ({askId}) => {
      const index = fixture.questions.findIndex(q => q.askId === askId);
      if (index === -1) return result({recorded: false});
      const [question] = fixture.questions.splice(index, 1);

      if (standalone && question) {
        const run = {
          runId: question.runId,
          status: 'done',
          outcome: 'success',
        };

        fixture.history.push(run);
        fixture.emit(
          {...run, type: 'completed', kind: 'completed'},
          `completed-${run.runId}`,
        );
      }

      return result({recorded: true});
    },
  );
}

/** A loopback Streamable HTTP endpoint with one shared, replayable push feed. */
export async function eventsFixture(): Promise<EventsFixture> {
  const streams = new Set<ServerResponse>();
  const log: EventResult['events'] = [];
  // Position i is the cursor immediately before log[i], including the tail.
  const positions: string[] = [randomUUID()];
  const fixture: EventsFixture = {
    url: '',
    questions: [],
    history: [],
    inbox: [],
    calls: [],
    cursors: [],
    forbidden: false,
    emit(data, eventId) {
      log.push({
        data,
        eventId,
        timestamp:
          typeof data.since === 'string'
            ? data.since
            : new Date().toISOString(),
      });

      positions.push(randomUUID());
    },
    gap() {
      log.length = 0;
      positions.length = 0;
      positions.push(randomUUID());
    },
    disconnect() {
      for (const stream of streams) stream.destroy();
    },
    async close() {
      await new Promise<void>(resolve => {
        http.close(() => resolve());
        http.closeAllConnections();
      });

      await handler.close();
    },
  };

  const events = new EventsExtension({checkIntervalMs: 20});

  const payload = z.looseObject({
    runId: z.number().int(),
    kind: z.enum([
      'question',
      'approval',
      'blocked',
      'failed',
      'completed',
      'progress',
      'review_ready',
    ]),
  });

  const book = z.object({
    branch: z.string(),
    title: z.string(),
    shelf: z.string(),
  });

  events.registerEvent('library.returns', {
    inputSchema: z.object({branch: z.string()}),
    payloadSchema: book,
    delivery: {poll: false, webhook: false},
    check(_ctx, {branch}, cursor) {
      const start = cursor === null ? log.length : positions.indexOf(cursor);

      return {
        events: log
          .slice(Math.max(0, start))
          .filter(e => e.data.branch === branch)
          .map(e => ({...e, data: book.parse(e.data)})),
        cursor: positions.at(-1) ?? null,
        truncated: start < 0,
        hasMore: false,
      };
    },
  });

  events.registerEvent('conveyor.run', {
    inputSchema: z.object({runId: z.number().int()}),
    payloadSchema: payload,
    delivery: {poll: false, webhook: false},
    check({maxEvents}, {runId}, cursor) {
      if (fixture.forbidden)
        throw new EventsError('forbidden', 'Access denied');
      const offset = cursor === null ? log.length : positions.indexOf(cursor);
      const start = Math.max(0, offset);
      const end = Math.min(log.length, start + (maxEvents ?? 100));

      return {
        events: log
          .slice(start, end)
          .filter(e => e.data.runId === runId)
          .map(e => ({...e, data: payload.parse(e.data)})),
        cursor: positions[end] ?? null,
        truncated: offset < 0,
        hasMore: end < log.length,
      };
    },
  });

  const handler = createMcpHandler(() => {
    const server = new McpServer(
      {name: 'events-fixture', version: '1.0.0'},
      {extensions: [events]},
    );

    registerTools(server, fixture);

    return server;
  });

  const http = createServer(async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(405).end();
    const controller = new AbortController();

    res.on('close', () => {
      streams.delete(res);
      controller.abort();
    });

    try {
      const message = (await json(req)) as {
        method: string;
        params: {
          name: string;
          arguments?: Record<string, unknown>;
          cursor?: string;
        };
      };

      if (message.method === 'events/stream') {
        streams.add(res);
        fixture.cursors.push(message.params.cursor ?? null);
      }

      if (message.method === 'tools/call') {
        fixture.calls.push({
          name: message.params.name,
          args: message.params.arguments ?? {},
        });
      }

      const request = new Request(fixture.url, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        signal: controller.signal,
      });

      const response = await handler.fetch(request, {parsedBody: message});
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await pipeline(response.body, res);
      else res.end();
    } catch (error) {
      if (!controller.signal.aborted) res.destroy(error as Error);
    }
  });

  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  fixture.url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;

  return fixture;
}

if (standalone) {
  const fixture = await eventsFixture();

  fixture.questions.push({
    runId: 123,
    askId: 42,
    jobId: 7,
    question: 'Which branch should I use for this change?',
  });

  console.log(fixture.url);
}
