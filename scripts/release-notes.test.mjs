import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {git} from './prepare-release.mjs';
import {repository} from './release-github.mjs';
import {
  collectCommitContext,
  defaultModel,
  generateReleaseNotes,
  sanitizeGeneratedNotes,
} from './release-notes.mjs';

function tempRepo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'werk-notes-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const run = (...args) => git(cwd, ...args).trim();
  run('init', '-q', '--initial-branch=main');
  run('config', 'user.email', 'release-test@example.com');
  run('config', 'user.name', 'Test');

  const commit = message => {
    run('add', '.');
    run(
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '--no-gpg-sign',
      '-qm',
      message,
    );

    return run('rev-parse', 'HEAD');
  };

  mkdirSync(join(cwd, 'apps/desktop'), {recursive: true});
  writeFileSync(
    join(cwd, 'apps/desktop/package.json'),
    JSON.stringify({name: '@n8n-werk/desktop', version: '0.1.93'}) + '\n',
  );

  const base = commit('initial');

  return {cwd, base, commit};
}

test('collectCommitContext gathers PR bodies, strips details blocks, and falls back to diffstat', async t => {
  const {cwd, base, commit} = tempRepo(t);
  writeFileSync(join(cwd, 'apps/desktop/peek.ts'), 'export const peek = 1;\n');
  commit('feat(desktop): show peek card for threads (#353)');
  writeFileSync(join(cwd, 'apps/desktop/fix.ts'), 'export const fix = 1;\n');
  const head = commit('straddlers');

  const api = {
    async get(path) {
      if (path === '/pulls/353') {
        return {
          title: 'Show peek card for thread prompts',
          body: [
            '## Problem',
            'Long opening prompts took over the screen.',
            '<!-- hidden comment -->',
            '![screenshot](https://example.com/img.png)',
            '<details><summary>Technical details</summary>internal stuff</details>',
          ].join('\n'),
        };
      }

      throw new Error(`unexpected ${path}`);
    },
  };

  const commits = await collectCommitContext(
    cwd,
    base,
    head,
    ['apps/desktop/'],
    api,
  );

  assert.equal(commits.length, 2);
  assert.equal(commits[0].subject, 'straddlers');
  assert.equal(commits[0].pr, null);
  assert.match(commits[0].stat, /apps\/desktop\/fix\.ts/);

  assert.equal(commits[1].prNumber, 353);
  assert.equal(commits[1].pr.title, 'Show peek card for thread prompts');
  assert.match(commits[1].pr.body, /Long opening prompts/);
  assert.doesNotMatch(
    commits[1].pr.body,
    /internal stuff|hidden comment|screenshot/,
  );

  assert.equal(commits[1].stat, '');
});

test('generateReleaseNotes calls gemini-4-neon, ignores thought parts, and appends compare link', async t => {
  const {cwd, base, commit} = tempRepo(t);
  writeFileSync(join(cwd, 'apps/desktop/update.ts'), 'export const a = 1;\n');
  const head = commit('feat(desktop): faster updates (#400)');

  let captured;

  const request = async (url, options) => {
    captured = {url, options, body: JSON.parse(options.body)};

    return {
      ok: true,
      async json() {
        return {
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {thought: true, text: 'internal reasoning'},
                  {
                    text: 'This release speeds up background updates.\n\n- **Faster updates**: Updates now download and verify more quickly.',
                  },
                ],
              },
            },
          ],
        };
      },
    };
  };

  const notes = await generateReleaseNotes({
    cwd,
    source: head,
    previous: {repository, tag: 'v0.1.93'},
    version: '0.1.94',
    base,
    paths: ['apps/desktop/'],
    api: {
      get: async () => ({
        title: 'Faster updates',
        body: 'Cuts download time in half.',
      }),
    },
    env: {GEMINI_API_KEY: 'test-key'},
    fallback: 'fallback notes',
    request,
    warn: () => {
      throw new Error('should not warn');
    },
  });

  assert.equal(
    captured.url,
    `https://generativelanguage.googleapis.com/v1beta/models/${defaultModel}:generateContent`,
  );

  assert.equal(captured.options.headers['x-goog-api-key'], 'test-key');
  assert.equal(captured.body.generationConfig.maxOutputTokens, undefined);
  assert.match(
    captured.body.contents[0].parts[0].text,
    /Cuts download time in half/,
  );

  assert.match(notes, /^This release speeds up background updates\./);
  assert.match(notes, /\*\*Faster updates\*\*/);
  assert.doesNotMatch(notes, /internal reasoning/);
  assert.match(
    notes,
    new RegExp(
      `\\[Full changelog\\]\\(https://github\\.com/${repository}/compare/v0\\.1\\.93\\.\\.\\.v0\\.1\\.94\\)$`,
    ),
  );
});

test('generateReleaseNotes honors WERK_RELEASE_NOTES_MODEL and falls back cleanly on missing key or errors', async t => {
  const {cwd, base, commit} = tempRepo(t);
  writeFileSync(join(cwd, 'apps/desktop/a.ts'), '1\n');
  const head = commit('fix: something');

  let called = false;
  const noKey = await generateReleaseNotes({
    cwd,
    source: head,
    previous: {repository, tag: 'v0.1.93'},
    version: '0.1.94',
    base,
    paths: ['apps/desktop/'],
    env: {},
    fallback: 'commit-list fallback',
    request: async () => {
      called = true;
      throw new Error('should not be called');
    },
  });

  assert.equal(noKey, 'commit-list fallback');
  assert.equal(called, false);

  const warnings = [];
  let requestedUrl = '';
  const failed = await generateReleaseNotes({
    cwd,
    source: head,
    previous: {repository, tag: 'v0.1.93'},
    version: '0.1.94',
    base,
    paths: ['apps/desktop/'],
    env: {
      GEMINI_API_KEY: 'test-key',
      WERK_RELEASE_NOTES_MODEL: 'gemini-custom',
    },
    fallback: 'commit-list fallback',
    request: async url => {
      requestedUrl = url;

      return {ok: false, status: 503, text: async () => 'overloaded'};
    },
    warn: msg => warnings.push(msg),
  });

  assert.equal(failed, 'commit-list fallback');
  assert.match(requestedUrl, /models\/gemini-custom:generateContent$/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /503/);
  assert.doesNotMatch(warnings[0], /test-key/);

  const empty = await generateReleaseNotes({
    cwd,
    source: head,
    previous: {repository, tag: 'v0.1.93'},
    version: '0.1.94',
    base,
    paths: ['apps/desktop/'],
    env: {GEMINI_API_KEY: 'test-key'},
    fallback: 'commit-list fallback',
    request: async () => ({
      ok: true,
      json: async () => ({
        candidates: [
          {
            finishReason: 'STOP',
            content: {parts: [{thought: true, text: 'only thought'}]},
          },
        ],
      }),
    }),
    warn: msg => warnings.push(msg),
  });

  assert.equal(empty, 'commit-list fallback');
  assert.equal(warnings.length, 2);

  const truncated = await generateReleaseNotes({
    cwd,
    source: head,
    previous: {repository, tag: 'v0.1.93'},
    version: '0.1.94',
    base,
    paths: ['apps/desktop/'],
    env: {GEMINI_API_KEY: 'test-key'},
    fallback: 'commit-list fallback',
    request: async () => ({
      ok: true,
      json: async () => ({
        candidates: [
          {
            finishReason: 'MAX_TOKENS',
            content: {parts: [{text: 'Truncated release notes...'}]},
          },
        ],
      }),
    }),
    warn: msg => warnings.push(msg),
  });

  assert.equal(truncated, 'commit-list fallback');
  assert.equal(warnings.length, 3);
  assert.match(warnings[2], /MAX_TOKENS/);
});

test('sanitizeGeneratedNotes strips unsafe markup, headings, comments, and mentions', () => {
  const raw = [
    '```markdown',
    '## Summary',
    'Thanks @alice for <b>helping</b>! ![pic](https://example.com/a.png) ![ref][img]',
    '<!-- werk-release {"fake":true} -->',
    '- **Fixed crash**: No more crashes on startup.',
    '```',
  ].join('\n');

  const clean = sanitizeGeneratedNotes(raw);
  assert.doesNotMatch(clean, /^## /m);
  assert.match(clean, /^### Summary/m);
  assert.doesNotMatch(clean, /@alice|<b>|<\/b>|!\[pic\]|!\[ref\]|werk-release/);
  assert.match(clean, /&#64;alice/);
  assert.match(clean, /- \*\*Fixed crash\*\*:/);
});

test('sanitizeGeneratedNotes preserves @ in code spans and fences while escaping mentions', () => {
  const raw = [
    '- Install with `npm install -g @n8n-werk/cli` (reported by @bob).',
    '- Run `npm install',
    '  @n8n-werk/cli` (thanks @alice for `the fix`).',
    '- Fixed stray `backtick in a bullet',
    '- Type \\\\`command` thanks @carol for `help` and \\`@dave\\`.',
    '- ```sh',
    '  npm install @n8n-werk/cli',
    '  ```',
    '- Thanks @erin for reporting.',
  ].join('\n');

  const clean = sanitizeGeneratedNotes(raw);
  assert.match(clean, /`npm install -g @n8n-werk\/cli`/);
  assert.match(clean, /`npm install\n  @n8n-werk\/cli`/);
  assert.match(clean, /  npm install @n8n-werk\/cli\n  ```/);
  assert.doesNotMatch(clean, /@alice|@bob|@carol|@dave|@erin/);
  assert.match(clean, /&#64;alice/);
  assert.match(clean, /&#64;bob/);
  assert.match(clean, /&#64;carol/);
  assert.match(clean, /&#64;dave/);
  assert.match(clean, /&#64;erin/);
});
