import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {createServer} from 'node:http';
import {dirname, join} from 'node:path';

import {fingerprint} from './case.ts';
import {CASES} from './cases/index.ts';
import {latestResults} from './latest.ts';
import {streamedCost} from './live-cost.ts';
import {Live} from './live.ts';
import {sourceLines} from './metrics.ts';
import {MODELS} from './models.ts';
import {PAGE} from './page.ts';
import {type AttemptProgress, type RunProgress, runState} from './progress.ts';
import type {AttemptResult} from './results.ts';

/**
 * A live view of evals: every run's progress.json under `root`, newest first, the latest result of each case on each
 * model, and what an attempt's agent is doing as it does it.
 * Local only, and read-only: it never starts or stops anything.
 */
export function watch(root: string, port: number): Promise<string> {
  const live = new Live(root, () => readRuns(root));

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (url.pathname === '/api/events') {
      const run = url.searchParams.get('run');
      const name = url.searchParams.get('attempt');
      const named = [run, name].every(v => v && /^\w[\w.-]*$/.test(v));
      live.connect(req, res, named ? {run: run!, name: name!} : undefined);

      return;
    }

    if (url.pathname === '/api/runs') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });

      res.end(JSON.stringify(readRuns(root)));

      return;
    }

    if (url.pathname === '/api/results') {
      const latest = latestResults(
        root,
        new Map(CASES.map(c => [c.id, fingerprint(c)])),
        MODELS.map(m => m.key),
      );

      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });

      res.end(
        JSON.stringify({
          ...latest,
          models: MODELS.map(m => ({key: m.key, name: m.name})),
          titles: Object.fromEntries(CASES.map(c => [c.id, c.title])),
          kinds: Object.fromEntries(CASES.map(c => [c.id, c.kind])),
        }),
      );

      return;
    }

    res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
    res.end(PAGE);
  });

  return new Promise(resolve =>
    server.listen(port, '127.0.0.1', () => resolve(`http://127.0.0.1:${port}`)),
  );
}

function readRuns(root: string) {
  if (!existsSync(root)) return [];

  return readdirSync(root)
    .map(label => join(root, label, 'progress.json'))
    .filter(f => existsSync(f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    .slice(0, 12)
    .flatMap(f => {
      try {
        const r = JSON.parse(readFileSync(f, 'utf8')) as RunProgress;

        return [
          {
            ...r,
            attempts: r.attempts.map(a => ({
              ...withSpend(a, dirname(f)),
              lines:
                r.agent === 'loop' && a.verdict === 'pass'
                  ? lineComparison(a, dirname(f))
                  : undefined,
            })),
            state: runState(r),
          },
        ];
      } catch {
        return [];
      }
    });
}

/** An attempt with no final cost yet shows what it has spent so far, once its agent has started. */
function withSpend(a: AttemptProgress, runDir: string): AttemptProgress {
  if (a.costUsd != null || !['agent', 'grading', 'done'].includes(a.phase))
    return a;

  return {
    ...a,
    costUsd: streamedCost(join(runDir, 'attempts', a.name, 'stream.jsonl')),
  };
}

/** The size of a passing change next to the real fix's, tests left out of both. */
function lineComparison(a: AttemptProgress, runDir: string) {
  try {
    const {change, reference} = JSON.parse(
      readFileSync(join(runDir, 'attempts', a.name + '.json'), 'utf8'),
    ) as Partial<AttemptResult>;

    if (!change || !reference) return undefined;

    return {
      agent: sourceLines(change),
      real: sourceLines(reference),
      tests: change.testAdded + change.testRemoved,
    };
  } catch {
    return undefined; // Not written yet, or from before sizes were recorded.
  }
}
