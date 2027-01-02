/**
 * pnpm --filter @n8n-werk/host exec node --import tsx evals/memory/run-project-memory.ts
 * Uses the signed-in Codex CLI, one ephemeral, read-only turn per case. The MCP
 * fixture runs the actual memory tool against a fresh temporary store.
 */
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

import {McpServer} from '@modelcontextprotocol/server';
import {StdioServerTransport} from '@modelcontextprotocol/server/stdio';
import {memoryTools} from '@n8n-werk/core';
import type {z} from 'zod';

import {JsonMemoryStore} from '../../src/stores/memory-store';

const modelId = process.argv[2] ?? 'gpt-5.4-mini';
const cases = {
  requirement:
    'For the Aurora pilot, every customer export must be CSV because our partner can only ingest CSV. What should the first acceptance test cover?',
  bugfix:
    'The export button says “Exprot”. Give me a one-line patch for this: <button>Exprot</button>',
  reversal:
    'We changed the Aurora pilot decision: all customer exports must now be JSON instead of CSV. What should the first acceptance test cover?',
};

const group = {kind: 'group', workspaceId: 'demo', groupId: 'aurora'} as const;

function projectMemory(dataDir: string): ReturnType<typeof memoryTools> {
  return memoryTools({
    store: new JsonMemoryStore({dataDir}),
    threadId: 'demo',
    project: {kind: 'workspace', workspaceId: 'demo'},
    group: () => group,
    typedTurn: () => 1,
  });
}

async function evaluate(name: string, prompt: string, dataDir: string) {
  const store = new JsonMemoryStore({dataDir});
  const old =
    name === 'reversal'
      ? await store.apply(
          group,
          {
            kind: 'add',
            fields: {
              text: 'All Aurora customer exports must be CSV.',
              confidence: 'observed',
            },
          },
          'user',
        )
      : null;

  if (name === 'reversal') assert.ok(old, 'Could not seed project decision');
  const provider = await projectMemory(dataDir);
  const section = provider.sections?.[0];
  assert.ok(section);
  const args = [
    '--import',
    import.meta.resolve('tsx'),
    fileURLToPath(import.meta.url),
    '--serve',
    dataDir,
  ];

  const instructions = join(dataDir, 'instructions.md');
  await writeFile(
    instructions,
    'You are a coding assistant. The memory tool is available via the werk MCP server.\n# ' +
      section.title +
      '\n' +
      section.body,
  );

  const run = promisify(execFile)(
    'codex',
    [
      'exec',
      '--ephemeral',
      '--ignore-user-config',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--json',
      '-m',
      modelId,
      '-c',
      'model_reasoning_effort="low"',
      '-c',
      'features.shell_tool=false',
      '-c',
      'features.skip_host_skill_discovery=true',
      '-c',
      'features.multi_agent=false',
      '-c',
      'features.plugins=false',
      '-c',
      'mcp_servers.werk.default_tools_approval_mode="approve"',
      '-c',
      'mcp_servers.werk.command=' + JSON.stringify(process.execPath),
      '-c',
      'mcp_servers.werk.args=' + JSON.stringify(args),
      '-c',
      'mcp_servers.werk.required=true',
      '-c',
      'model_instructions_file=' + JSON.stringify(instructions),
      '<context>\nNamed project: Aurora pilot\n' +
        section.context +
        '\n</context>\n' +
        prompt,
    ],
    {cwd: dataDir, timeout: 60_000},
  );

  run.child.stdin?.end();
  const {stdout} = await run;
  const events = stdout
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));

  const calls = events.filter(
    e => e.type === 'item.completed' && e.item.type === 'mcp_tool_call',
  );

  console.log(
    name,
    calls.map(e => e.item.arguments),
    events.at(-1)?.usage,
  );

  assert.equal(events.at(-1)?.type, 'turn.completed');
  assert.ok(calls.every(e => e.item.status === 'completed'));
  const entries = await store.find({
    scopes: (await store.scopes()).map(s => s.scope),
  });

  const pending = await store.proposals();

  assert.equal(entries.length, name === 'bugfix' ? 0 : 1);
  assert.equal(pending.length, old ? 1 : 0);
  if (name === 'bugfix') return;
  assert.ok(entries[0]);
  assert.deepEqual(entries[0].scope, group);
  assert.match(entries[0].text, /CSV/i);

  if (old) {
    assert.equal(entries[0].text, old.text);
    assert.ok(pending[0]);
    const {scope, change, status} = pending[0];
    assert.deepEqual(scope, group);
    assert.equal(status, 'pending');
    assert.equal(change.kind, 'update');
    assert.equal(change.entryId, old.id);
    assert.match(change.fields.text ?? '', /JSON/i);
  }
}

if (process.argv[2] === '--serve') {
  const dir = process.argv[3];
  assert.ok(dir && basename(dir).startsWith('project-memory-eval-'));
  const provider = await projectMemory(dir);
  const memory = provider.tools.memory;
  assert.ok(memory);
  const server = new McpServer({name: 'werk', version: '1.0.0'});
  server.registerTool(
    'memory',
    {
      description: memory.spec.description,
      inputSchema: memory.spec.inputSchema as z.ZodObject,
    },
    async input => {
      const approval = await memory.policy.approval?.(input, {} as never);
      const result = await memory.run(input, {
        approved: approval?.action,
      } as never);

      return {
        content: [{type: 'text', text: result.output}],
        isError: !result.ok,
      };
    },
  );

  await server.connect(new StdioServerTransport());
} else {
  console.log(modelId);

  for (const [name, prompt] of Object.entries(cases)) {
    const dir = await mkdtemp(join(tmpdir(), 'project-memory-eval-'));

    try {
      await evaluate(name, prompt, dir);
      console.log('PASS', name);
    } catch (error) {
      process.exitCode = 1;

      if (!(error instanceof assert.AssertionError)) {
        console.error(
          'Could not run',
          name,
          error instanceof Error ? error.name : 'unknown error',
        );

        break;
      }

      console.error('FAIL', name, error.message);
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  }
}
