/**
 * Replays one memory save of a real thread against the real memory model, through `observe`, with the settings the
 * app uses for a 200K window: the newest observation as the log so far, and the messages after it to observe.
 * Reads the API key from the app's auth.json; prints timings and sizes, never the key or the observations.
 *
 *   node --import tsx scripts/memory-reflect-replay.ts <thread.json> <credentialId> [provider/model]
 *
 * The model is built as the app builds its memory model: its entry in the app's cached catalog, at its lowest effort,
 * with the output limit and thinking room `memoryLimits` gives it. Without one, Anthropic's default small model; a model
 * id without a provider is Anthropic's.
 *
 * REFLECT_ABOVE=<tokens> lowers the point the Reflector runs at, to make it run on a log just under the app's.
 * OUT=<dir> writes the log before and after to <dir>/before.md and <dir>/after.md, to compare what was kept.
 * SAVES=<n> splits the messages into n saves in a row, at user messages, each on the log the one before left.
 * EFFORT=<level> is the effort sent instead of the model's lowest.
 */
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';

import {
  configFromCatalog,
  DEFAULT_SMALL_MODELS,
  latestObservation,
  memoryLimits,
  minimalReasoning,
  observe,
  resolveModel,
} from '@n8n-werk/core';
import {wrapLanguageModel, type ModelMessage} from 'ai';

import {unpackHistory} from '../src/stores/thread-packing.ts';

const [
  threadFile,
  credentialId,
  wanted = `anthropic/${DEFAULT_SMALL_MODELS.anthropic}`,
] = process.argv.slice(2);

if (!threadFile || !credentialId)
  throw new Error('usage: <thread.json> <credentialId> [provider/model]');
const appDir = path.dirname(path.dirname(threadFile));
const fullId = wanted.includes('/') ? wanted : `anthropic/${wanted}`;
const slash = fullId.indexOf('/');
const catalog = JSON.parse(
  readFileSync(path.join(appDir, 'models-catalog.json'), 'utf8'),
)['rokura:parsed'];

const found0 = configFromCatalog(
  catalog,
  fullId.slice(0, slash),
  fullId.slice(slash + 1),
);

if (!found0) throw new Error(`${fullId} isn't in the app's catalog`);
const lowest = minimalReasoning(found0);
const config = process.env.EFFORT
  ? {...lowest, effort: process.env.EFFORT}
  : lowest;

const auth = JSON.parse(readFileSync(path.join(appDir, 'auth.json'), 'utf8'));

// On desktop the host's cipher stores values as they are, behind a `plain:` prefix.
const stored: string | undefined = auth.credentials?.[credentialId];
if (!stored?.startsWith('plain:'))
  throw new Error('no readable key for that credential');
const apiKey = stored.slice('plain:'.length);
// Saved threads keep each observation as a change from the one before; rebuild the full logs.
const history = unpackHistory<ModelMessage>(
  JSON.parse(readFileSync(threadFile, 'utf8')).history,
);

// The memory scheduler's settings for a 200K window (MEMORY_DEFAULTS, OBSERVER_BATCH_SHARE).
const window = 200_000;
const reflectAbove =
  Number(process.env.REFLECT_ABOVE) || Math.floor(window * 0.15);

const found = latestObservation(history);
if (!found) throw new Error('the thread has no observations');
const previous = found.observation;
const messages = history.slice(previous.covers);
const {model, providerOptions} = resolveModel(
  config,
  {model: apiKey},
  {},
  {oneShot: true},
);

const limits = memoryLimits(config);
const saves = Math.max(1, Number(process.env.SAVES) || 1);

// Cut at user messages nearest to equal shares, so no save starts inside a tool call and its result.
const userAt = messages.flatMap((m, i) =>
  m.role === 'user' && i > 0 ? [i] : [],
);

const cuts = [0];

for (let s = 1; s < saves; s++) {
  const want = Math.round((messages.length * s) / saves);
  const at = userAt.reduce(
    (best, i) => (Math.abs(i - want) < Math.abs(best - want) ? i : best),
    userAt[0] ?? 0,
  );

  if (at > cuts.at(-1)!) cuts.push(at);
}

cuts.push(messages.length);

console.log(
  `log so far: ${previous.tokens} tokens (reflects above ${reflectAbove}); ${messages.length} messages after it, in ${cuts.length - 1} saves; ${fullId} at effort ${config.effort ?? 'none'}, writes ${limits.maxOutput ?? 'any'} a reply, thinks up to ${limits.thinkingTokens}`,
);

let log = previous;
let calls = 0;

for (let s = 0; s < cuts.length - 1; s++) {
  const batch = messages.slice(cuts[s], cuts[s + 1]);
  const started = Date.now();
  console.log(
    `save ${s + 1}: ${batch.length} messages on a ${log.tokens}-token log`,
  );

  const result = await observe({
    memory: {
      id: fullId,
      // RAW=<dir> writes each call's reply text, to see what a rewrite that wasn't kept said.
      model: wrapLanguageModel({
        model: model as Parameters<typeof wrapLanguageModel>[0]['model'],
        middleware: {
          specificationVersion: 'v4',
          wrapStream: async ({doStream, params}) => {
            console.log(`  asked for at most ${params.maxOutputTokens} tokens`);
            const {stream, ...rest} = await doStream();
            let text = '';
            const n = ++calls;

            return {
              ...rest,
              stream: stream.pipeThrough(
                new TransformStream({
                  transform(chunk, controller) {
                    if (chunk.type === 'text-delta') text += chunk.delta;
                    if (chunk.type === 'finish' && process.env.RAW)
                      writeFileSync(
                        path.join(process.env.RAW, `call-${n}.md`),
                        text,
                      );
                    controller.enqueue(chunk);
                  },
                }),
              ),
            };
          },
        },
      }),
      contextWindow: window,
      providerOptions,
      ...limits,
      onCall: call =>
        console.log(
          `  ${call.kind}: ${call.ok ? 'ok' : 'FAILED'} in ${(call.ms / 1000).toFixed(1)}s, ${call.inputTokens} in / ${call.outputTokens} out${call.error ? ` (${call.error})` : ''}`,
        ),
    },
    previous: log,
    messages: batch,
    reflectAboveTokens: reflectAbove,
    reflectToTokens: Math.floor(window * 0.09),
    workingSetTokens: Math.floor(window * 0.01),
    maxBatches: 5,
    batchTokens: Math.floor(window * 0.5),
    signal: AbortSignal.timeout(300_000),
  });

  console.log(
    `  round: ${result.reflecting === undefined ? 'none under way' : `rewritten up to character ${result.reflecting} of ${result.observations.length}`}`,
  );

  console.log(
    `  saved: ${result.tokens} tokens, covering ${result.count} of ${batch.length} messages; reflected: ${result.reflected}${result.reflectError ? `; reflect error: ${result.reflectError}` : ''}; took ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );

  const {
    count,
    reflected: _r,
    reflectError: _e,
    usage: _u,
    durable: _d,
    ...memory
  } = result;

  log = {at: log.at, files: log.files, ...memory, covers: log.covers + count};
}

if (process.env.OUT) {
  writeFileSync(path.join(process.env.OUT, 'before.md'), previous.observations);
  writeFileSync(path.join(process.env.OUT, 'after.md'), log.observations);
}
