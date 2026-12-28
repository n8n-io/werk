import assert from 'node:assert/strict';
import {realpathSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test, type TestContext} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';
import {MockLanguageModelV4} from 'ai/test';

import {MemoryAgentStore} from '../../src/control/capabilities/agents/agents.ts';
import {requestPreamble} from '../../src/control/request-context.ts';
import {HARNESS_DEFAULTS, harnessTools, Session} from '../../src/index.ts';
import {callsStep, tempSandbox, textStep} from '../helpers.ts';

const reads = ['list_files', 'read_file', 'search'];

function workspace(t: TestContext) {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  return {dir, sandbox, skills: {projectDirs: [dir], home: null}};
}

test('the harness exposes just the direct reads alongside run_script and keeps their output limits', async t => {
  const {dir, sandbox, skills} = workspace(t);
  writeFileSync(path.join(dir, '-notes.txt'), 'needle first\nneedle second\n');
  writeFileSync(path.join(dir, 'other.txt'), 'other\n');
  const provider = await harnessTools({skills});
  const preamble = requestPreamble(provider);
  assert.deepEqual(
    preamble.tools
      .filter(t => t.group === 'built-in')
      .map(t => t.name)
      .sort(),
    [...reads, 'run_script'].sort(),
  );

  assert.match(preamble.system, /directly for simple workspace reads/);

  const model = new MockLanguageModelV4({
    doStream: [
      callsStep(
        ['read_file', {path: '-notes.txt', offset: 1, limit: 1}, 'read'],
        [
          'search',
          {path: '-notes.txt', pattern: 'needle', max_results: 1},
          'search',
        ],
        ['list_files', {glob: '*.txt', limit: 1}, 'list'],
        [
          'run_script',
          {
            title: 'Read both lines',
            code: "return await fs.read('-notes.txt');",
          },
          'script',
        ],
      ),
      textStep('done'),
    ],
  });

  const finished = new Map<string, string | undefined>();
  const session = new Session({
    model,
    sandbox,
    policy: 'read-only',
    watchWorkspace: false,
    loadTools: async () => provider,
    onEvent: event => {
      if (event.type === 'tool.finished') {
        assert.equal(event.ok, true, event.output);
        finished.set(event.callId, event.output);
      }
    },
  });

  t.after(() => session.dispose());
  assert.equal((await session.run('Read the notes.')).status, 'completed');
  assert.match(finished.get('read') ?? '', /1\|needle first.*offset=2/s);
  assert.match(
    finished.get('search') ?? '',
    /Truncated at 1 matches.*-notes\.txt:1:needle first/s,
  );

  assert.match(finished.get('list') ?? '', /-notes\.txt.*Pass offset=1/s);
  assert.match(finished.get('script') ?? '', /needle second/);
  assert.match(
    JSON.stringify(model.doStreamCalls[0]?.prompt),
    /directly for simple workspace reads/,
  );
});

test('all direct reads go through outside-workspace approval, and a saved deny rule also blocks scripts', async t => {
  const {sandbox, skills} = workspace(t);
  const outside = realpathSync(workspace(t).dir);
  const file = path.join(outside, 'secret.txt');
  writeFileSync(file, 'private text');
  const model = new MockLanguageModelV4({
    doStream: [
      callsStep(
        ['read_file', {path: file}, 'read'],
        ['search', {path: outside, pattern: 'private'}, 'search'],
        ['list_files', {path: outside}, 'list'],
        ['read_file', {path: file}, 'ruled-read'],
        [
          'run_script',
          {
            title: 'Read outside',
            code: 'return await fs.read(' + JSON.stringify(file) + ');',
          },
          'script',
        ],
      ),
      textStep('done'),
    ],
  });

  const requests: string[] = [];
  const finished = new Map<
    string,
    Extract<CoreEvent, {type: 'tool.finished'}>
  >();

  const session = new Session({
    model,
    sandbox,
    policy: 'ask',
    watchWorkspace: false,
    loadTools: () => harnessTools({skills}),
    permissions: {
      rules: () =>
        requests.length < 3
          ? []
          : [{decision: 'deny', match: {kind: 'external', directory: outside}}],
      remember: () => {},
    },
    onEvent: event => {
      if (event.type === 'approval.request') {
        assert.equal(event.action.kind, 'external');
        requests.push(event.requestId);
        void session.handle({
          type: 'approval.respond',
          requestId: event.requestId,
          decision: 'reject',
        });
      } else if (event.type === 'tool.finished') {
        finished.set(event.callId, event);
      }
    },
  });

  t.after(() => session.dispose());
  assert.equal(
    (await session.run('Read the external files.')).status,
    'completed',
  );

  assert.equal(requests.length, 3);

  for (const id of ['read', 'search', 'list', 'ruled-read', 'script']) {
    assert.equal(finished.get(id)?.ok, false, id);
    assert.doesNotMatch(finished.get(id)?.output ?? '', /private text/);
  }

  assert.match(finished.get('ruled-read')?.summary ?? '', /deny rule/);
});

for (const direct of [true, false]) {
  test(
    'subagent inherits the harness direct-read setting: ' + direct,
    async t => {
      const {dir, sandbox, skills} = workspace(t);
      writeFileSync(path.join(dir, 'notes.txt'), 'hello\n');
      const model = new MockLanguageModelV4({
        doStream: [
          callsStep([
            'spawn_agent',
            {description: 'Read notes', task: 'Read notes.txt'},
            'agent',
          ]),
          direct
            ? callsStep(['read_file', {path: 'notes.txt'}, 'child-read'])
            : callsStep([
                'run_script',
                {
                  title: 'Read notes',
                  code: "return await fs.read('notes.txt');",
                },
                'child-read',
              ]),
          textStep('hello'),
          textStep('done'),
        ],
      });

      const provider = await harnessTools({
        skills,
        ...(direct ? {} : {nativeReadTools: false}),
        subagents: {
          store: new MemoryAgentStore(),
          parentId: 'parent',
          limits: HARNESS_DEFAULTS,
        },
      });

      const session = new Session({
        model,
        sandbox,
        watchWorkspace: false,
        loadTools: async () => provider,
        onEvent: () => {},
      });

      t.after(() => session.dispose());
      assert.equal(
        (await session.run('Find out what the notes say.')).status,
        'completed',
      );

      for (const index of [0, 1]) {
        const request = model.doStreamCalls[index];
        const names = (request?.tools ?? []).map(t => t.name);
        assert.ok(names.includes('run_script'));
        for (const name of reads) assert.equal(names.includes(name), direct);
        assert.equal(
          JSON.stringify(request?.prompt).includes(
            'directly for simple workspace reads',
          ),
          direct,
        );
      }

      assert.match(JSON.stringify(model.doStreamCalls[2]?.prompt), /hello/);
    },
  );
}
