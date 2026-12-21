import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after, test} from 'node:test';
import {pathToFileURL} from 'node:url';

import {findSetups, liftSecrets} from '../src/import-sources.ts';
import {connectInMemory, createHost} from '../src/index.ts';
import {parseJsonc} from '../src/jsonc.ts';
import {testEnv} from './host-env.ts';

const dirs: string[] = [];
after(() => dirs.forEach(d => rmSync(d, {recursive: true, force: true})));

const SKILL = '---\nname: demo\ndescription: Does a demo.\n---\nSteps.\n';

/** A home folder with all four agents set up, as their real files look. */
function fakeHome(): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'loop-import-')));
  dirs.push(home);

  const write = (file: string, content: unknown) => {
    const full = join(home, file);
    mkdirSync(dirname(full), {recursive: true});
    writeFileSync(
      full,
      typeof content === 'string' ? content : JSON.stringify(content),
    );
  };

  const folder = (...parts: string[]) => {
    const dir = join(home, ...parts);
    mkdirSync(dir, {recursive: true});

    return dir;
  };

  const app = folder('Projects', 'app');
  const api = folder('Projects', 'api');
  const worktree = folder('.cursor', 'worktrees', 'app', 'x1');
  const dependency = folder('Projects', 'app', 'node_modules', 'left-pad');

  write('.claude.json', {
    mcpServers: {
      shared: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'shared-mcp'],
        env: {SHARED_API_KEY: 'claude-secret-value', LOG_LEVEL: 'debug'},
        disabled: true,
      },
    },
    projects: {[app]: {}, [join(home, 'Projects', 'gone')]: {}},
  });

  write('.claude/skills/demo/SKILL.md', SKILL);
  write('.claude/skills/broken/SKILL.md', 'No frontmatter here.');

  write(
    '.codex/config.toml',
    [
      '[mcp_servers.shared]',
      'command = "npx"',
      'args = ["-y", "shared-mcp"]',
      '',
      '[mcp_servers.remote]',
      'url = "http://127.0.0.1:9/mcp"',
      'bearer_token_env_var = "REMOTE_TOKEN"',
      'enabled = false',
      '',
      `[projects.${JSON.stringify(app)}]`,
      'trust_level = "trusted"',
      `[projects.${JSON.stringify(api)}]`,
      'trust_level = "trusted"',
    ].join('\n'),
  );

  write('.cursor/mcp.json', {
    mcpServers: {
      'My Tracer!': {
        url: 'http://127.0.0.1:9/tracer',
        headers: {Authorization: 'Bearer tracer-secret-value', 'X-Team': 'a'},
      },
      already: {url: 'http://127.0.0.1:9/already'},
      nothing: {note: 'neither a command nor a url'},
    },
  });

  write('.cursor/skills/demo/SKILL.md', SKILL);
  write('.cursor/skills/kept/SKILL.md', SKILL);
  write('.agents/skills/kept/SKILL.md', SKILL);

  const storage = 'Library/Application Support/Cursor/User/workspaceStorage';

  [app, api, worktree, dependency, home, join(home, 'Projects')].forEach(
    (dir, i) =>
      write(`${storage}/w${i}/workspace.json`, {
        folder: pathToFileURL(dir).href,
      }),
  );

  write(`${storage}/remote/workspace.json`, {
    folder: 'vscode-remote://ssh-remote/workspace',
  });

  write(
    '.config/opencode/opencode.jsonc',
    `{
      // opencode's own shape
      "mcp": {
        "local-one": {
          "type": "local",
          "command": ["bun", "x", "local-one"],
          "environment": {"ONE_TOKEN": "{env:ONE_TOKEN}"},
          "enabled": false,
        },
      },
    }`,
  );

  return home;
}

test('parseJsonc reads comments and trailing commas, and leaves strings alone', () => {
  assert.deepEqual(
    parseJsonc('{"a": "x // not a comment", /* b */ "c": [1, 2,], }'),
    {a: 'x // not a comment', c: [1, 2]},
  );
});

test('liftSecrets replaces secrets with placeholders and keeps plain values', () => {
  const lifted = liftSecrets('my-tracer', {
    url: 'https://example.com/mcp',
    headers: {Authorization: 'Bearer abc123', 'X-Team': 'platform'},
    env: {API_KEY: 'k-1', LOG_LEVEL: 'debug', OTHER_TOKEN: '${OTHER_TOKEN}'},
  });

  assert.deepEqual(lifted.config.headers, {
    Authorization: 'Bearer ${MY_TRACER_TOKEN}',
    'X-Team': 'platform',
  });

  assert.deepEqual(lifted.config.env, {
    API_KEY: '${API_KEY}',
    LOG_LEVEL: 'debug',
    OTHER_TOKEN: '${OTHER_TOKEN}',
  });

  assert.deepEqual(lifted.secrets, {MY_TRACER_TOKEN: 'abc123', API_KEY: 'k-1'});
});

test('findSetups lists what each agent has, once, without what is not a project', () => {
  const home = fakeHome();
  const found = findSetups(home, {servers: ['Already'], folders: []}, 'darwin');

  assert.deepEqual(
    found.apps.map(a => a.id),
    ['claude-code', 'codex', 'cursor', 'opencode'],
  );

  // One entry per name, from the first agent that has it; names n8n Werk can't use are rewritten. A server n8n Werk
  // has under the same name, whatever its case, is listed as existing.
  assert.deepEqual(
    found.servers.map(s => [s.name, s.from, s.existing]),
    [
      ['already', ['cursor'], true],
      ['local-one', ['opencode'], false],
      ['My-Tracer', ['cursor'], false],
      ['remote', ['codex'], false],
      ['shared', ['claude-code', 'codex'], false],
    ],
  );

  const server = (name: string) =>
    found.servers.find(s => s.name === name)!.config;

  assert.deepEqual(server('shared'), {
    command: 'npx',
    args: ['-y', 'shared-mcp'],
    env: {SHARED_API_KEY: 'claude-secret-value', LOG_LEVEL: 'debug'},
    disabled: true,
  });

  assert.deepEqual(server('remote'), {
    url: 'http://127.0.0.1:9/mcp',
    headers: {Authorization: 'Bearer ${REMOTE_TOKEN}'},
    disabled: true,
  });

  assert.deepEqual(server('local-one'), {
    command: 'bun',
    args: ['x', 'local-one'],
    env: {ONE_TOKEN: '${ONE_TOKEN}'},
    disabled: true,
  });

  // Not the worktree, the dependency, the home folder, the folder holding the others, or the one that is gone.
  assert.deepEqual(
    found.projects.map(p => [p.path, p.from]),
    [
      [join(home, 'Projects', 'app'), ['claude-code', 'codex', 'cursor']],
      [join(home, 'Projects', 'api'), ['codex', 'cursor']],
    ],
  );

  // `kept` is already in ~/.agents/skills; `broken` isn't a skill.
  assert.deepEqual(
    found.skills.map(s => [s.name, s.from, s.existing]),
    [
      ['demo', ['claude-code', 'cursor'], false],
      ['kept', ['cursor'], true],
    ],
  );

  const api = join(home, 'Projects', 'api');
  assert.deepEqual(
    findSetups(home, {servers: [], folders: [api]}, 'darwin').projects.map(
      p => [p.path, p.existing],
    ),
    [
      [join(home, 'Projects', 'app'), false],
      [api, true],
    ],
  );
});

test('findSetups finds nothing in a home folder without the agents', () => {
  const home = mkdtempSync(join(tmpdir(), 'loop-import-empty-'));
  dirs.push(home);

  assert.deepEqual(findSetups(home), {
    apps: [],
    servers: [],
    projects: [],
    skills: [],
  });
});

test('findSetups reads opencode projects from SQLite databases and legacy storage', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'loop-import-oc-')));
  dirs.push(home);

  const folder = (...parts: string[]) => {
    const dir = join(home, ...parts);
    mkdirSync(dir, {recursive: true});

    return dir;
  };

  const active = folder('Projects', 'active');
  const archived = folder('Projects', 'archived');
  const beta = folder('Projects', 'beta');
  const legacy = folder('Projects', 'legacy');
  const configDir = folder('.config', 'opencode');
  const dataDir = folder('.local', 'share', 'opencode');

  // Primary SQLite database with `time_archived`.
  const db = new DatabaseSync(join(dataDir, 'opencode.db'));
  db.exec(
    'CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, time_archived INTEGER)',
  );

  const insert = db.prepare(
    'INSERT INTO project (id, worktree, time_archived) VALUES (?, ?, ?)',
  );

  insert.run('p1', active, null);
  insert.run('p2', archived, 1700000000);
  insert.run('p3', home, null);
  insert.run('p4', configDir, null);
  insert.run('p5', join(home, 'Projects', 'missing'), null);
  db.close();

  // Channel database with an older schema (no `time_archived` column).
  const betaDb = new DatabaseSync(join(dataDir, 'opencode-beta.db'));
  betaDb.exec(
    'CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL)',
  );

  betaDb
    .prepare('INSERT INTO project (id, worktree) VALUES (?, ?)')
    .run('b1', beta);

  betaDb.close();

  // Corrupt database is skipped without breaking the scan.
  writeFileSync(join(dataDir, 'opencode-broken.db'), 'not a sqlite file');

  // Legacy JSON storage from older opencode versions.
  const legacyDir = folder('.local', 'share', 'opencode', 'storage', 'project');
  writeFileSync(
    join(legacyDir, 'legacy.json'),
    JSON.stringify({id: 'l1', worktree: legacy}),
  );

  writeFileSync(
    join(legacyDir, 'global.json'),
    JSON.stringify({id: 'global', worktree: '/'}),
  );

  const found = findSetups(home);

  assert.deepEqual(
    found.apps.map(a => a.id),
    ['opencode'],
  );

  assert.deepEqual(
    found.projects.map(p => [p.path, p.from]),
    [
      [active, ['opencode']],
      [beta, ['opencode']],
      [legacy, ['opencode']],
    ],
  );
});

test('runImport brings over the chosen items, and a second scan lists them as existing and leaves them alone', async () => {
  const home = fakeHome();
  const loopHome = join(home, '.n8n-loop');
  const before = process.env.N8N_LOOP_HOME;
  process.env.N8N_LOOP_HOME = loopHome;

  const host = await createHost({
    env: {...testEnv(join(home, 'data')), homeDir: home},
    loadCatalog: false,
  });

  const client = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
  );

  try {
    const scan = await client.invoke('scanImports');
    assert.deepEqual(
      scan.connections.map(c => c.id),
      ['already', 'local-one', 'My-Tracer', 'remote', 'shared'],
    );

    // Secrets never reach the client.
    assert.doesNotMatch(JSON.stringify(scan), /secret-value/);

    const app = join(home, 'Projects', 'app');
    const result = await client.invoke('runImport', {
      connections: ['My-Tracer', 'shared', 'not-in-the-scan'],
      projects: [app],
      skills: ['demo'],
    });

    assert.deepEqual(result, {
      connections: 2,
      projects: 1,
      skills: 1,
      problems: [],
    });

    const savedText =
      await host.context.storage.documents.read('mcp/servers.json');

    assert.ok(
      savedText,
      'imported MCP servers should be saved in storage.documents',
    );

    const saved = JSON.parse(savedText);
    assert.equal(existsSync(join(loopHome, 'mcp.json')), false);
    assert.deepEqual(saved.mcpServers['My-Tracer'], {
      url: 'http://127.0.0.1:9/tracer',
      headers: {Authorization: 'Bearer ${MY_TRACER_TOKEN}', 'X-Team': 'a'},
    });

    assert.equal(
      saved.mcpServers.shared.env.SHARED_API_KEY,
      '${SHARED_API_KEY}',
    );

    assert.doesNotMatch(JSON.stringify(saved), /secret-value/);

    const secrets = host.context.settings.mcpSecrets;
    assert.equal(secrets.get('MY_TRACER_TOKEN'), 'tracer-secret-value');
    assert.equal(secrets.get('SHARED_API_KEY'), 'claude-secret-value');

    const workspace = await client.invoke('getWorkspace');
    const project = workspace.projects.find(p => p.name === 'app');
    assert.equal(project?.sources[0]?.kind, 'folder');
    // An imported project gets an icon of its own rather than the default.
    assert.ok(project?.icon && project.icon.glyph !== 'stack');

    // Setup makes the Personal project after the import; it still comes first.
    await client.invoke('createPersonalProject');
    assert.deepEqual(
      (await client.invoke('getWorkspace')).projects.map(p => p.name),
      ['Personal', 'app'],
    );

    assert.ok(existsSync(join(home, '.agents', 'skills', 'demo', 'SKILL.md')));

    const again = await client.invoke('scanImports');
    const existing = (items: typeof again.connections) =>
      items.filter(i => i.existing).map(i => i.name);

    assert.equal(again.connections.length, 5);
    assert.deepEqual(existing(again.connections), ['My-Tracer', 'shared']);
    assert.deepEqual(existing(again.projects), ['app']);
    assert.equal(again.projects.length, 2);
    assert.deepEqual(existing(again.skills), ['demo', 'kept']);

    // Asking for what is already here does nothing, and isn't a problem.
    assert.deepEqual(
      await client.invoke('runImport', {
        connections: ['My-Tracer', 'shared'],
        projects: [app],
        skills: ['demo', 'kept'],
      }),
      {connections: 0, projects: 0, skills: 0, problems: []},
    );
  } finally {
    client.close();
    await host.dispose(100);
    if (before === undefined) delete process.env.N8N_LOOP_HOME;
    else process.env.N8N_LOOP_HOME = before;
  }
});

test('findSetups collapses linked worktrees and repo subdirectories into their main repo root', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'loop-import-git-')));
  dirs.push(home);

  const mkdir = (...parts: string[]) => {
    const dir = join(home, ...parts);
    mkdirSync(dir, {recursive: true});

    return dir;
  };

  // Main repo A with two linked worktrees (one in a visible Orca-like folder, one in a dot-folder).
  const repoA = mkdir('Projects', 'repo-a');
  const repoAGit = mkdir('Projects', 'repo-a', '.git');
  const wt1Git = mkdir('Projects', 'repo-a', '.git', 'worktrees', 'feat-1');
  const wt2Git = mkdir('Projects', 'repo-a', '.git', 'worktrees', 'feat-2');
  writeFileSync(join(wt1Git, 'commondir'), '../..\n');
  writeFileSync(join(wt2Git, 'commondir'), '../..\n');

  const orcaWt1 = mkdir('Orca', 'worktrees', 'repo-a-feat-1');
  writeFileSync(join(orcaWt1, '.git'), `gitdir: ${wt1Git}\n`);
  const dotWt2 = mkdir('.claude', 'worktrees', 'repo-a-feat-2');
  writeFileSync(join(dotWt2, '.git'), `gitdir: ${wt2Git}\n`);

  // Main repo B: user only ever opened its worktree, never the main checkout directly.
  const repoB = mkdir('Projects', 'repo-b');
  mkdir('Projects', 'repo-b', '.git');
  const wtBGit = mkdir('Projects', 'repo-b', '.git', 'worktrees', 'bugfix');
  writeFileSync(join(wtBGit, 'commondir'), '../..\n');
  const orcaWtB = mkdir('Orca', 'worktrees', 'repo-b-bugfix');
  writeFileSync(join(orcaWtB, '.git'), `gitdir: ${wtBGit}\n`);

  // Monorepo C with subdirectories and a submodule (no commondir).
  const repoC = mkdir('Projects', 'monorepo');
  mkdir('Projects', 'monorepo', '.git');
  const pkgWeb = mkdir('Projects', 'monorepo', 'packages', 'web');
  const pkgApi = mkdir('Projects', 'monorepo', 'packages', 'api');
  const submodGit = mkdir('Projects', 'monorepo', '.git', 'modules', 'vendor');
  const submod = mkdir('Projects', 'monorepo', 'vendor');
  writeFileSync(join(submod, '.git'), `gitdir: ${submodGit}\n`);

  // Make repoA's main checkout look old, but its worktree index fresh.
  const sixtyDaysAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
  writeFileSync(join(repoAGit, 'index'), 'old');
  utimesSync(join(repoAGit, 'index'), sixtyDaysAgo, sixtyDaysAgo);
  utimesSync(repoA, sixtyDaysAgo, sixtyDaysAgo);
  writeFileSync(join(wt1Git, 'index'), 'fresh');

  // Stale repo D (90 days old) opened in two apps should still rank behind recent repos.
  const repoD = mkdir('Projects', 'stale-repo');
  const repoDGit = mkdir('Projects', 'stale-repo', '.git');
  const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  writeFileSync(join(repoDGit, 'index'), 'ancient');
  utimesSync(join(repoDGit, 'index'), ninetyDaysAgo, ninetyDaysAgo);
  utimesSync(repoD, ninetyDaysAgo, ninetyDaysAgo);

  writeFileSync(
    join(home, '.claude.json'),
    JSON.stringify({
      projects: {
        [orcaWt1]: {},
        [dotWt2]: {},
        [orcaWtB]: {},
        [pkgWeb]: {},
        [pkgApi]: {},
        [submod]: {},
        [repoD]: {},
      },
    }),
  );

  mkdir('.codex');
  writeFileSync(
    join(home, '.codex', 'config.toml'),
    [
      `[projects.${JSON.stringify(repoA)}]`,
      'trust_level = "trusted"',
      `[projects.${JSON.stringify(repoD)}]`,
      'trust_level = "trusted"',
    ].join('\n'),
  );

  const found = findSetups(home, {servers: [], folders: []}, 'darwin');

  assert.deepEqual(
    found.projects.map(p => [p.path, p.from]),
    [
      // repoA is recent (boosted by wt1's fresh index) and present in 2 apps.
      [repoA, ['claude-code', 'codex']],
      // monorepo (collapsed from packages/web & packages/api) is NOT dropped despite submodule inside it.
      [repoC, ['claude-code']],
      // repoB recovered from its Orca worktree.
      [repoB, ['claude-code']],
      // submodule stays its own repo rather than merging into monorepo or dropping monorepo.
      [submod, ['claude-code']],
      // stale-repo is >30d old so it sorts after all recent repos despite being in 2 apps.
      [repoD, ['claude-code', 'codex']],
    ],
  );

  // Previously imported worktrees or subfolders mark their main repo as existing.
  const withExisting = findSetups(
    home,
    {servers: [], folders: [orcaWt1, pkgWeb]},
    'darwin',
  );

  assert.deepEqual(
    withExisting.projects.filter(p => p.existing).map(p => p.path),
    [repoA, repoC],
  );
});

test('findSetups reads VS Code, Claude Desktop, Windsurf, Kiro, and Gemini CLI', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'loop-import-ades-')));
  dirs.push(home);

  const write = (file: string, content: string) => {
    const full = join(home, file);
    mkdirSync(dirname(full), {recursive: true});
    writeFileSync(full, content);
  };

  const folder = (...parts: string[]) => {
    const dir = join(home, ...parts);
    mkdirSync(dir, {recursive: true});

    return dir;
  };

  const vsRepo = folder('code', 'vs-app');
  const windsurfRepo = folder('code', 'ws-app');
  const kiroRepo = folder('code', 'kiro-app');

  // Claude Desktop: standard mcpServers JSON.
  write(
    'Library/Application Support/Claude/claude_desktop_config.json',
    JSON.stringify({
      mcpServers: {
        filesystem: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem'],
        },
      },
    }),
  );

  // VS Code: User/mcp.json (servers key, JSONC) + Cline + Roo Code + workspaceStorage.
  write(
    'Library/Application Support/Code/User/mcp.json',
    `{
      // VS Code user MCP config
      "servers": {
        "github": {"type": "http", "url": "https://api.githubcopilot.com/mcp/"}
      }
    }`,
  );

  write(
    'Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json',
    JSON.stringify({
      mcpServers: {
        clineTool: {command: 'npx', args: ['cline-mcp']},
      },
    }),
  );

  write(
    'Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json',
    JSON.stringify({
      mcpServers: {
        rooTool: {command: 'npx', args: ['roo-mcp']},
      },
    }),
  );

  write(
    'Library/Application Support/Code/User/workspaceStorage/hash1/workspace.json',
    JSON.stringify({folder: pathToFileURL(vsRepo).href}),
  );

  // Windsurf: mcp_config.json with serverUrl + workspaceStorage + skills.
  write(
    '.codeium/windsurf/mcp_config.json',
    JSON.stringify({
      mcpServers: {
        linear: {serverUrl: 'https://mcp.linear.app/mcp'},
      },
    }),
  );

  write(
    'Library/Application Support/Windsurf/User/workspaceStorage/hash2/workspace.json',
    JSON.stringify({folder: pathToFileURL(windsurfRepo).href}),
  );

  write(
    '.codeium/windsurf/skills/windsurf-skill/SKILL.md',
    '---\nname: windsurf-skill\ndescription: A Windsurf skill\n---\nBody\n',
  );

  // Kiro: settings/mcp.json + workspaceStorage.
  write(
    '.kiro/settings/mcp.json',
    JSON.stringify({
      mcpServers: {
        awsDocs: {
          command: 'uvx',
          args: ['awslabs.aws-documentation-mcp-server'],
        },
      },
    }),
  );

  write(
    'Library/Application Support/Kiro/User/workspaceStorage/hash3/workspace.json',
    JSON.stringify({folder: pathToFileURL(kiroRepo).href}),
  );

  // Gemini CLI: settings.json with httpUrl + skills.
  write(
    '.gemini/settings.json',
    JSON.stringify({
      mcpServers: {
        geminiRemote: {httpUrl: 'https://mcp.example.com/http'},
      },
    }),
  );

  write(
    '.gemini/skills/gemini-skill/SKILL.md',
    '---\nname: gemini-skill\ndescription: A Gemini CLI skill\n---\nBody\n',
  );

  const found = findSetups(home, {servers: [], folders: []}, 'darwin');

  assert.deepEqual(
    found.apps.map(a => a.id),
    ['claude-desktop', 'vscode', 'windsurf', 'kiro', 'gemini-cli'],
  );

  assert.deepEqual(
    found.servers.map(s => [s.name, s.from, s.config.url ?? s.config.command]),
    [
      ['awsDocs', ['kiro'], 'uvx'],
      ['clineTool', ['vscode'], 'npx'],
      ['filesystem', ['claude-desktop'], 'npx'],
      ['geminiRemote', ['gemini-cli'], 'https://mcp.example.com/http'],
      ['github', ['vscode'], 'https://api.githubcopilot.com/mcp/'],
      ['linear', ['windsurf'], 'https://mcp.linear.app/mcp'],
      ['rooTool', ['vscode'], 'npx'],
    ],
  );

  assert.deepEqual(
    found.projects
      .map(p => [p.path, p.from])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    [
      [kiroRepo, ['kiro']],
      [vsRepo, ['vscode']],
      [windsurfRepo, ['windsurf']],
    ],
  );

  assert.deepEqual(
    found.skills.map(s => [s.name, s.from]),
    [
      ['gemini-skill', ['gemini-cli']],
      ['windsurf-skill', ['windsurf']],
    ],
  );
});
