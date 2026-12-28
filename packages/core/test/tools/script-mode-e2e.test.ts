import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';

import type {
  CoreEvent,
  MemoryEntry,
  MemoryScope,
  MemoryStore,
} from '@n8n-werk/protocol';
import {MockLanguageModelV4} from 'ai/test';
import {z} from 'zod';

import {mergeProviders} from '../../src/control/capabilities/providers.ts';
import {
  ok,
  toolFromDef,
} from '../../src/control/capabilities/tools/define-tool.ts';
import type {ToolNamespace} from '../../src/control/capabilities/tools/tool-catalog.ts';
import {Session} from '../../src/control/loop/session.ts';
import {harnessTools} from '../../src/harness/tools.ts';
import {memoryTools} from '../../src/index.ts';
import {callsStep, tempSandbox, textStep} from '../helpers.ts';

const USER_SCOPE: MemoryScope = {kind: 'user'};
const REPO_SCOPE: MemoryScope = {kind: 'repo', remote: 'github.com/acme/test'};

function makeMemoryEntry(
  id: string,
  text: string,
  when: MemoryEntry['when'],
): MemoryEntry {
  return {
    id,
    text,
    topic: 'workflow',
    scope: USER_SCOPE,
    when,
    source: 'thread:e2e',
    origin: 'agent',
    confidence: 'observed',
    status: 'active',
    createdAt: Date.UTC(2026, 10, 1),
    updatedAt: Date.UTC(2026, 10, 1),
    version: 1,
  };
}

async function runScriptTurn(opts: {
  dir: string;
  sandbox: ReturnType<typeof tempSandbox>['sandbox'];
  scripts: Array<{
    id: string;
    title: string;
    code: string;
    files?: Array<{path: string; content: string}>;
  }>;
  memoryEntries?: MemoryEntry[];
  namespaces?: ToolNamespace[];
  prompt?: string;
}) {
  const memoryProvider = opts.memoryEntries?.length
    ? memoryTools({
        store: {
          find: async ({scopes}: {scopes: MemoryScope[]}) =>
            opts.memoryEntries!.filter(e =>
              scopes.some(s => s.kind === e.scope.kind),
            ),
          scopes: async () => [],
          watch: () => () => {},
        } as unknown as MemoryStore,
        threadId: 'e2e-thread',
        project: REPO_SCOPE,
        strength: () => ({}),
      })
    : undefined;

  const events: CoreEvent[] = [];
  const outputs = new Map<string, {ok: boolean; output: string}>();

  const model = new MockLanguageModelV4({
    doStream: [
      ...opts.scripts.map(s =>
        callsStep([
          'run_script',
          {
            title: s.title,
            code: s.code,
            ...(s.files ? {files: s.files} : {}),
          },
          s.id,
        ]),
      ),
      textStep('done'),
    ],
  });

  const session = new Session({
    model,
    sandbox: opts.sandbox,
    policy: 'yolo',
    watchWorkspace: false,
    onEvent: ev => {
      events.push(ev);

      if (ev.type === 'tool.finished') {
        outputs.set(ev.callId, {
          ok: ev.ok,
          output: String(ev.output ?? ''),
        });
      }
    },
    loadTools: async () => {
      const base = await harnessTools({
        skills: {projectDirs: [opts.dir], home: opts.dir, appDir: opts.dir},
        services: opts.namespaces?.length
          ? {
              provider: {tools: {}, deferred: opts.namespaces},
              namespaces: opts.namespaces,
            }
          : undefined,
      });

      return memoryProvider ? mergeProviders(base, await memoryProvider) : base;
    },
  });

  await session.handle({
    type: 'session.message',
    text: opts.prompt ?? 'run script',
  });

  await session.settled();

  return {session, events, outputs};
}

// ---------------------------------------------------------------------------
// 1. sh().output cleanliness (Finding #1: 12+ JSON.parse SyntaxErrors)
// ---------------------------------------------------------------------------
test('E2E #1: sh().output is clean stdout/stderr without DETACH_HINT or [exit code N] polluting JSON.parse', async t => {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  writeFileSync(
    path.join(dir, 'emit.mjs'),
    [
      'const mode = process.argv[2];',
      'if (mode === "warn") {',
      '  process.stdout.write(JSON.stringify({status: "warn", count: 7}));',
      '  process.exit(2);',
      '}',
      'process.stdout.write(JSON.stringify({status: "ok", token: "clean_json"}));',
    ].join('\n'),
  );

  const {outputs} = await runScriptTurn({
    dir,
    sandbox,
    scripts: [
      {
        id: 'sh_clean',
        title: 'Parse JSON from detached and non-zero sh() commands',
        code: `
          const r1 = await sh("nohup node emit.mjs 2>/dev/null");
          const r2 = await sh("node emit.mjs warn");
          return {
            p1: JSON.parse(r1.output),
            p2: JSON.parse(r2.output),
            r2Exit: r2.exitCode,
          };
        `,
      },
    ],
  });

  const res = outputs.get('sh_clean');
  assert.ok(res?.ok, `expected clean JSON.parse, got: ${res?.output}`);
  const parsed = JSON.parse(res!.output);
  assert.deepEqual(parsed.result, {
    p1: {status: 'ok', token: 'clean_json'},
    p2: {status: 'warn', count: 7},
    r2Exit: 2,
  });
});

// ---------------------------------------------------------------------------
// 2. Advisory vs destructive memory-rule pauses (Finding #2: 96 wasted pauses)
// ---------------------------------------------------------------------------
test('E2E #2: advisory ui-edit memory rule does not hard-pause run_script pre-execution, while commit rule still pauses', async t => {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  mkdirSync(path.join(dir, 'src'), {recursive: true});
  writeFileSync(
    path.join(dir, 'src/Button.tsx'),
    'export const Button = () => <button>Old</button>;\n',
  );

  const uiRule = makeMemoryEntry(
    'm_ui',
    'Verify UI changes with a screenshot before reporting them done.',
    ['ui-edit'],
  );

  const commitRule = makeMemoryEntry(
    'm_commit',
    'Leave edits uncommitted until asked.',
    ['commit'],
  );

  const gitCommitCmd = ['git', 'commit', '-m', 'test'].join(' ');

  const {outputs} = await runScriptTurn({
    dir,
    sandbox,
    memoryEntries: [uiRule, commitRule],
    scripts: [
      {
        id: 'edit_ui',
        title: 'Edit Button.tsx',
        code: `return await fs.edit("src/Button.tsx", "Old", "New");`,
      },
      {
        id: 'write_with_git_text',
        title: 'Write test file mentioning sh git command in a string',
        code: `return await fs.write("src/note.ts", 'await sh("git commit -m hi")');`,
      },
      {
        id: 'do_commit',
        title: 'Stage and save changes',
        code: `return await sh("${gitCommitCmd}");`,
      },
    ],
  });

  const uiRes = outputs.get('edit_ui');
  assert.ok(
    uiRes?.ok && !/Action paused before execution/.test(uiRes.output),
    `advisory ui-edit should NOT pre-pause run_script, got: ${uiRes?.output}`,
  );

  assert.equal(
    readFileSync(path.join(dir, 'src/Button.tsx'), 'utf8'),
    'export const Button = () => <button>New</button>;\n',
  );

  const writeRes = outputs.get('write_with_git_text');
  assert.ok(
    writeRes?.ok && !/Action paused before execution/.test(writeRes.output),
    `fs.write containing "git commit" in a string should NOT pre-pause, got: ${writeRes?.output}`,
  );

  const commitRes = outputs.get('do_commit');
  assert.match(
    commitRes?.output ?? '',
    /Action paused before execution/,
    'commit memory rule should still hard-pause before destructive action',
  );
});

// ---------------------------------------------------------------------------
// 3. VM sandbox Node globals (Finding #7: Buffer/URL ReferenceErrors)
// ---------------------------------------------------------------------------
test('E2E #3: run_script VM exposes Buffer, URL, URLSearchParams, TextEncoder, and TextDecoder', async t => {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  const {outputs} = await runScriptTurn({
    dir,
    sandbox,
    scripts: [
      {
        id: 'vm_globals',
        title: 'Use Buffer, URL, URLSearchParams, TextEncoder, TextDecoder',
        code: `
          const encoded = Buffer.from("https://example.com/hook?a=1&b=two", "utf8").toString("base64");
          const decoded = Buffer.from(encoded, "base64").toString("utf8");
          const u = new URL(decoded);
          const bytes = new TextEncoder().encode(u.searchParams.get("b"));
          const roundtrip = new TextDecoder().decode(bytes);
          return {host: u.host, a: u.searchParams.get("a"), roundtrip};
        `,
      },
    ],
  });

  const res = outputs.get('vm_globals');
  assert.ok(res?.ok, `expected VM globals to work, got: ${res?.output}`);
  assert.deepEqual(JSON.parse(res!.output).result, {
    host: 'example.com',
    a: '1',
    roundtrip: 'two',
  });
});

// ---------------------------------------------------------------------------
// 4. Optional fs.read / fs.list (Finding #7: ENOENT aborting Promise.all)
// ---------------------------------------------------------------------------
test('E2E #4: fs.read and fs.list with {optional: true} return null instead of throwing ENOENT', async t => {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  writeFileSync(path.join(dir, 'present.json'), '{"ok":true}');

  const {outputs} = await runScriptTurn({
    dir,
    sandbox,
    scripts: [
      {
        id: 'opt_reads',
        title: 'Read existing and missing files with optional: true',
        code: `
          const [present, missing, missingDir] = await Promise.all([
            fs.read("present.json", {optional: true}),
            fs.read("does-not-exist.json", {optional: true}),
            fs.list("no-such-dir", undefined, {optional: true}),
          ]);
          return {present: JSON.parse(present), missing, missingDir};
        `,
      },
    ],
  });

  const res = outputs.get('opt_reads');
  assert.ok(res?.ok, `expected optional reads to succeed, got: ${res?.output}`);
  assert.deepEqual(JSON.parse(res!.output).result, {
    present: {ok: true},
    missing: null,
    missingDir: null,
  });
});

// ---------------------------------------------------------------------------
// 5. fs.search contextLines + regex error hint (Findings #3, #6, #7)
// ---------------------------------------------------------------------------
test('E2E #5: fs.search supports contextLines and suggests literal:true on invalid regex', async t => {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  mkdirSync(path.join(dir, 'src'), {recursive: true});
  writeFileSync(
    path.join(dir, 'src/telemetry.ts'),
    [
      'export function run() {',
      '  dispatchEvent(',
      '    "sync.done",',
      '    {metricKey: "rows_42"},',
      '  );',
      '}',
    ].join('\n'),
  );

  const {outputs} = await runScriptTurn({
    dir,
    sandbox,
    scripts: [
      {
        id: 'ctx_search',
        title: 'Search with contextLines',
        code: `
          const hits = await fs.search("dispatchEvent", "src", {contextLines: 2});
          let regexErr = "";
          try {
            await fs.search("new Bots(", "src");
          } catch (e) {
            regexErr = String(e.message || e);
          }
          return {hits, regexErr};
        `,
      },
    ],
  });

  const res = outputs.get('ctx_search');
  assert.ok(
    res?.ok,
    `expected contextLines search to work, got: ${res?.output}`,
  );
  const {hits, regexErr} = JSON.parse(res!.output).result;
  assert.equal(hits.length, 1);
  assert.ok(
    typeof hits[0].context === 'string' && hits[0].context.includes('rows_42'),
    `expected compact context string containing rows_42, got: ${JSON.stringify(hits[0])}`,
  );

  assert.match(regexErr, /literal:\s*true/i);
});

// ---------------------------------------------------------------------------
// 6. fs.readRanges for surgical reads of large files (Findings #3 & #4)
// ---------------------------------------------------------------------------
test('E2E #6: fs.readRanges returns targeted line slices of a large file without dumping it', async t => {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  const lines = Array.from({length: 1000}, (_, i) => `line_${i + 1}`);
  lines[49] = 'const TARGET_A = 111;';
  lines[799] = 'const TARGET_B = 999;';
  writeFileSync(path.join(dir, 'big.ts'), lines.join('\n') + '\n');

  const {outputs} = await runScriptTurn({
    dir,
    sandbox,
    scripts: [
      {
        id: 'read_ranges',
        title: 'Read two distant ranges from big.ts',
        code: `return await fs.readRanges("big.ts", [[49, 51], [799, 801]]);`,
      },
    ],
  });

  const res = outputs.get('read_ranges');
  assert.ok(res?.ok, `expected fs.readRanges to work, got: ${res?.output}`);
  const ranges = JSON.parse(res!.output).result;
  assert.equal(ranges.length, 2);
  assert.match(ranges[0].text, /TARGET_A = 111/);
  assert.match(ranges[1].text, /TARGET_B = 999/);
  assert.ok(res!.output.length < 1000, 'output should stay tiny');
});

// ---------------------------------------------------------------------------
// 7. Raw file writes via run_script files param (Finding #5: template-literal SyntaxErrors)
// ---------------------------------------------------------------------------
test('E2E #7: run_script supports raw files map to avoid template-literal escaping SyntaxErrors', async t => {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  const tsxBody = [
    'export function Snippet({id}: {id: string}) {',
    '  const cmd = `werk logs --id ${id}`;',
    '  const help = "Run `" + cmd + "` in terminal";',
    '  return <code>{help}</code>;',
    '}',
  ].join('\n');

  const {outputs} = await runScriptTurn({
    dir,
    sandbox,
    scripts: [
      {
        id: 'raw_files',
        title: 'Write TSX with backticks via files map',
        files: [{path: 'src/Snippet.tsx', content: tsxBody}],
        code: `
          const written = await fs.read("src/Snippet.tsx");
          return {len: written.length, hasCmd: written.includes("werk logs --id")};
        `,
      },
    ],
  });

  const res = outputs.get('raw_files');
  assert.ok(
    res?.ok,
    `expected files map write to succeed, got: ${res?.output}`,
  );
  assert.equal(
    readFileSync(path.join(dir, 'src/Snippet.tsx'), 'utf8'),
    tsxBody,
  );
});

// ---------------------------------------------------------------------------
// 8. fs.edit mismatch nearest-match context (Finding #8: 51 failedEdits)
// ---------------------------------------------------------------------------
test('E2E #8: fs.edit mismatch returns nearest matching lines so recovery needs no extra read', async t => {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  writeFileSync(
    path.join(dir, 'quota.ts'),
    [
      'export function makeQuota(id: string) {',
      '\treturn {',
      '\t\tid,',
      '\t\tlimit: 50,',
      '\t};',
      '}',
    ].join('\n'),
  );

  const {outputs} = await runScriptTurn({
    dir,
    sandbox,
    scripts: [
      {
        id: 'edit_miss',
        title: 'Attempt edit with wrong spaces instead of tabs',
        code: `
          return await fs.edit(
            "quota.ts",
            "  return {\\n    id,\\n    limit: 50,\\n  };",
            "  return {\\n    id,\\n    limit: 120,\\n  };",
          );
        `,
      },
    ],
  });

  const res = outputs.get('edit_miss');
  assert.ok(res?.ok);
  const parsed = JSON.parse(res!.output);
  assert.equal(parsed.result.ok, false);
  assert.match(
    String(parsed.result.error ?? ''),
    /limit: 50/,
    `expected mismatch error to include nearest matching snippet, got: ${parsed.result.error}`,
  );
});

// ---------------------------------------------------------------------------
// 9. Existing invariants: multi-turn state reuse & partial batchEdit reporting
// ---------------------------------------------------------------------------
test('E2E #9: persistent state survives across turns and fs.batchEdit reports partial failures cleanly', async t => {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n');
  writeFileSync(path.join(dir, 'b.ts'), 'export const b = 2;\n');

  let mcpCalls = 0;
  const ns: ToolNamespace = {
    name: 'demo',
    summary: 'Demo',
    tools: {
      list: toolFromDef({
        description: 'List rows',
        readOnly: true,
        schema: z.object({}),
        async run() {
          mcpCalls++;

          return ok(JSON.stringify({rows: [10, 20, 30]}), 'listed');
        },
      }),
    },
  };

  const {outputs} = await runScriptTurn({
    dir,
    sandbox,
    namespaces: [ns],
    scripts: [
      {
        id: 'turn1_fetch',
        title: 'Fetch once into state and test batchEdit',
        code: `
          const data = await call("demo", "list", {});
          state.rows = data.rows;
          const batch = await fs.batchEdit([
            {path: "a.ts", edits: [{old_string: "a = 1", new_string: "a = 10"}]},
            {path: "b.ts", edits: [{old_string: "NO_MATCH", new_string: "b = 20"}]},
          ]);
          return {sum: state.rows.reduce((x, y) => x + y, 0), batch};
        `,
      },
      {
        id: 'turn2_reuse',
        title: 'Reuse state without re-calling MCP',
        code: `return {count: state.rows.length, max: Math.max(...state.rows)};`,
      },
    ],
  });

  assert.equal(mcpCalls, 1);
  const r1 = JSON.parse(outputs.get('turn1_fetch')!.output);
  assert.equal(r1.result.sum, 60);
  assert.equal(r1.result.batch.applied.length, 1);
  assert.equal(r1.result.batch.failed.length, 1);
  assert.equal(
    readFileSync(path.join(dir, 'a.ts'), 'utf8'),
    'export const a = 10;\n',
  );

  const r2 = JSON.parse(outputs.get('turn2_reuse')!.output);
  assert.deepEqual(r2.result, {count: 3, max: 30});
});
