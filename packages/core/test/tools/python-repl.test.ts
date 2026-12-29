import assert from 'node:assert/strict';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';

import {MockLanguageModelV4} from 'ai/test';

import {runPython} from '../../src/control/capabilities/tools/python-repl.ts';
import {requestPreamble} from '../../src/control/request-context.ts';
import {harnessTools, Session} from '../../src/index.ts';
import {callsStep, tempSandbox, textStep} from '../helpers.ts';

test('Python is opt-in, read-only, scoped to the session and leaves JavaScript available', async t => {
  const {dir, sandbox} = tempSandbox();
  const old = process.env.N8N_WERK_PYTHON_REPL;
  t.after(() => {
    if (old === undefined) delete process.env.N8N_WERK_PYTHON_REPL;
    else process.env.N8N_WERK_PYTHON_REPL = old;
    rmSync(dir, {recursive: true, force: true});
  });

  const skills = {projectDirs: [dir], home: null};
  writeFileSync(path.join(dir, 'sample.txt'), 'needle');
  delete process.env.N8N_WERK_PYTHON_REPL;
  const schema = async (scriptRuntime?: 'javascript') =>
    JSON.stringify(
      (await harnessTools({skills, scriptRuntime})).tools.run_script?.spec
        .jsonSchema,
    );

  assert.doesNotMatch(await schema(), /"python"/);
  process.env.N8N_WERK_PYTHON_REPL = '1';
  assert.doesNotMatch(await schema('javascript'), /"python"/);
  assert.match(await schema(), /"python"/);
  const provider = await harnessTools({skills});
  assert.match(
    requestPreamble(provider).system,
    /Prefer run_script with title and python/,
  );

  async function run(...snippets: object[]) {
    const model = new MockLanguageModelV4({
      doStream: [
        ...snippets.map((input, i) =>
          callsStep(['run_script', {title: 'Inspect', ...input}, String(i)]),
        ),
        textStep('done'),
      ],
    });

    const results: {ok: boolean; output?: string}[] = [];
    const session = new Session({
      model,
      sandbox,
      watchWorkspace: false,
      policy: 'read-only',
      loadTools: async () => provider,
      onEvent: event => {
        if (event.type === 'tool.finished')
          results.push({ok: event.ok, output: event.output});
      },
    });

    t.after(() => session.dispose());
    await session.run('Inspect');

    return results;
  }

  const results = await run(
    {python: 'x=read("sample.txt")\n[x,ls(),len(grep("needle"))]'},
    {python: 'x="bad"\nopen("/etc/passwd").read()'},
    {python: 'x.upper()'},
    {python: '1', files: [{path: 'sample.txt', content: 'bad'}]},
    {code: 'return await fs.read("sample.txt")'},
  );

  assert.deepEqual(
    results.map(r => r.ok),
    [true, false, true, false, true],
    JSON.stringify(results),
  );

  assert.match(results[0]?.output ?? '', /needle.*sample.txt.*1/s);
  assert.match(results[2]?.output ?? '', /NEEDLE/);
  assert.match(results[4]?.output ?? '', /needle/);
  assert.equal((await run({python: 'x'}))[0]?.ok, false);
});

function holdWorkers() {
  let approve!: (value: string) => void;
  const approval = new Promise<string>(resolve => {
    approve = resolve;
  });

  let ready!: () => void;
  const occupied = new Promise<void>(resolve => {
    ready = resolve;
  });

  let reads = 0;
  const fs = {
    async read() {
      if (++reads === 2) ready();

      return approval;
    },
    list: async () => [],
    search: async () => [],
  };

  const run = (code: string, signal = new AbortController().signal) =>
    runPython(code, {}, fs, signal, () => {});

  const workers = Promise.all([run('read("a")'), run('read("b")')]);

  return {run, occupied, workers, approve};
}

test('Python waits beyond checkout timeout while both workers await approval', async t => {
  const {run, occupied, workers, approve} = holdWorkers();
  t.after(() => approve('done'));
  await occupied;
  // Native checkout deadlines are unaffected by Node mock timers.
  const timer = setTimeout(() => approve('done'), 5200);
  t.after(() => clearTimeout(timer));
  assert.equal(await run('42'), 42);
  await workers;
});

test(
  'Python cancels a queued call without waiting for an approval or losing capacity',
  {timeout: 3000},
  async t => {
    const {run, occupied, workers, approve} = holdWorkers();
    t.after(() => approve('done'));
    await occupied;
    const controller = new AbortController();
    const queued = run('1', controller.signal);
    await new Promise(resolve => setImmediate(resolve));
    controller.abort(new Error('cancel queued call'));
    await assert.rejects(queued, /cancel queued call/);
    const next = run('2');
    approve('done');
    await workers;
    assert.equal(await next, 2);
  },
);
