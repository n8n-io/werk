import assert from 'node:assert/strict';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';

import {MockLanguageModelV4} from 'ai/test';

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
