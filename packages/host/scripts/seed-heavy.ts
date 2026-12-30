/**
 * Fills a data folder with threads as heavy as a long-time user's, to find what slows or hangs the app before users
 * do: large threads (hundreds of turns, thousands of commands, subagents, background jobs, dozens of compactions)
 * over several projects and their worktrees, small ones for the sidebar, and commands and outputs that have hung the
 * app before (TRAPS in heavy/content.ts). The same seed always makes the same data.
 *
 *   pnpm --filter @n8n-werk/host seed:heavy <data folder> [options]
 *
 *   --heavy n        heavy threads (default 6)
 *   --mb n           the largest one's size in MB (default 15)
 *   --min-mb n       the smallest heavy one's; sizes are spread evenly on a log scale between (default mb / 3)
 *   --small n        small threads, 2-6 turns each (default 300)
 *   --projects n     projects, each with its own git folder; threads are spread over them (default 1)
 *   --worktrees n    git worktrees of each project, besides Local; threads are spread over them (default 4)
 *   --traps list     trap cases to plant, comma-separated, or all / none (default all)
 *   --interrupted    leave one thread cut off mid-command (the ssh trap), as after a crash or a hang
 *   --files          write files instead of the database (what the app uses unless the server flag is off)
 *   --seed n         (default 1)
 *
 * The app must not be running on the folder. Threads are added under projects named "heavy", "heavy-2", ... whose
 * folders are <data folder>/../repos/<name> (made if missing); run it again to add more with another --seed.
 *
 * A heavy user, as reported: 8 projects of 10 worktrees each and 1000 large threads (about 4.5 GB):
 *   --projects 8 --worktrees 10 --heavy 1000 --mb 15 --min-mb 0.5 --small 0 --interrupted
 *
 * Shaped on the six largest threads of a real data folder (10-15 MB each): ~143 events per turn, run_command about
 * 45% of tool calls, tool output median 0.6 kB and p99 20 kB, a compaction every ~130k tokens.
 */
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';

import {openStorage} from '../src/data/pg/open-storage';
import {hostId} from '../src/host-id';
import type {StoredWorkspace, ThreadMeta} from '../src/stores/workspace/types';
import {WorkspaceRecords} from '../src/stores/workspace/workspace-records';
import {Rand, sentence, TRAPS, type TrapName, words} from './heavy/content';
import {buildThread} from './heavy/thread';

const {values, positionals} = parseArgs({
  allowPositionals: true,
  options: {
    heavy: {type: 'string', default: '6'},
    mb: {type: 'string', default: '15'},
    'min-mb': {type: 'string'},
    projects: {type: 'string', default: '1'},
    small: {type: 'string', default: '300'},
    worktrees: {type: 'string', default: '4'},
    traps: {type: 'string', default: 'all'},
    interrupted: {type: 'boolean', default: false},
    files: {type: 'boolean', default: false},
    seed: {type: 'string', default: '1'},
  },
});

const dataDir = positionals[0] && resolve(positionals[0]);

if (!dataDir) {
  console.error(
    'usage: seed-heavy.ts <data folder> [--heavy n] [--mb n] [--min-mb n] [--small n] [--projects n] [--worktrees n] [--traps a,b|all|none] [--interrupted] [--files] [--seed n]',
  );

  process.exit(2);
}

const allTraps = Object.keys(TRAPS) as TrapName[];
const traps: TrapName[] =
  values.traps === 'all'
    ? allTraps
    : values.traps === 'none'
      ? []
      : (values.traps.split(',') as TrapName[]);

const unknown = traps.filter(t => !allTraps.includes(t));

if (unknown.length) {
  console.error(
    `unknown traps: ${unknown.join(', ')} (have ${allTraps.join(', ')})`,
  );

  process.exit(2);
}

const seed = Number(values.seed);
const r = new Rand(seed);
const started = performance.now();
mkdirSync(dataDir, {recursive: true});
const opened = await openStorage(dataDir, !values.files);
const {storage} = opened;
const records = await WorkspaceRecords.open(storage.workspace, hostId(dataDir));
const ws = records.data;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();

/** Where a thread works: a project's Local (no worktree) or one of its worktrees, with the folder commands run in. */
interface Place {
  project: StoredWorkspace;
  worktreeId: string | null;
  name: string;
  cwd: string;
}

/**
 * A project with a real git folder, so commands, recall and the changes panel have somewhere to look, and real git
 * worktrees as the app makes them: a branch each, checked out in a folder beside the repository.
 */
function projectPlaces(name: string): Place[] {
  const repo = join(dirname(dataDir!), 'repos', name);

  if (!existsSync(join(repo, '.git'))) {
    mkdirSync(repo, {recursive: true});
    writeFileSync(
      join(repo, 'README.md'),
      `# ${name}\n\nA project for generated threads.\n`,
    );

    git(repo, 'init', '-q');
    git(
      repo,
      '-c',
      'user.name=seed',
      '-c',
      'user.email=seed@example.test',
      'commit',
      '-qm',
      'Start',
      '--allow-empty',
    );
  }

  let project = ws.workspaces.find(p => p.name === name);

  if (!project) {
    project = {
      id: r.uuid(),
      name,
      createdAt: Date.now(),
      sources: [{kind: 'folder', id: r.uuid(), name, path: repo}],
      worktrees: [],
    } as StoredWorkspace;

    ws.workspaces.push(project);
  }

  project.worktrees ??= [];

  for (let i = project.worktrees.length; i < Number(values.worktrees); i++) {
    const branch = `${words(r, 1)}-${words(r, 1)}-${i + 1}`.replace(
      /\s+/g,
      '-',
    );

    const path = join(dirname(repo), `${name}-worktrees`, branch, name);
    git(repo, 'worktree', 'add', '-q', '-b', branch, path);
    project.worktrees.push({
      id: r.uuid(),
      name: branch,
      createdAt: Date.now(),
      repos: [
        {
          repoRoot: repo,
          path,
          branch,
          baseBranch: git(repo, 'branch', '--show-current'),
          baseCommit: git(path, 'rev-parse', 'HEAD'),
        },
      ],
    });
  }

  return [
    {project, worktreeId: null, name: `${name} · Local`, cwd: repo},
    ...project.worktrees.map(w => ({
      project: project!,
      worktreeId: w.id,
      name: `${name} · ${w.name}`,
      cwd: w.repos[0]!.path,
    })),
  ];
}

const projects = Array.from({length: Number(values.projects)}, (_, i) =>
  projectPlaces(i ? `heavy-${i + 1}` : 'heavy'),
);

const heavy = Number(values.heavy);
const largest = Number(values.mb) * 1e6;
const smallest = Number(values['min-mb'] ?? Number(values.mb) / 3) * 1e6;
const small = Number(values.small);
/**
 * Heavy thread sizes, spread evenly on a log scale from the smallest to the largest (most are mid-sized, a few are
 * huge, as in real data), then shuffled so size doesn't follow age. Heavy 1, the newest, is the largest.
 */
const sizes = Array.from({length: heavy}, (_, i) =>
  Math.round(
    smallest * (largest / smallest) ** (heavy > 1 ? i / (heavy - 1) : 1),
  ),
).reverse();

for (let i = sizes.length - 1; i > 1; i--) {
  const j = r.int(1, i);
  [sizes[i], sizes[j]] = [sizes[j]!, sizes[i]!];
}

/**
 * The traps go round the heavy threads, one each, so every kind turns up in many threads; with fewer threads than
 * traps, each thread takes several. The interrupted one keeps an ssh command for its cut-off turn.
 */
const trapsFor = (i: number): TrapName[] =>
  traps.filter((_, t) => t % Math.max(1, heavy) === i % traps.length);

const report: {
  title: string;
  mb: number;
  turns: number;
  events: number;
  traps: string[];
  place: string;
  interrupted?: boolean;
}[] = [];

const dayMs = 86_400_000;
/**
 * Threads start one after another over the last 90 days, overlapping as with someone working in several at once, and
 * each ends before now: a thread runs about two hours per MB, so its start leaves that much room.
 */
const spanMs = 90 * dayMs;
const totalThreads = Number(values.small) + Number(values.heavy);
const startFor = (n: number, bytes: number) =>
  Date.now() -
  spanMs * (1 - n / Math.max(1, totalThreads)) -
  (bytes / 1e6) * 2.5 * 3_600_000 -
  r.int(60_000, 3_600_000);

const add = async (
  title: string,
  bytes: number,
  threadTraps: TrapName[],
  interrupted: boolean,
  place: Place,
) => {
  // Seeding a folder again with the same --seed draws the same ids; one the folder already has would be saved twice.
  let id = r.uuid();
  while (ws.threads.some(t => t.id === id)) id = r.uuid();
  const planned =
    interrupted && !threadTraps.includes('sshPython')
      ? [...threadTraps, 'sshPython' as const]
      : threadTraps;

  // The interrupted turn takes the last trap, so put the ssh one last.
  if (interrupted)
    planned.sort(
      (a, b) => Number(a === 'sshPython') - Number(b === 'sshPython'),
    );
  const startedAt = Math.round(startFor(report.length, bytes));
  const built = buildThread(
    {id, bytes, startedAt, cwd: place.cwd, traps: planned, interrupted},
    r,
  );

  await storage.threadLog.write(id, built.data);
  if (built.journal)
    await storage.threadLog.appendJournal(id, built.journal as never);
  const meta: ThreadMeta = {
    id,
    workspaceId: place.project.id,
    worktreeId: place.worktreeId,
    placement: 'local',
    title,
    createdAt: built.data.events[0]
      ? ((built.data.events[0] as {at?: number}).at ?? startedAt)
      : startedAt,
    updatedAt: built.updatedAt,
    contextLimit: 200_000,
    ...(interrupted ? {interrupted: true} : {}),
  };

  ws.threads.push(meta);
  report.push({
    title,
    mb: +((await storage.threadLog.size(id)) / 1e6).toFixed(1),
    turns: built.turns,
    events: built.data.events.length + (built.journal?.events.length ?? 0),
    traps: planned,
    place: place.name,
    ...(interrupted ? {interrupted} : {}),
  });

  if (report.length % 50 === 0)
    console.error(
      `${report.length} threads, ${(report.reduce((s, t) => s + t.mb, 0) / 1e3).toFixed(2)} GB, ${((performance.now() - started) / 1000).toFixed(0)}s`,
    );
};

/** The n-th thread's place: round the projects first, then round each project's Local and worktrees. */
const placeFor = (n: number): Place => {
  const places = projects[n % projects.length]!;

  return places[Math.floor(n / projects.length) % places.length]!;
};

for (let i = 0; i < small; i++)
  await add(
    `${words(r, 1)} ${words(r, r.int(1, 4))}`.replace(/^./, c =>
      c.toUpperCase(),
    ),
    r.int(20_000, 400_000),
    [],
    false,
    r.pick(r.pick(projects)),
  );

for (let i = heavy - 1; i >= 0; i--) {
  const interrupted = values.interrupted && i === 0;
  await add(
    `Heavy ${i + 1}: ${sentence(r).slice(0, 40)}`,
    sizes[i]!,
    trapsFor(i),
    interrupted,
    // The interrupted one, Heavy 1, is in the first project's Local.
    placeFor(i),
  );
}

records.save();
await records.flush();
await storage.close();

const totalMb = report.reduce((s, t) => s + t.mb, 0);
const heavyOnes = report.filter(t => t.title.startsWith('Heavy'));
console.log(
  JSON.stringify(
    {
      dataDir,
      backend: opened.backend,
      projects: projects.map(p => ({
        name: p[0]!.project.name,
        folder: p[0]!.cwd,
        worktrees: p.length - 1,
      })),
      threads: report.length,
      totalMb: +totalMb.toFixed(1),
      // The largest few and the interrupted one, then the first with traps.
      heavy: [...heavyOnes]
        .sort((a, b) => b.mb - a.mb)
        .filter((t, i) => i < 5 || t.interrupted)
        .concat(heavyOnes.filter(t => t.traps.length).slice(0, 15)),
      seconds: +((performance.now() - started) / 1000).toFixed(1),
    },
    null,
    2,
  ),
);
