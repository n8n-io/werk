import {randomBytes} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {basename, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  containerName,
  openNetwork,
  runLoop,
  startAttemptContainer,
  usageCost,
  type Network,
} from './attempt.ts';
import {type Case, fingerprint} from './case.ts';
import {removeAll, removeContainer, run} from './docker.ts';
import {
  startForwarder,
  type ForwardedCall,
  type Forwarder,
} from './forwarder.ts';
import {ensureCommits, referencePatch} from './git.ts';
import {grade} from './grade.ts';
import {
  copyWorkspace,
  prepareBase,
  prepareCli,
  readyWorkspace,
  removeVolume,
  type Workspace,
} from './images.ts';
import type {StreamLine} from './metrics.ts';
import {
  attemptMetrics,
  changeSize,
  type AttemptMetrics,
  type ChangeSize,
} from './metrics.ts';
import {JUDGE, type EvalModel} from './models.ts';
import {endedRunIds, Progress} from './progress.ts';
import {AttemptResult, RunSummary, SCHEMA_VERSION} from './results.ts';
import {onStopSignal} from './shutdown.ts';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

export type Agent = 'loop' | 'oracle' | 'nop';

export interface RunOptions {
  cases: Case[];
  /** Models under test. Ignored by the oracle and nop agents, which don't call one. */
  models: EvalModel[];
  agent: Agent;
  repeats: number;
  label: string;
  /** Spend cap per model, in USD. A model that reaches it starts no more attempts. */
  budgetUsd: number;
  concurrency: number;
  cliTarball?: string;
  log: (line: string) => void;
}

/** `BIFROST_API_KEY` and `BIFROST_URL` from the environment, else from `evals/.env.local` (never committed). */
function bifrostConfig(): {url: string; key: string} {
  const file = join(REPO_ROOT, 'evals', '.env.local');
  const local: Record<string, string> = {};

  if (existsSync(file))
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) local[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, '$2');
    }

  const key = process.env.BIFROST_API_KEY ?? local.BIFROST_API_KEY;
  if (!key)
    throw new Error(
      'Set BIFROST_API_KEY (a Bifrost virtual key) in the environment or in evals/.env.local.',
    );

  return {
    url:
      process.env.BIFROST_URL ??
      local.BIFROST_URL ??
      'https://bifrost.n8n.cloud',
    key,
  };
}

function newestTarball(): string {
  const out = join(REPO_ROOT, 'apps', 'cli', 'out');
  const found = existsSync(out)
    ? readdirSync(out)
        .filter(f => /^(werk|loop)-cli-.*\.tgz$/.test(f))
        .map(f => join(out, f))
        .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
    : [];

  if (!found.length)
    throw new Error('No CLI tarball in apps/cli/out. Run: pnpm cli:package');

  return found.at(-1)!;
}

async function loopCommit(): Promise<{commit: string; dirty: boolean}> {
  const head = await run('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD']);
  const status = await run('git', [
    '-C',
    REPO_ROOT,
    'status',
    '--porcelain',
    '--',
    'apps',
    'packages',
  ]);

  return {commit: head.stdout.trim(), dirty: status.stdout.trim().length > 0};
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);

  return s[Math.floor((s.length - 1) / 2)]!;
};

/** Runs every case on every model, `repeats` times, and writes the results under `.local/evals/<label>/`. */
export async function runEvals(
  opts: RunOptions,
): Promise<{dir: string; summary: RunSummary}> {
  const startedAt = new Date().toISOString();
  const runId = `${opts.label}-${randomBytes(3).toString('hex')}`;
  const dir = join(REPO_ROOT, '.local', 'evals', opts.label);
  mkdirSync(join(dir, 'attempts'), {recursive: true});
  const {log} = opts;

  const models: EvalModel[] =
    opts.agent === 'loop'
      ? opts.models
      : [{key: opts.agent, name: opts.agent, route: opts.agent}];

  const tarball =
    opts.agent === 'loop' ? (opts.cliTarball ?? newestTarball()) : null;

  // What runs killed outright left behind; several GB per attempt.
  await removeAll(
    endedRunIds(join(REPO_ROOT, '.local', 'evals')).map(id =>
      containerName('loop-evals', id),
    ),
  );

  log('Preparing the base image…');
  const image = await prepareBase();

  for (const c of opts.cases) {
    // Fetch every pinned commit up front, so attempts only unpack from the cache.
    await ensureCommits(c.repo.name, [
      c.repo.base,
      ...(c.reference ? [c.reference] : []),
      ...(c.grade.tests ? [c.grade.tests.commit] : []),
    ]);
  }

  let forwarder: Forwarder | undefined;
  let network: Network | undefined;
  let cli: {volume: string; image: string} | undefined;
  const live: {progress?: Progress} = {};
  let stopping = false;

  // The status goes first: removing containers takes seconds, and we may be killed before it's done.
  const abandon = async () => {
    stopping = true;
    live.progress?.stop();
    await removeAll([containerName('loop-evals', runId)]);
  };

  const ignoreSignals = onStopSignal(async signal => {
    log(`${signal}: stopping the run and removing its containers…`);
    await abandon();
  });

  if (tarball) {
    const bifrost = bifrostConfig();
    log(`Preparing the CLI from ${basename(tarball)}…`);
    cli = await prepareCli(tarball);
    forwarder = await startForwarder({
      upstream: bifrost.url,
      key: bifrost.key,
      models: models.map(m => m.route),
      // Docker Desktop reaches the Mac's loopback; on Linux the gateway comes from the bridge, so listen there too.
      host: process.platform === 'darwin' ? '127.0.0.1' : '0.0.0.0',
    });

    network = await openNetwork(runId, cli.image, forwarder.port);
  }

  const spent = new Map<string, number>();
  const results: AttemptResult[] = [];
  const jobs = opts.cases.flatMap(c =>
    models.flatMap(m =>
      Array.from({length: opts.repeats}, (_, i) => ({c, m, n: i + 1})),
    ),
  );

  const jobName = (j: (typeof jobs)[number]) => `${j.c.id}.${j.m.key}.${j.n}`;
  const progress = new Progress(
    dir,
    {label: opts.label, runId, agent: opts.agent, startedAt: Date.now()},
    jobs.map(j => ({
      name: jobName(j),
      caseId: j.c.id,
      model: j.m.key,
      attempt: j.n,
    })),
  );

  live.progress = progress;

  log(
    `${jobs.length} attempts: ${opts.cases.length} cases × ${models.length} models × ${opts.repeats}.`,
  );

  const attempt = async ({
    c,
    m,
    n,
  }: (typeof jobs)[number]): Promise<AttemptResult> => {
    const name = `${c.id}.${m.key}.${n}`;
    const adir = join(dir, 'attempts', name);
    mkdirSync(adir, {recursive: true});
    const base = {
      schemaVersion: SCHEMA_VERSION,
      caseId: c.id,
      fingerprint: fingerprint(c),
      model: m.key,
      agent: opts.agent,
      attempt: n,
    } as const;

    const empty = {
      checks: [],
      exitCode: null,
      status: null,
      finalText: null,
      durationMs: 0,
      costUsd: null,
      unpricedCalls: 0,
      modelCalls: 0,
      changedFiles: [],
    };

    if ((spent.get(m.key) ?? 0) >= opts.budgetUsd)
      return {...base, ...empty, pass: false, error: 'skipped: budget'};

    const container = containerName('loop-evals', runId, name);
    let work: Workspace | undefined;
    let clean: Workspace | undefined;

    try {
      const repoDir = await ensureCommits(c.repo.name, [
        c.repo.base,
        ...(c.reference ? [c.reference] : []),
        ...(c.grade.tests ? [c.grade.tests.commit] : []),
      ]);

      let patch = '';
      let changedFiles: string[] = [];
      let run: Awaited<ReturnType<typeof runLoop>> | undefined;
      let calls: ForwardedCall[] = [];
      progress.phase(name, 'waiting');
      log(`Setting up ${name} (${c.repo.name}@${c.repo.base.slice(0, 10)})…`);
      const asked = Date.now();
      let setupStarted: number | undefined;

      // Waiting for another attempt's install isn't this one's setup.
      const startSetup = () => {
        if (setupStarted !== undefined) return;
        setupStarted = Date.now();
        progress.phase(name, 'setup');
        progress.update(name, {waitMs: setupStarted - asked});
      };

      const ready = await readyWorkspace(c, image, container, startSetup);
      startSetup();
      work = await copyWorkspace(ready, image, container + '-work');
      const prepMs = Date.now() - (setupStarted ?? asked);
      progress.update(name, {setupMs: prepMs});

      if (opts.agent === 'loop') {
        await startAttemptContainer(
          container,
          image,
          network!.name,
          cli!.volume,
          work.volume,
        );

        progress.phase(name, 'agent');
        const toolIds = new Set<string>();

        try {
          run = await runLoop({
            container,
            network: network!.name,
            volume: cli!.volume,
            work: work.volume,
            baseCommit: work.baseCommit,
            c,
            model: m,
            token: forwarder!.register(name),
            dir: adir,
            onEvent: e => {
              if (e.type !== 'tool.started' || !e.callId) return;
              toolIds.add(e.callId);
              progress.update(name, {
                toolCalls: toolIds.size,
                lastTool: toolLabel(e),
              });
            },
          });

          ({patch, changedFiles} = run);
        } finally {
          calls = forwarder!.release(name);
          await removeContainer(container);
        }
      } else if (opts.agent === 'oracle') {
        if (!c.reference) throw new Error('This case has no reference change.');
        patch = await referencePatch(
          repoDir,
          c.repo.base,
          c.reference,
          c.grade.tests?.files ?? [],
        );

        changedFiles = await referenceFiles(repoDir, c);
      }

      writeFileSync(join(adir, 'diff.patch'), patch);
      progress.update(name, {durationMs: run?.durationMs ?? 0});
      progress.phase(name, 'grading');
      clean = await copyWorkspace(ready, image, container + '-clean');
      const graded = await grade({
        c,
        image,
        work: clean.volume,
        repoDir,
        patch,
        changedFiles,
        container: container + '-grade',
        dir: adir,
      });

      const usage =
        opts.agent === 'loop'
          ? usageCost(adir)
          : {costUsd: null, unpricedCalls: 0, calls: 0};

      spent.set(m.key, (spent.get(m.key) ?? 0) + (usage.costUsd ?? 0));
      if (forwarder && (spent.get(m.key) ?? 0) >= opts.budgetUsd)
        forwarder.stopModel(m.route, `The eval budget for ${m.name} is spent.`);

      const metrics = run
        ? attemptMetrics({
            startedAt: run.startedAt,
            wallMs: run.durationMs,
            calls,
            lines: run.lines,
            dir: adir,
          })
        : undefined;

      writeFileSync(
        join(adir, 'model-calls.jsonl'),
        calls.map(k => JSON.stringify(k)).join('\n') +
          (calls.length ? '\n' : ''),
      );

      const providerFailed = providerError(metrics, calls, run);
      const reference = c.reference
        ? changeSize(
            await referencePatch(
              repoDir,
              c.repo.base,
              c.reference,
              c.grade.tests?.files ?? [],
            ),
          )
        : undefined;

      const checks = [...graded.checks];
      if (run)
        checks.unshift({
          name: 'finished',
          pass: run.exitCode === 0 && run.result?.status === 'completed',
          required: false,
          detail: run.timedOut
            ? 'timed out'
            : `exit ${run.exitCode}, ${run.result?.status ?? 'no result'}`,
        });

      return {
        ...base,
        pass:
          !providerFailed &&
          checks.length > 0 &&
          checks.every(k => k.pass || !k.required),
        checks,
        ...(graded.tests && {tests: graded.tests}),
        exitCode: run?.exitCode ?? null,
        status: run?.result?.status ?? null,
        finalText: run?.result?.text ?? null,
        durationMs: run?.durationMs ?? 0,
        prepMs,
        costUsd: usage.costUsd,
        unpricedCalls: usage.unpricedCalls,
        modelCalls: usage.calls,
        changedFiles,
        effort: runEffort(run?.lines),
        ...(metrics && {metrics}),
        change: changeSize(patch),
        ...(reference && {reference}),
        ...(providerFailed && {error: providerFailed}),
      };
    } catch (error) {
      forwarder?.release(name);
      await removeContainer(container);

      return {
        ...base,
        ...empty,
        pass: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      if (!process.env.LOOP_EVALS_KEEP_WORKSPACES)
        for (const w of [work, clean]) if (w) await removeVolume(w.volume);
    }
  };

  const queue = [...jobs];

  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const r = AttemptResult.parse(await attempt(job));
      // It failed because its container was taken away, which says nothing about the model.
      if (stopping) return;
      results.push(r);
      progress.update(jobName(job), {
        phase: 'done',
        verdict:
          r.error === 'skipped: budget'
            ? 'skipped'
            : r.error
              ? 'error'
              : r.pass
                ? 'pass'
                : 'fail',
        detail:
          r.error ??
          (r.tests
            ? `${r.tests.passed} passed, ${r.tests.failed} failed`
            : r.checks.find(k => !k.pass && k.required)?.name),
        costUsd: r.costUsd,
        durationMs: r.durationMs,
      });

      writeFileSync(
        join(dir, 'attempts', `${r.caseId}.${r.model}.${r.attempt}.json`),
        JSON.stringify(r, null, 2) + '\n',
      );

      const cost = r.costUsd === null ? '' : ` ${r.costUsd.toFixed(2)}`;
      const setup =
        r.prepMs === undefined
          ? ''
          : ` (setup ${(r.prepMs / 1000).toFixed(0)}s)`;

      const k = r.metrics;
      const shape = k
        ? ` [llm wait ${(k.llm.waitMs / 1000).toFixed(0)}s, ${k.turns.model} model turns${k.background.calls ? ` (+${k.background.calls} background, ${k.background.costUsd.toFixed(2)})` : ''}, ${k.tools.calls} tool calls${k.tools.slow.length ? `, ${k.tools.slow.length} slow: ${k.tools.slow.map(t => `${t.title ?? t.tool} ${(t.ms / 1000).toFixed(0)}s`).join('; ')}` : ''}, ${r.change?.files ?? 0} files +${r.change?.added ?? 0}/-${r.change?.removed ?? 0}]`
        : '';

      const verdict =
        r.error && r.error !== 'skipped: budget'
          ? 'ERROR'
          : r.pass
            ? 'PASS'
            : 'FAIL';

      log(
        `${verdict} ${r.caseId} ${r.model} #${r.attempt} ${(r.durationMs / 1000).toFixed(0)}s${setup}${cost}${shape}${r.error ? ' — ' + r.error : ''}${r.tests ? ` (${r.tests.passed} passed, ${r.tests.failed} failed)` : ''}`,
      );
    }
  };

  try {
    await Promise.all(
      Array.from({length: Math.max(1, opts.concurrency)}, worker),
    );

    // Stopped: the signal handler exits once the containers are gone, so there's no summary to write.
    if (stopping) await new Promise<never>(() => {});
  } catch (error) {
    await abandon();
    throw error;
  } finally {
    await network?.close();
    await forwarder?.close();
    ignoreSignals();
  }

  const groups = new Map<string, AttemptResult[]>();
  for (const r of results)
    groups.set(`${r.caseId}|${r.model}`, [
      ...(groups.get(`${r.caseId}|${r.model}`) ?? []),
      r,
    ]);
  progress.finish();

  const summary = RunSummary.parse({
    schemaVersion: SCHEMA_VERSION,
    label: opts.label,
    startedAt,
    finishedAt: new Date().toISOString(),
    loop: {...(await loopCommit()), cli: tarball ? basename(tarball) : 'none'},
    judge: JUDGE.route,
    totals: {
      attempts: results.length,
      passed: results.filter(r => r.pass).length,
      errors: results.filter(r => r.error && r.error !== 'skipped: budget')
        .length,
      skipped: results.filter(r => r.error === 'skipped: budget').length,
      costUsd: results.reduce((s, r) => s + (r.costUsd ?? 0), 0),
    },
    results: [...groups.values()].map(rs => ({
      caseId: rs[0]!.caseId,
      fingerprint: rs[0]!.fingerprint,
      model: rs[0]!.model,
      agent: rs[0]!.agent,
      attempts: rs.length,
      passes: rs.filter(r => r.pass).length,
      errors: rs.filter(r => r.error).length,
      medianMs: median(rs.filter(r => !r.error).map(r => r.durationMs)),
      medianLlmWaitMs: median(
        rs.flatMap(r => (r.error || !r.metrics ? [] : [r.metrics.llm.waitMs])),
      ),
      medianModelTurns: median(
        rs.flatMap(r => (r.error || !r.metrics ? [] : [r.metrics.turns.model])),
      ),
      backgroundCostUsd: rs.reduce(
        (s, r) => s + (r.metrics?.background.costUsd ?? 0),
        0,
      ),
      slowToolCalls: rs.reduce(
        (s, r) => s + (r.metrics?.tools.slow.length ?? 0),
        0,
      ),
      medianToolCalls: median(
        rs.flatMap(r => (r.error || !r.metrics ? [] : [r.metrics.tools.calls])),
      ),
      medianLinesChanged: median(
        rs.flatMap(r => (r.error || !r.change ? [] : [lines(r.change)])),
      ),
      referenceLinesChanged: rs[0]!.reference ? lines(rs[0]!.reference) : null,
      costUsd: rs.reduce((s, r) => s + (r.costUsd ?? 0), 0),
    })),
  });

  writeFileSync(
    join(dir, 'summary.json'),
    JSON.stringify(summary, null, 2) + '\n',
  );

  return {dir, summary};
}

/** The files the reference change touches, without the hidden tests. */
async function referenceFiles(repoDir: string, c: Case): Promise<string[]> {
  const r = await run('git', [
    '-C',
    repoDir,
    'diff',
    '--name-only',
    c.repo.base,
    c.reference!,
    '--',
    '.',
    ...(c.grade.tests?.files ?? []).map(p => `:(exclude)${p}`),
  ]);

  return r.stdout.split('\n').filter(Boolean);
}

/**
 * Set when the model was never reached: every call the agent made was refused (no credits, bad key, outage). The
 * attempt then says nothing about the model, so it counts as an error, not a fail.
 */
function providerError(
  metrics: AttemptMetrics | undefined,
  calls: ForwardedCall[],
  run: {result: {error?: string | null} | null} | undefined,
): string | undefined {
  if (!metrics || metrics.llm.calls === 0 || metrics.turns.model > 0)
    return undefined;
  const status = calls.find(k => k.method === 'POST')?.status;

  return `provider: ${status ?? '?'} ${run?.result?.error ?? 'no model call succeeded'}`;
}

const lines = (s: ChangeSize) => s.added + s.removed;

/** The effort Loop says it ran at, from the turn's runtime in its event stream. */
function runEffort(lines: {event: unknown}[] | undefined): string | null {
  for (const {event} of lines ?? []) {
    const e = event as {type?: string; runtime?: {effort?: unknown}};
    if (e.type === 'turn.started')
      return typeof e.runtime?.effort === 'string' ? e.runtime.effort : null;
  }

  return null;
}

/** What a tool call is doing, for the live view: its title or command when the input has arrived, else the tool. */
function toolLabel(e: StreamLine['event']): string {
  const v = e.input?.title ?? e.input?.command;

  return typeof v === 'string'
    ? `${e.tool ?? 'tool'}: ${v.slice(0, 100)}`
    : (e.tool ?? 'tool');
}
