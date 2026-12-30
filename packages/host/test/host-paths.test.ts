import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {invokeCapability} from '@n8n-werk/protocol/host-api/capabilities';
import type {InvokeName} from '@n8n-werk/protocol/host-api/ipc';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {connectInMemory, createHost} from '../src/index.ts';
import {testEnv} from './host-env.ts';

/**
 * Fields that are the host's own binding of a project to its disk, documented as such in the contract: where a
 * project's folders and worktrees are on the host. A client shows them as labels; it never sends them back to find a
 * file, so they mean nothing more on another machine than a name would.
 */
const HOST_BINDINGS = [
  /^workspaces\.\d+\.sources\.\d+\.path$/,
  /^workspaces\.\d+\.worktrees\.\d+\.(path|repos\.\d+\.(path|repoRoot))$/,
  /^sources\.\d+\.path$/,
  /^folders\.\d+\.path$/,
];

/** Every string under `value` that contains `root`, by its dotted key path. */
function pathsIn(value: unknown, root: string, at = ''): string[] {
  if (typeof value === 'string') return value.includes(root) ? [at] : [];
  if (!value || typeof value !== 'object') return [];

  return Object.entries(value).flatMap(([k, v]) =>
    pathsIn(v, root, at ? `${at}.${k}` : k),
  );
}

test('portable calls send and return no host paths beyond the declared project bindings', async () => {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-paths-')));
  const work = join(dataDir, 'project');
  mkdirSync(work);
  writeFileSync(join(work, 'notes.md'), '# notes\n');

  const host = await createHost({env: testEnv(dataDir), loadCatalog: false});
  host.context.runtime = () =>
    ({
      model: {
        specificationVersion: 'v4',
        provider: 'fake',
        modelId: 'fake',
        supportedUrls: {},
        doGenerate: async () => {
          throw new Error('unused');
        },
        doStream: async () => ({
          stream: new ReadableStream({
            start(c) {
              c.enqueue({type: 'text-start', id: 't'});
              c.enqueue({type: 'text-delta', id: 't', delta: 'see notes.md'});
              c.enqueue({type: 'text-end', id: 't'});
              c.enqueue({
                type: 'finish',
                usage: {
                  inputTokens: {
                    total: 1,
                    noCache: 1,
                    cacheRead: 0,
                    cacheWrite: 0,
                  },
                  outputTokens: {total: 1, text: 1, reasoning: 0},
                },
                finishReason: {unified: 'stop', raw: 'stop'},
              });

              c.close();
            },
          }),
        }),
      },
      sandbox: new LocalSandbox({root: work, isolation: 'none'}),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;

  const client = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
    {remote: true},
  );

  const traffic: {name: string; dir: 'push' | 'args' | 'result'; at: string}[] =
    [];

  const record = (name: string, dir: 'push' | 'args' | 'result', v: unknown) =>
    traffic.push(...pathsIn(v, dataDir).map(at => ({name, dir, at})));

  const finished = new Promise<void>(resolve =>
    client.on('event', e => {
      record('event', 'push', e);
      if (e.type === 'turn.finished') resolve();
    }),
  );

  client.on('sessionChanged', s => record('sessionChanged', 'push', s));

  const call = async (name: InvokeName, ...args: unknown[]) => {
    assert.equal(invokeCapability(name), 'portable', name);
    const result = await client.invoke(name, ...args);
    // Arguments may carry the bindings the client was given (creating a project names its folder); results may not
    // carry anything else.
    record(name, 'result', result);

    return result;
  };

  await call('createWorkspace', {
    name: 'demo',
    sources: [{kind: 'folder', path: work}],
  });

  await call('sendMessage', {text: 'where are the notes?', attachments: []});
  await finished;

  const session = (await call('getSession')) as {threadId: string};
  await call('getAppState');
  await call('getSettings');
  await call('threadEventsSince', session.threadId, -1);
  await call('findFile', 'notes.md');
  const batch = (await call('findFiles', [
    'notes.md',
    'missing.md',
    'notes.md',
  ])) as Array<{folder: string; relative: string} | null>;

  assert.equal(batch.length, 3);
  assert.equal(batch[0]?.relative, 'notes.md');
  assert.equal(batch[1], null);
  assert.deepEqual(batch[2], batch[0]);

  await assert.rejects(
    () => call('findFiles', ['notes.md'], 'local:wrong-workspace:main'),
    /active checkout/,
  );

  await call('readFile', 'notes.md');
  await call('getThreadContext', session.threadId);
  await call('getGitState', session.threadId, []);

  // What the model is shown is content, not an address: its prompt names the folders it works in.
  const content = (t: {name: string; at: string}) =>
    t.name === 'getThreadContext' && /^(system|messages)\b/.test(t.at);

  const leaks = traffic.filter(
    t => !content(t) && !HOST_BINDINGS.some(b => b.test(t.at)),
  );

  assert.deepEqual(leaks, []);

  client.close();
  await host.dispose(1000);
});
