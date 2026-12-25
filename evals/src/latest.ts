import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';

import {sourceLines} from './metrics.ts';
import type {AttemptResult} from './results.ts';

/** Results written by older versions of the harness lack the newer fields, so only the identifying ones are certain. */
type Saved = Pick<AttemptResult, 'caseId' | 'model' | 'agent' | 'pass'> &
  Partial<AttemptResult>;

interface Entry {
  r: Saved;
  label: string;
  at: number;
}

/** The latest run of one case on one model: its attempts together, medians where there are several. */
interface Cell {
  caseId: string;
  model: string;
  label: string;
  at: number;
  attempts: number;
  passes: number;
  /** Attempts that gave no verdict (harness or provider failure). When all did, the numbers below are null. */
  errors: number;
  error: string | null;
  effort: string | null;
  /** The case has been edited since, so a new run may not compare with this one. */
  outdated: boolean;
  ms: number | null;
  llmWaitMs: number | null;
  turns: number | null;
  tools: number | null;
  costUsd: number | null;
  /** Outside tests, as is the real fix's size. */
  linesChanged: number | null;
  filesChanged: number | null;
}

type Verdict = 'pass' | 'fail' | 'error' | null;

export interface Latest {
  cells: Cell[];
  /** Per case: whether the real fix passes and doing nothing fails, from the latest such runs, and the fix's size. */
  cases: {
    id: string;
    oracle: Verdict;
    nop: Verdict;
    referenceLines: number | null;
  }[];
}

function median(xs: (number | null | undefined)[]): number | null {
  const s = xs.filter(x => typeof x === 'number').sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = Math.floor(s.length / 2);

  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function load(root: string): Entry[] {
  if (!existsSync(root)) return [];

  return readdirSync(root).flatMap(label => {
    const dir = join(root, label, 'attempts');
    if (!existsSync(dir)) return [];

    return readdirSync(dir)
      .filter(f => f.endsWith('.json'))
      .flatMap(f => {
        const file = join(dir, f);

        try {
          return [
            {
              r: JSON.parse(readFileSync(file, 'utf8')) as Saved,
              label,
              at: statSync(file).mtimeMs,
            },
          ];
        } catch {
          return []; // Being written right now; the next poll has it.
        }
      });
  });
}

/** The attempts of the most recent run among these. A run that only errored doesn't hide an earlier verdict. */
function latestRun(entries: Entry[]): Entry[] {
  const judged = entries.filter(e => !e.r.error);
  const from = judged.length ? judged : entries;
  const newest = from.reduce<Entry | null>(
    (a, b) => (a && a.at >= b.at ? a : b),
    null,
  );

  return newest ? entries.filter(e => e.label === newest.label) : [];
}

function verdict(entries: Entry[]): Verdict {
  const run = latestRun(entries);
  if (!run.length) return null;
  if (run.every(e => e.r.error)) return 'error';

  return run.every(e => e.r.pass) ? 'pass' : 'fail';
}

/** The latest result for every case and model in `.local/evals`. `cases` maps each current case to its fingerprint. */
export function latestResults(
  root: string,
  cases: Map<string, string>,
  models: string[],
): Latest {
  const all = load(root);
  const cells: Cell[] = [];

  for (const [caseId, print] of cases)
    for (const model of models) {
      const run = latestRun(
        all.filter(
          ({r}) =>
            r.agent === 'loop' && r.caseId === caseId && r.model === model,
        ),
      );

      if (!run.length) continue;
      const ok = run.map(e => e.r).filter(r => !r.error);
      cells.push({
        caseId,
        model,
        label: run[0]!.label,
        at: Math.max(...run.map(e => e.at)),
        attempts: run.length,
        passes: ok.filter(r => r.pass).length,
        errors: run.length - ok.length,
        error: run.find(e => e.r.error)?.r.error ?? null,
        effort: ok[0]?.effort ?? null,
        outdated: run.some(e => e.r.fingerprint !== print),
        ms: median(ok.map(r => r.durationMs)),
        llmWaitMs: median(ok.map(r => r.metrics?.llm?.waitMs)),
        turns: median(ok.map(r => r.metrics?.turns?.model)),
        tools: median(ok.map(r => r.metrics?.tools?.calls)),
        costUsd: median(ok.map(r => r.costUsd)),
        linesChanged: median(ok.map(r => r.change && sourceLines(r.change))),
        filesChanged: median(ok.map(r => r.change?.files)),
      });
    }

  return {
    cells,
    cases: [...cases.keys()].map(id => {
      const mine = all.filter(e => e.r.caseId === id);
      const withRef = mine
        .filter(e => e.r.reference)
        .sort((a, b) => b.at - a.at)[0]?.r.reference;

      return {
        id,
        oracle: verdict(mine.filter(e => e.r.agent === 'oracle')),
        nop: verdict(mine.filter(e => e.r.agent === 'nop')),
        referenceLines: withRef ? sourceLines(withRef) : null,
      };
    }),
  };
}
