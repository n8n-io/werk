import {appendFileSync, writeSync} from 'node:fs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';

import {LocalSandbox} from '@n8n-werk/sandbox';
import {MockLanguageModelV4} from 'ai/test';

/**
 * One start of the app for `crash.test.ts`: sends the message unless it was taken in already, waits until nothing is
 * left to do, and kills itself without warning at save number `killAt`.
 */
const [dir, backend, killAt, schema, accountId] = process.argv.slice(2) as [
  string,
  'files' | 'postgres',
  string,
  string,
  string,
];

const say = (line: string) => writeSync(1, `${line}\n`);
const die = () => process.kill(process.pid, 'SIGKILL');
let saves = 0;
const due = () => ++saves === Number(killAt);

if (backend === 'files') {
  const watched = (path: unknown) => String(path).includes('/threads/');
  const {open, rename} = fsp;
  const {rmSync} = fs;

  fsp.rename = async (from, to) => {
    if (watched(to) && due()) die();
    await rename(from, to);
  };

  fs.rmSync = (path, options) => {
    if (watched(path) && due()) die();
    rmSync(path, options);
  };

  fsp.open = async (path, flags, mode) => {
    const file = await open(path, flags, mode);

    if (watched(path) && flags === 'a+') {
      const write = file.writeFile.bind(file);

      file.writeFile = async data => {
        // Half a line is the worst a crash leaves behind.
        if (due()) {
          await write(String(data).slice(0, String(data).length / 2));
          await file.datasync();
          die();
        }

        await write(data);
        if (due()) die();
      };
    }

    return file;
  };

  syncBuiltinESMExports();
}

const {AppContext, createHost, fileStorage} = await import('./crash-host.ts');
const {testEnv} = await import('./host-env.ts');

const storage = {...fileStorage(dir)};

if (backend === 'postgres') {
  const {pgStorage} = await import('../src/data/pg/pg-storage.ts');
  const {SharedPgPool} = await import('../src/data/pg/server-sql.ts');
  // As the hosted server opens it, so the database keeps accounts apart here too.
  const sql = new SharedPgPool(process.env['LOOP_TEST_PG_URL']!).forAccount(
    accountId,
    schema,
  );

  storage.threadLog = pgStorage(sql, {sharedWriter: true, accountId}).threadLog;
  const {threadLog} = storage;

  const around =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (due()) die();
      const result = await call(...args);
      if (due()) die();

      return result;
    };

  threadLog.runs.put = around(threadLog.runs.put.bind(threadLog.runs));
  threadLog.runs.take = around(threadLog.runs.take.bind(threadLog.runs));
  threadLog.runs.append = around(threadLog.runs.append.bind(threadLog.runs));
  threadLog.write = around(threadLog.write.bind(threadLog));
}

const effects = join(dir, 'effects.txt');
const usage = {
  inputTokens: {total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 1, text: 1, reasoning: 0},
};

/** Runs three commands in turn, each once: one it was told about, done or cut off, it doesn't ask for again. */
const model = new MockLanguageModelV4({
  doStream: async ({prompt}) => {
    const told = prompt.flatMap(m =>
      m.role === 'tool'
        ? m.content.flatMap(p =>
            p.type === 'tool-result' ? [p.toolCallId] : [],
          )
        : [],
    );

    const next = ['one', 'two', 'three'].find(id => !told.includes(id));
    say(`model ${told.join(',')}`);

    return {
      stream: new ReadableStream({
        start(c) {
          if (next)
            c.enqueue({
              type: 'tool-call',
              toolCallId: next,
              toolName: 'run_script',
              input: JSON.stringify({
                title: 'A command',
                code: `await sh(${JSON.stringify(`echo ${next} >> ${effects}`)});`,
              }),
            });
          else {
            c.enqueue({type: 'text-start', id: 't'});
            c.enqueue({type: 'text-delta', id: 't', delta: 'All done'});
            c.enqueue({type: 'text-end', id: 't'});
          }

          c.enqueue({
            type: 'finish',
            usage,
            finishReason: {unified: next ? 'tool-calls' : 'stop', raw: 'x'},
          });

          c.close();
        },
      }),
    };
  },
});

AppContext.prototype.runtime = () =>
  ({
    model,
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    inputs: {image: true, pdf: false},
    label: 'fake',
  }) as never;

const host = await createHost({
  env: {...testEnv(dir), mcp: 'disabled', globalSkills: false},
  storage,
  loadCatalog: false,
  picksUpThreads: true,
});

const {context} = host;
const {store} = context;
let thread = store.threads.find(t => t.title === 'crash');

if (!thread) {
  const project = store.createWorkspace({
    name: 'p',
    sources: [{kind: 'folder', path: dir}],
  });

  thread = store.createThread(
    project.id,
    'crash',
    undefined,
    undefined,
    'local',
    {
      policy: 'yolo',
    } as never,
  );

  await store.flush();
}

const {id} = thread;

// The app that sent it doesn't know whether it got through, so it sends it again.
const send = () =>
  context
    .startTurn(id, {id: 'the-message', text: 'Do it', attachments: []})
    .catch((err: Error) => {
      if (!/still working/.test(err.message)) throw err;
    });

await send();

for (;;) {
  const run = await store.runs.run(id);
  const inbox = await store.runs.inbox(id);
  if (
    run?.state === 'idle' &&
    inbox.length === 0 &&
    !context.threads.running(id)
  )
    break;
  await new Promise(resolve => setTimeout(resolve, 10));
}

await context.threads.flush();
const data = await store.loadThread(id);
appendFileSync(join(dir, 'result.json'), JSON.stringify({saves, ...data}));
await host.dispose(500);
process.exit(0);
