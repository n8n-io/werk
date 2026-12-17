import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {LanguageModelV4StreamPart} from '@ai-sdk/provider';
import {LocalSandbox} from '@n8n-loop/sandbox';
import {type ModelMessage, simulateReadableStream} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {
  type ExtraTools,
  modelHarnessFor,
  REVIEW_PROFILE,
  Session,
} from '../../src/index.ts';
import {catalogContext} from '../../src/intelligence/context/catalog.ts';
import {
  buildContext,
  renderContext,
  renderReminder,
  renderWorkspace,
  stateOf,
} from '../../src/intelligence/context/context-block.ts';
import {promptSizes} from '../../src/intelligence/context/context-breakdown.ts';
import {
  buildSystemPrompt,
  type PromptSection,
} from '../../src/intelligence/context/system-prompt.ts';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'rokura-prompt-'));
const sandboxIn = (dir: string) =>
  new LocalSandbox({root: dir, isolation: 'none'});

test('a reload keeps the same catalog preview when two names have the same numeric value', () => {
  const names = Array.from({length: 24}, (_, i) => 'a' + i);
  const preview = (last: string[]) =>
    catalogContext([
      {
        name: 'service',
        tools: Object.fromEntries([...names, ...last].map(name => [name, {}])),
      },
    ]);

  const before = preview(['t1', 't01']);
  assert.equal(preview(['t01', 't1']), before);
  assert.match(before, /t01, … \+1 more/);
});

test('running jobs stay after the shared workspace instructions', () => {
  const {text, prefixChars} = renderWorkspace([
    {title: 'Project instructions', body: 'Use the project tools.'},
    {title: 'Background commands', body: 'Job 42'},
  ]);

  assert.match(text.slice(0, prefixChars), /Use the project tools\.$/);
  assert.match(text.slice(prefixChars), /# Background commands\nJob 42/);
});

test('the system prompt holds fixed guidance in a fixed order, and nothing about the project', () => {
  const prompt = buildSystemPrompt(
    [
      {slot: 'app', title: "n8n Loop's own setup", body: 'app'},
      {slot: 'mcp', title: 'MCP servers', context: '- fx: connected'},
      {slot: 'bot', title: 'Bots', body: 'bots'},
      {
        slot: 'skills',
        title: 'Skills',
        body: 'skills',
        context: '- deploy: Ships it.',
      },
    ],
    undefined,
    {catalog: true},
  );

  const headings = prompt.split('\n').filter(l => l.startsWith('# '));
  assert.deepEqual(headings, [
    '# How to work',
    '# Working on code',
    '# Acting in outside services',
    '# Your reply',
    '# Context',
    '# Tool catalog',
    '# Skills',
    '# Bots',
    "# n8n Loop's own setup",
  ]);

  assert.doesNotMatch(
    prompt,
    /deploy|fx: connected|Workspace root|Today's date/,
  );
});

test("the system prompt leaves how to call a tool to the tool's own description", () => {
  const prompt = buildSystemPrompt(undefined, undefined, {catalog: true});

  // Each of these is said by a built-in tool's description, which the model always has.
  assert.doesNotMatch(
    prompt,
    /multi_edit|write_file|command_output|command_stop|nohup|sed -i|pkill/,
  );

  // A subagent's role has no sections for kinds of work it doesn't do.
  const sub = buildSystemPrompt([], {intro: 'Sub.', howToWork: '- Read.'});
  assert.doesNotMatch(sub, /Working on code|outside services|Your reply/);
});

test("a section's habit joins How to work after the first bullet, only while its section is there", () => {
  const habits = (prompt: string) =>
    prompt.split('# How to work\n')[1]!.split('\n\n')[0]!.split('\n');

  const plain = habits(buildSystemPrompt());
  const withAgents = habits(
    buildSystemPrompt([
      {slot: 'agents', title: 'Subagents', body: 'b', howToWork: 'Delegate.'},
    ]),
  );

  assert.deepEqual(withAgents, [plain[0], '- Delegate.', ...plain.slice(1)]);
  assert.ok(!plain.includes('- Delegate.'));
});

test("the context gives the environment, git status, sections' facts and instructions; snapshots only when asked", async () => {
  const dir = tmp();
  execFileSync('git', ['init', '-q', '-b', 'main'], {cwd: dir});
  writeFileSync(path.join(dir, 'new.txt'), 'hi');
  writeFileSync(path.join(dir, 'AGENTS.md'), 'Use tabs.');
  const sections: PromptSection[] = [
    {slot: 'skills', title: 'Skills', body: 'guidance', context: '- deploy'},
  ];

  const inputs = {
    sandbox: sandboxIn(dir),
    policy: 'ask' as const,
    sections,
    namespaces: [],
  };

  const full = await buildContext(inputs, {snapshots: true});
  assert.deepEqual(
    full.map(s => s.title),
    [
      'Environment',
      'Top-level entries',
      'Git status',
      'Skills',
      'Tool catalog',
      'Project instructions',
    ],
  );

  const text = renderContext(full);
  assert.match(text, /^<context>\n# Environment\n- Workspace root: /);
  assert.match(text, new RegExp(`Today's date: .*${new Date().getFullYear()}`));
  assert.match(
    text,
    /Branch: No commits yet on main\n\?\? AGENTS\.md\n\?\? new\.txt/,
  );

  assert.match(
    text,
    /# Project instructions\n.*they win\.\n## AGENTS\.md\nUse tabs\./,
  );

  const later = await buildContext(inputs, {snapshots: false});
  assert.deepEqual(
    later.map(s => s.title),
    ['Environment', 'Skills', 'Tool catalog', 'Project instructions'],
  );

  // Nothing tracked changed, so there's nothing to remind of; snapshots never come back.
  assert.equal(renderReminder(stateOf(full), later), undefined);

  // The instructions count as rules, the skills list as skills; the rest of the context as system.
  const sizes = promptSizes('system', full);
  assert.equal(
    sizes.rules,
    `# Project instructions\n${full.at(-1)!.body}\n\n`.length,
  );

  assert.ok(
    sizes.skills > 0 && sizes.mcp > 0 && sizes.system > 'system'.length,
  );

  assert.equal(
    sizes.inMessages,
    sizes.system - 'system'.length + sizes.rules + sizes.skills + sizes.mcp,
  );
});

test("outside a git repository there's no git status", async () => {
  const sections = await buildContext(
    {sandbox: sandboxIn(tmp()), policy: 'ask'},
    {snapshots: true},
  );

  assert.ok(!sections.some(s => s.title === 'Git status'));
});

const usage = {
  inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 5, text: 5, reasoning: 0},
};

const reply = (text: string) => ({
  stream: simulateReadableStream<LanguageModelV4StreamPart>({
    chunks: [
      {type: 'text-start', id: 't'},
      {type: 'text-delta', id: 't', delta: text},
      {type: 'text-end', id: 't'},
      {type: 'finish', usage, finishReason: {unified: 'stop', raw: 'end_turn'}},
    ],
  }),
});

const userTexts = (m: ModelMessage | undefined) =>
  m?.role === 'user' && Array.isArray(m.content)
    ? m.content.flatMap(p => (p.type === 'text' ? [p.text] : []))
    : [];

test('independent review runs mark and route the same rules before checkout and task data', async t => {
  const model = new MockLanguageModelV4({doStream: [reply('ok'), reply('ok')]});
  const modelHarness = modelHarnessFor({
    adapter: 'openai',
    providerId: 'openai',
    modelId: 'gpt-5.6',
  });

  for (const task of ['finder', 'verifier']) {
    const dir = tmp();
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    writeFileSync(path.join(dir, 'AGENTS.md'), 'shared rule');
    writeFileSync(path.join(dir, task), '');
    const session = new Session({
      model,
      modelHarness,
      sandbox: sandboxIn(dir),
      policy: 'read-only',
      reviewProfile: REVIEW_PROFILE,
      onEvent: () => {},
    });

    await session.run(task);
  }

  const [first, second] = model.doStreamCalls.map(call => {
    const user = call.prompt.find(m => m.role === 'user');
    const prefix = user?.content[0];
    assert.ok(prefix?.type === 'text' && prefix.text.includes('shared rule'));
    assert.ok(prefix.providerOptions?.openai?.promptCacheBreakpoint);
    const key = call.providerOptions?.openai?.promptCacheKey;
    assert.ok(key);

    return {prefix, key};
  });

  assert.ok(first && second);
  assert.deepEqual(first, second);
});

test('a session gives the context once, then only reminders of what changed, with the same system prompt throughout', async () => {
  const dir = tmp();
  let skills = '- deploy: Ships it.';
  const load = async (): Promise<ExtraTools> => ({
    tools: {},
    sections: [
      {
        slot: 'skills',
        title: 'Skills',
        body: 'Skills guidance.',
        context: skills,
      },
    ],
  });

  const model = new MockLanguageModelV4({
    doStream: [reply('a'), reply('b'), reply('c'), reply('d')],
  });

  const opts = {
    model,
    sandbox: sandboxIn(dir),
    loadTools: load,
    onEvent: () => {},
  };

  const session = new Session(opts);

  await session.handle({type: 'session.message', text: 'first'});
  const [context, typed] = userTexts(session.history[0]);
  assert.match(context!, /^<context>\n# Environment/);
  assert.match(context!, /# Skills\n- deploy: Ships it\./);
  assert.match(context!, /# Tool catalog\nNo deferred tools are available\./);
  assert.equal(typed, 'first');

  // Nothing changed: the next message goes as typed.
  await session.handle({type: 'session.message', text: 'second'});
  assert.equal(session.history[2]?.content, 'second');

  // A skill was added and the tools reloaded: a reminder gives only the diff, not the unchanged items.
  skills = '- deploy: Ships it.\n- review: Reviews code.';
  session.reloadTools();
  await session.handle({type: 'session.message', text: 'third'});
  const [reminder, third] = userTexts(session.history[4]);
  assert.match(
    reminder!,
    /^<system_reminder>\n.*replaces what was said before\.\n\n# Skills \(changes only\)\n- added: review: Reviews code\.\n<\/system_reminder>$/,
  );

  assert.doesNotMatch(reminder!, /deploy|Environment|Top-level|Tool catalog/);
  assert.equal(third, 'third');

  // A session resumed from the saved history knows what was said, and doesn't say it again.
  const resumed = new Session({...opts, history: [...session.history]});
  await resumed.handle({type: 'session.message', text: 'fourth'});
  assert.equal(resumed.history.at(-2)?.content, 'fourth');

  const systems = model.doStreamCalls.map(c => JSON.stringify(c.prompt[0]));
  assert.equal(new Set(systems).size, 1);
  assert.doesNotMatch(systems[0]!, /deploy|Workspace root/);
});

test('renderReminder emits per-item diffs for bullet lists (added, updated, removed) and caps large tool catalog namespaces', async () => {
  const before = stateOf([
    {
      title: 'Skills',
      body: [
        '- build: Builds the app.',
        '- deploy: Ships it.',
        '- lint: Runs oxlint.',
        '- test: Runs unit tests.',
      ].join('\n'),
    },
  ]);

  const diff = renderReminder(before, [
    {
      title: 'Skills',
      body: [
        '- build: Builds the app.',
        '- deploy: Ships it.',
        '- lint: Runs oxlint and oxfmt.',
        '- review: Reviews diffs.',
      ].join('\n'),
    },
  ]);

  assert.match(diff ?? '', /# Skills \(changes only\)/);
  assert.match(diff ?? '', /- updated: lint: Runs oxlint and oxfmt\./);
  assert.match(diff ?? '', /- added: review: Reviews diffs\./);
  assert.match(diff ?? '', /- removed: test: Runs unit tests\./);
  assert.doesNotMatch(diff ?? '', /build|deploy/);

  // Tool catalog caps long namespaces with a truncation hint.
  const manyTools = Object.fromEntries(
    Array.from({length: 30}, (_, i) => [`tool_${i + 1}`, {}]),
  );

  const sections = await buildContext(
    {
      sandbox: sandboxIn(tmp()),
      policy: 'ask',
      namespaces: [{name: 'linear', summary: 'MCP server', tools: manyTools}],
    },
    {snapshots: false},
  );

  const catalog = sections.find(s => s.title === 'Tool catalog')?.body ?? '';
  assert.match(catalog, /tool_1, .*tool_25, … \+5 more; use find_tools/);
  assert.doesNotMatch(catalog, /tool_26/);
});

test('catalogContext expands small inline object shapes in compact signatures', () => {
  const out = catalogContext(
    [
      {
        name: 'display',
        tools: {
          show_page: {
            spec: {
              jsonSchema: {
                type: 'object',
                required: ['title'],
                properties: {
                  title: {type: 'string'},
                  pages: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['file', 'label'],
                      properties: {
                        file: {type: 'string'},
                        label: {type: 'string'},
                        width: {type: 'integer'},
                      },
                    },
                  },
                  big: {
                    type: 'object',
                    properties: {
                      a: {type: 'string'},
                      b: {type: 'string'},
                      c: {type: 'string'},
                      d: {type: 'string'},
                      e: {type: 'string'},
                      f: {type: 'string'},
                    },
                  },
                },
              },
            },
          },
        },
      },
    ],
    true,
  );

  assert.ok(
    out.includes(
      'show_page(title: string, pages?: {file: string, label: string, width?: integer}[], big?: object)',
    ),
  );

  assert.match(out, /still call find_tools when parameters are truncated/);
});
