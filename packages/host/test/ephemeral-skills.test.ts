import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';

import {simulateReadableStream} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {sessionTools} from '../src/composition/tools.ts';
import {createHost} from '../src/index.ts';
import {testEnv} from './host-env.ts';

const tempDirs: string[] = [];

after(() => {
  for (const d of tempDirs) rmSync(d, {recursive: true, force: true});
});

for (const reviewProfile of [false, true]) {
  test(
    'ephemeral sessions keep built-in skills (review profile: ' +
      reviewProfile +
      ')',
    async t => {
      const dir = mkdtempSync(join(tmpdir(), 'loop-ephemeral-skills-'));
      tempDirs.push(dir);

      const appSkillsDir = join(dir, 'app-skills');
      const projectDir = join(dir, 'project');
      mkdirSync(join(appSkillsDir, 'canvas'), {recursive: true});
      mkdirSync(join(appSkillsDir, 'prototype'), {recursive: true});
      mkdirSync(projectDir, {recursive: true});

      writeFileSync(
        join(appSkillsDir, 'canvas', 'SKILL.md'),
        '---\nname: canvas\ndescription: Draw diagrams.\n---\n\nCanvas body.\n',
      );

      writeFileSync(
        join(appSkillsDir, 'prototype', 'SKILL.md'),
        '---\nname: prototype\ndescription: Build prototypes.\n---\n\nPrototype body.\n',
      );

      const host = await createHost({
        env: {
          ...testEnv(join(dir, 'data')),
          ephemeral: true,
          reviewProfile,
          appTools: false,
          globalSkills: false,
          appSkillsDir,
          mcp: 'disabled',
        },
        loadCatalog: false,
      });

      try {
        const ctx = host.context;
        const credentialId = ctx.settings.addCredential(
          {
            name: 'Test',
            providerId: 'custom',
            adapter: 'anthropic',
            baseURL: 'https://provider.test/v1',
            apiKey: 'test-key',
          },
          [],
        );

        ctx.settings.addModels(
          [
            {
              kind: 'custom',
              name: 'Test',
              modelId: 'test-model',
              credentialId,
              contextWindow: 8000,
              reasoning: [],
            },
          ],
          {},
        );

        const project = ctx.store.createWorkspace({
          name: 'Ephemeral',
          sources: [{kind: 'folder', path: projectDir}],
        });

        const thread = ctx.store.createThread(project.id, 'check');

        const extra = await sessionTools(ctx)(project.id, thread.id);
        const skillText =
          extra.sections?.find(s => s.slot === 'skills')?.context ?? '';

        assert.match(skillText, /\bcanvas\b/);
        assert.match(skillText, /\bprototype\b/);
        assert.ok(extra.tools.run_script);

        for (const name of ['read_file', 'search', 'list_files']) {
          assert.equal(Object.hasOwn(extra.tools, name), !reviewProfile, name);
        }

        if (!reviewProfile) {
          const model = new MockLanguageModelV4({
            doStream: async () => ({
              stream: simulateReadableStream({
                chunks: [
                  {type: 'text-start', id: 'answer'},
                  {type: 'text-delta', id: 'answer', delta: 'Done'},
                  {type: 'text-end', id: 'answer'},
                  {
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
                  },
                ],
              }),
            }),
          });

          const runtime = ctx.runtime.bind(ctx);
          t.mock.method(
            ctx,
            'runtime',
            (...args: Parameters<typeof runtime>) => ({
              ...runtime(...args),
              model,
              memoryModel: undefined,
            }),
          );

          const session = await ctx.threads.session(thread.id);
          await session.handle({type: 'session.message', text: 'My work'});
          await session.handle({
            type: 'session.message',
            text: 'Bot work',
            intent: {kind: 'task', fromId: 'bot', fromName: 'Bot'},
          });

          await session.handle({
            type: 'session.message',
            text: 'My work again',
          });

          assert.deepEqual(
            model.doStreamCalls
              .filter(call =>
                call.tools?.some(tool => tool.name === 'run_script'),
              )
              .map(call => call.tools?.some(tool => tool.name === 'read_file')),
            [true, false, true],
          );
        }

        const bot = ctx.bots.save(null, {
          name: 'Notes',
          job: 'Read notes.',
          mcpServers: [],
          access: {},
          policy: 'read-only',
          routines: [],
        });

        const botTools = await sessionTools(ctx)(bot.workspaceId, bot.threadId);
        assert.ok(botTools.tools.run_script);

        for (const name of ['read_file', 'search', 'list_files']) {
          assert.equal(Object.hasOwn(botTools.tools, name), false, name);
        }
      } finally {
        await host.dispose();
      }
    },
  );
}
