import {createHash} from 'node:crypto';

/** `regression` guards behaviour that works today; `gap` tracks a known weakness. */
type Stance = 'regression' | 'gap';

/** What the real change was: a bug fixed, or a feature added. */
type Kind = 'bug-fix' | 'feature';

/** Tests taken from a later commit, kept out of the agent's checkout and added only to grade it. */
interface HiddenTests {
  /** The commit the test files come from: the real change the case was made from. */
  commit: string;
  /** Repo-relative paths, written over the agent's checkout before the command runs. */
  files: string[];
  /** Runs from the repo root, as the unprivileged user, with no network. */
  command: string;
  /**
   * How to read the outcome. `exit-code`: the command passes or fails as a whole. `vitest-json`: the command writes
   * Vitest's JSON report to `/tmp/grade/report.json`, and every test in it passes except those in `notGraded`.
   */
  report: 'exit-code' | 'vitest-json';
  /** Full test names (`describe` titles and the test title, joined by spaces) that don't count. */
  notGraded?: string[];
}

export interface Case {
  /** Lowercase words joined by hyphens. */
  id: string;
  title: string;
  kind: Kind;
  stance: Stance;
  /** `nightly` runs every night; `pr` is the smaller set a pull request will run later. */
  tiers: ('nightly' | 'pr')[];
  /** The repo as `owner/name` on GitHub, and the full commit the agent starts from. */
  repo: {name: string; base: string};
  /** Shell commands run once when the case's image is built (install, build what the tests need). Network allowed. */
  setup: string[];
  /** Where the task comes from: the issue, ticket or report the prompt is written from, else the merged change itself. */
  source: string;
  /** What the user asks, written as they would report it. */
  prompt: string;
  /** Words that would give the answer away (PR numbers, commit hashes, the fix's wording). Never in the prompt. */
  leakTerms: string[];
  /** The real change, for the oracle agent: its diff, minus the hidden test files, is the reference answer. */
  reference?: string;
  timeLimitSec: number;
  maxSteps: number;
  grade: {tests?: HiddenTests};
}

const SHA = /^[0-9a-f]{40}$/;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Checks a case's shape so a mistake fails when the cases load, not halfway through a paid run. */
export function defineCase(c: Case): Case {
  const problems: string[] = [];
  if (!ID.test(c.id))
    problems.push('id must be lowercase words joined by hyphens');
  if (!/^[\w.-]+\/[\w.-]+$/.test(c.repo.name))
    problems.push('repo.name must be owner/name');
  if (!SHA.test(c.repo.base))
    problems.push('repo.base must be a full 40-character commit hash');
  if (c.reference !== undefined && !SHA.test(c.reference))
    problems.push('reference must be a full 40-character commit hash');
  if (c.grade.tests && !SHA.test(c.grade.tests.commit))
    problems.push('grade.tests.commit must be a full 40-character commit hash');
  if (!c.prompt.trim()) problems.push('prompt is empty');

  const prompt = c.prompt.toLowerCase();
  for (const term of c.leakTerms)
    if (prompt.includes(term.toLowerCase()))
      problems.push(`prompt contains leak term "${term}"`);

  if (problems.length > 0)
    throw new Error(`Case ${c.id}: ${problems.join('; ')}.`);

  return c;
}

/** Changes when anything that affects the outcome changes, so an edited case isn't read as a regression. */
export function fingerprint(c: Case): string {
  // `kind` only labels the case, so it doesn't count.
  const {kind: _, ...rest} = c;

  return createHash('sha256')
    .update(JSON.stringify(rest))
    .digest('hex')
    .slice(0, 12);
}
