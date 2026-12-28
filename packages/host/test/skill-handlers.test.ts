import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, describe, it} from 'node:test';

import type {RemoteSkillSummary} from '@n8n-werk/core';

import {skillHandlers} from '../src/handlers/skill-handlers';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'skill-handlers-test-'));
  tempDirs.push(dir);

  return dir;
}

function writeSkill(dir: string, name: string, description: string): void {
  const skillDir = path.join(dir, name);
  mkdirSync(skillDir, {recursive: true});
  writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\nBody for ${name}.\n`,
    'utf8',
  );
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, {recursive: true, force: true});
  }
});

function makeDeps(opts: {
  homeDir: string;
  projectDir?: string;
  remoteSkills?: RemoteSkillSummary[];
  threadMcpServers?: Record<string, string[] | undefined>;
}) {
  const remoteSkills = opts.remoteSkills ?? [];

  return {
    cloud: {available: false, place: async () => undefined},
    env: {homeDir: opts.homeDir, appSkillsDir: undefined},
    learnedFor: () => undefined,
    mcp: {
      skillsForSession(only?: readonly string[]) {
        const filtered = only
          ? remoteSkills.filter(s => only.includes(s.server))
          : remoteSkills;

        return {
          listCached: () => filtered,
          list: async () => filtered,
          load: async () => ({notFound: true as const}),
          readFile: async () => ({notFound: true as const}),
        };
      },
    },
    projectAt: (id: string) =>
      opts.projectDir ? {id, dirs: [opts.projectDir]} : undefined,
    settings: {featureFlag: () => false},
    skillSources: {extraRoots: async () => []},
    store: {
      thread: (id: string) =>
        id in (opts.threadMcpServers ?? {})
          ? {mcpServers: opts.threadMcpServers?.[id]}
          : undefined,
    },
  } as unknown as Parameters<typeof skillHandlers>[0];
}

describe('skillHandlers with MCP skills', () => {
  it('includes cached MCP server skills alongside local skills', async () => {
    const home = makeTempDir();
    const project = makeTempDir();
    writeSkill(path.join(project, '.agents', 'skills'), 'local-skill', 'Local');

    const handlers = skillHandlers(
      makeDeps({
        homeDir: home,
        projectDir: project,
        remoteSkills: [
          {
            name: 'skills:acceptance-test',
            description: 'Run acceptance tests.',
            server: 'skills',
            uri: 'skill://skills/acceptance-test',
            label: ' (from skills)',
          },
        ],
      }),
    );

    const view = await handlers.skills({workspaceId: 'p1'});
    assert.deepEqual(
      view.skills.map(s => ({
        name: s.name,
        scope: s.scope,
        location: s.location,
        file: s.file,
      })),
      [
        {
          name: 'local-skill',
          scope: 'workspace',
          location: path.join('.agents', 'skills'),
          file: path.join(
            project,
            '.agents',
            'skills',
            'local-skill',
            'SKILL.md',
          ),
        },
        {
          name: 'skills:acceptance-test',
          scope: 'mcp',
          location: 'MCP · skills',
          file: 'skill://skills/acceptance-test',
        },
      ],
    );
  });

  it('prefers local skills on an exact name clash and scopes MCP skills to thread mcpServers', async () => {
    const home = makeTempDir();
    const project = makeTempDir();
    writeSkill(path.join(project, '.agents', 'skills'), 'clash', 'Local wins');

    const handlers = skillHandlers(
      makeDeps({
        homeDir: home,
        projectDir: project,
        remoteSkills: [
          {
            name: 'clash',
            description: 'Remote loses',
            server: 'alpha',
            uri: 'skill://alpha/clash',
            label: ' (from alpha)',
          },
          {
            name: 'alpha:one',
            description: 'Alpha skill',
            server: 'alpha',
            uri: 'skill://alpha/one',
            label: ' (from alpha)',
          },
          {
            name: 'beta:two',
            description: 'Beta skill',
            server: 'beta',
            uri: 'skill://beta/two',
            label: ' (from beta)',
          },
        ],
        threadMcpServers: {
          'bot-thread': ['alpha'],
        },
      }),
    );

    const view = await handlers.skills({
      workspaceId: 'p1',
      threadId: 'bot-thread',
    });

    assert.deepEqual(
      view.skills.map(s => [s.name, s.scope]),
      [
        ['clash', 'workspace'],
        ['alpha:one', 'mcp'],
      ],
    );
  });

  it('rejects openSkill for MCP skills', async () => {
    const home = makeTempDir();
    const handlers = skillHandlers(
      makeDeps({
        homeDir: home,
        remoteSkills: [
          {
            name: 'skills:review',
            description: 'Review PRs',
            server: 'skills',
            uri: 'skill://skills/review',
            label: ' (from skills)',
          },
        ],
      }),
    );

    await assert.rejects(async () => {
      await handlers.openSkill({
        file: 'skill://skills/review',
        action: 'open',
      });
    }, /MCP skills do not have a local file/);
  });
});
