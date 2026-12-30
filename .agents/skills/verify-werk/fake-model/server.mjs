// A fake OpenAI-compatible model server: just enough of Chat Completions for @ai-sdk/openai-compatible.
// `fake-small` answers background calls (titles, summaries, memory) with fixed text or schema-shaped JSON;
// every other model id plays the loaded script, one turn per request. Control endpoints live under /__fake/.
//
//   node server.mjs --port 9400 [--log <requests.jsonl>] [--script <script.json>]
import {appendFileSync, readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';

import {
  chunks,
  contentText,
  imageShape,
  lastInput,
  matchesExpect,
  validateScript,
  valueFor,
} from './script.mjs';

export const SMALL_MODEL = 'fake-small';
export const MAIN_MODEL = 'fake-main';
const OUT_OF_TURNS = '(fake model: no scripted turn left)';

/**
 * One object that satisfies every structured background call the app makes (zod drops the keys a call doesn't
 * want): thread titles (`thread-title.ts`), memory review and labels (`memory/review.ts`, `memory/classify.ts`) and
 * review guides (`review-guide.ts`). Add a key here when a new background schema appears.
 */
export const BACKGROUND_JSON = {
  title: 'Fake title',
  facts: [],
  labels: [],
  steps: [],
  // A bot drafted from a description of its job.
  name: 'Ledger',
  job: 'You keep my receipts in Drive. Ask me before deleting anything.',
  apps: [],
  routines: [
    {
      prompt: 'Tell me what I spent this month',
      schedule: {kind: 'weekly', day: 1, time: '09:00'},
    },
  ],
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

export function createFakeModel({log, models = [], script} = {}) {
  const listedModels = [...new Set([MAIN_MODEL, SMALL_MODEL, ...models])];
  let turns = script ? [...script.turns] : [];
  let cursor = 0;
  let seq = 0;
  const requests = [];

  const record = entry => {
    requests.push(entry);
    if (requests.length > 500) requests.shift();
  };

  const persist = entry => {
    if (log) appendFileSync(log, JSON.stringify(entry) + '\n');
  };

  const json = (res, status, body) => {
    res.writeHead(status, {'content-type': 'application/json'});
    res.end(JSON.stringify(body));
  };

  async function readBody(req) {
    let raw = '';

    for await (const c of req) raw += c;

    return raw ? JSON.parse(raw) : {};
  }

  async function control(req, res, path) {
    if (path === '/__fake/health')
      return json(res, 200, {ok: true, remaining: turns.length - cursor});

    if (path === '/__fake/state')
      return json(res, 200, {
        ok: true,
        cursor,
        total: turns.length,
        remaining: turns.length - cursor,
        inFlight: requests.filter(r => r.status === 'streaming').length,
        flagged: requests.filter(r => r.flags.length).length,
      });

    if (path === '/__fake/script' && req.method === 'POST') {
      const body = await readBody(req);
      const problems = validateScript(body.script);

      if (problems.length) return json(res, 400, {ok: false, problems});

      if (body.append) turns.push(...body.script.turns);
      else {
        turns = [...body.script.turns];
        cursor = 0;
      }

      return json(res, 200, {
        ok: true,
        total: turns.length,
        remaining: turns.length - cursor,
      });
    }

    if (path === '/__fake/requests') {
      const last = Number(
        new URL(req.url, 'http://x').searchParams.get('last'),
      );

      return json(res, 200, {
        ok: true,
        requests: last > 0 ? requests.slice(-last) : requests,
      });
    }

    if (path === '/__fake/reset' && req.method === 'POST') {
      turns = [];
      cursor = 0;
      requests.length = 0;

      return json(res, 200, {ok: true});
    }

    return json(res, 404, {ok: false, error: `no control endpoint ${path}`});
  }

  /** What `fake-small` says: JSON shaped by the requested schema, or fixed short text. */
  function smallAnswer(body) {
    const format = body.response_format;

    // A goal's check (`goal-check.ts`): met once a command printed "3 passed", waiting while one runs in the background.
    const asked = contentText(body.messages?.at(-1)?.content);

    const result = 'The work is done';

    if (asked.includes('<goal>') && asked.includes('<running>'))
      return JSON.stringify(
        /^\|.*3 passed/m.test(asked)
          ? {
              result,
              verdict: 'met',
              reason: 'The last test run shows 3 passed.',
            }
          : asked.includes('<running>\nNone')
            ? {
                result,
                verdict: 'not-met',
                reason: 'No test run that passes is shown yet.',
              }
            : {
                result,
                verdict: 'waiting',
                reason: 'The build is still running.',
              },
      );

    if (format?.type === 'json_schema')
      return JSON.stringify(valueFor(format.json_schema?.schema ?? {}));
    // @ai-sdk/openai-compatible sends no schema with json_object, so answer every background job's shape at once.
    if (format?.type === 'json_object') return JSON.stringify(BACKGROUND_JSON);

    const system = JSON.stringify(body.messages?.[0]?.content ?? '');

    // The composer's suggested next prompt (`prompt-suggestion.ts`): its instruction ends the last message.
    if (
      JSON.stringify(body.messages?.at(-1)?.content ?? '').includes(
        'NO_PREDICTION',
      )
    )
      return 'Add a test for that change';

    // Approval cards' one-line summary of an app call.
    if (system.includes('what an assistant is about to do'))
      return 'Fake summary: do this in the app?';

    // The line under a working bot's name: names each day asked about, so a rewrite after a new message shows.
    if (system.includes('under an assistant')) {
      const asked = JSON.stringify(body.messages?.at(-1)?.content ?? '');
      const days = ['Friday', 'Monday', 'Tuesday'].filter(d =>
        asked.toLowerCase().includes(d.toLowerCase()),
      );

      return days.length > 1
        ? `Checking ${days.slice(0, -1).join(', ')} and ${days.at(-1)}`
        : "Checking Friday's work";
    }

    // A bot's quick reply to a message sent while it works: echoes the message, so the run shows which it answered.
    if (system.includes('in the middle of some work')) {
      const message = /<message>\\n([\s\S]*?)\\n<\/message>/.exec(
        JSON.stringify(body.messages?.at(-1)?.content ?? ''),
      )?.[1];

      return message ? `On it, adding "${message.trim()}" too.` : 'SKIP';
    }

    return 'Fake title';
  }

  async function completions(req, res) {
    const body = await readBody(req);
    const n = ++seq;
    const input = lastInput(body.messages);
    const offered = (body.tools ?? []).map(t => t.function?.name ?? t.name);
    const small = body.model === SMALL_MODEL;
    const entry = {
      n,
      at: new Date().toISOString(),
      model: body.model,
      stream: Boolean(body.stream),
      messages: body.messages?.length ?? 0,
      system: contentText(
        body.messages?.find(m => m.role === 'system')?.content,
      ).slice(0, 200),
      last: {role: input.role, text: input.text.slice(0, 500)},
      tools: offered,
      responseFormat: body.response_format?.type,
      // The reasoning effort the app asked for, to check a thread's or its subagents' effort reached the model.
      effort: body.reasoning_effort ?? body.reasoning?.effort,
      // Where images went and how big the request is, to check images arrive as images rather than as text.
      ...imageShape(body.messages ?? []),
      turn: null,
      flags: [],
      status: 'streaming',
    };

    record(entry);

    let turn;

    if (small) turn = {say: smallAnswer(body)};
    else if (cursor >= turns.length) {
      turn = {say: OUT_OF_TURNS};
      entry.flags.push('out-of-turns');
    } else {
      // Threads that run at once (a bot and the one it asked) reach the model in either order: when the next turn's
      // `expect` doesn't match but a later one's does, that one plays now and the skipped one stays next.
      if (
        turns[cursor].expect &&
        !matchesExpect(turns[cursor].expect, input.text)
      ) {
        const later = turns.findIndex(
          (t, i) =>
            i > cursor && t.expect && matchesExpect(t.expect, input.text),
        );

        if (later > cursor) {
          turns.splice(cursor, 0, ...turns.splice(later, 1));
          entry.reordered = later;
        }
      }

      entry.turn = cursor;
      turn = turns[cursor++];

      if (turn.expect && !matchesExpect(turn.expect, input.text)) {
        entry.flags.push(
          `expect-mismatch: turn ${entry.turn} wanted ${JSON.stringify(turn.expect)}`,
        );

        turn = {
          say: `(fake model: turn ${entry.turn} expected ${JSON.stringify(turn.expect)} but got ${JSON.stringify(input.text.slice(0, 200))})`,
        };
      }

      for (const t of turn.tools ?? [])
        if (!offered.includes(t.name))
          entry.flags.push(`unknown-tool: ${t.name} isn't offered`);
    }

    const finish = status => {
      entry.status = status;
      persist(entry);
    };

    if (turn.firstTokenDelayMs) await sleep(turn.firstTokenDelayMs);

    if (turn.error) {
      json(res, turn.error.status, {
        error: {
          message: turn.error.message ?? 'fake error',
          type: 'fake_error',
        },
      });

      return finish('error');
    }

    const id = `chatcmpl-fake-${n}`;
    const created = Math.floor(Date.now() / 1000);
    const usage = {
      prompt_tokens: turn.usage?.input ?? 100,
      completion_tokens: turn.usage?.output ?? 20,
      total_tokens: (turn.usage?.input ?? 100) + (turn.usage?.output ?? 20),
    };

    const toolCalls = (turn.tools ?? []).map((t, i) => ({
      index: i,
      id: `call_${n}_${i}`,
      type: 'function',
      function: {name: t.name, arguments: JSON.stringify(t.args ?? {})},
    }));

    const finishReason = toolCalls.length ? 'tool_calls' : 'stop';

    if (!body.stream) {
      json(res, 200, {
        id,
        object: 'chat.completion',
        created,
        model: body.model,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: turn.say ?? null,
              ...(turn.reasoning ? {reasoning_content: turn.reasoning} : {}),
              ...(toolCalls.length
                ? {tool_calls: toolCalls.map(({index: _, ...c}) => c)}
                : {}),
            },
            finish_reason: finishReason,
          },
        ],
        usage,
      });

      return finish('done');
    }

    let aborted = false;

    res.on('close', () => {
      if (!res.writableEnded) aborted = true;
    });

    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });

    const send = (delta, extra = {}) =>
      res.write(
        `data: ${JSON.stringify({
          id,
          object: 'chat.completion.chunk',
          created,
          model: body.model,
          choices: [{index: 0, delta, finish_reason: null, ...extra}],
        })}\n\n`,
      );

    const delay = turn.chunkDelayMs ?? 0;
    const pause = () => (delay ? sleep(delay) : Promise.resolve());

    send({role: 'assistant', content: ''});

    for (const piece of chunks(turn.reasoning ?? '')) {
      if (aborted) return finish('aborted');
      send({reasoning_content: piece});
      await pause();
    }

    for (const piece of chunks(turn.say ?? '')) {
      if (aborted) return finish('aborted');
      send({content: piece});
      await pause();
    }

    for (const call of toolCalls) {
      if (aborted) return finish('aborted');
      send({tool_calls: [call]});
      await pause();
    }

    if (turn.hang) {
      await new Promise(r => res.on('close', r));

      return finish('aborted');
    }

    if (aborted) return finish('aborted');
    res.write(
      `data: ${JSON.stringify({
        id,
        object: 'chat.completion.chunk',
        created,
        model: body.model,
        choices: [{index: 0, delta: {}, finish_reason: finishReason}],
      })}\n\n`,
    );

    res.write(
      `data: ${JSON.stringify({
        id,
        object: 'chat.completion.chunk',
        created,
        model: body.model,
        choices: [],
        usage,
      })}\n\n`,
    );

    res.end('data: [DONE]\n\n');
    finish('done');
  }

  return createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '');

    try {
      if (path.startsWith('/__fake/')) {
        const remote = req.socket.remoteAddress ?? '';

        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote))
          return json(res, 403, {ok: false});

        return await control(req, res, path);
      }

      if (path.endsWith('/models'))
        return json(res, 200, {
          object: 'list',
          data: listedModels.map(id => ({
            id,
            object: 'model',
            owned_by: 'fake',
          })),
        });

      if (path.endsWith('/chat/completions') && req.method === 'POST')
        return await completions(req, res);

      json(res, 404, {error: {message: `fake model: no route ${path}`}});
    } catch (err) {
      if (!res.headersSent)
        json(res, 500, {error: {message: String(err?.message ?? err)}});
      else res.end();
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = name => {
    const i = process.argv.indexOf(`--${name}`);

    return i > 0 ? process.argv[i + 1] : undefined;
  };

  const port = Number(arg('port') ?? 9400);

  const script = arg('script')
    ? JSON.parse(readFileSync(arg('script'), 'utf8'))
    : undefined;

  const problems = script ? validateScript(script) : [];
  if (problems.length) throw new Error(problems.join('; '));

  createFakeModel({log: arg('log'), script}).listen(port, '127.0.0.1', () =>
    console.log(`fake model on http://127.0.0.1:${port}/v1`),
  );
}
