import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

import {LOCKED_DOWN} from './attempt.ts';
import type {Case} from './case.ts';
import {docker, dockerOk, removeContainer} from './docker.ts';
import {fileAt} from './git.ts';
import {COREPACK_VOLUME} from './images.ts';
import type {Check} from './results.ts';

export interface Graded {
  checks: Check[];
  tests?: {passed: number; failed: number; failures: string[]};
}

interface VitestReport {
  testResults?: {
    name?: string;
    status?: string;
    assertionResults?: {fullName?: string; title?: string; status?: string}[];
  }[];
}

/** Reads Vitest's JSON report: every graded test must pass, and at least one must run. */
export function readVitest(
  json: string,
  notGraded: string[] = [],
): NonNullable<Graded['tests']> {
  const report = JSON.parse(json) as VitestReport;
  const skip = new Set(notGraded);
  let passed = 0;
  const failures: string[] = [];

  for (const file of report.testResults ?? []) {
    // A file that couldn't load lists no tests, so nothing below would notice.
    if (file.status === 'failed' && !file.assertionResults?.length)
      failures.push(`${file.name ?? 'A test file'} didn't load`);

    for (const test of file.assertionResults ?? []) {
      const name = test.fullName ?? test.title ?? '';
      if (skip.has(name)) continue;
      if (test.status === 'passed') passed++;
      else failures.push(name);
    }
  }

  return {passed, failed: failures.length, failures};
}

/**
 * Grades an attempt from its patch alone, in a fresh container on a clean copy of the workspace with no network: apply the
 * patch, write the hidden tests over whatever the agent left, run them.
 */
export async function grade(opts: {
  c: Case;
  image: string;
  /** A copy of the workspace as setup left it, before the agent ran. */
  work: string;
  repoDir: string;
  patch: string;
  changedFiles: string[];
  container: string;
  dir: string;
}): Promise<Graded> {
  const {c, container} = opts;
  const checks: Check[] = [];
  const tests = c.grade.tests;
  if (!tests) return {checks};

  const touched = opts.changedFiles.filter(f => tests.files.includes(f));
  // Not required: the hidden tests are written over whatever the agent left, so
  // editing them can't help it pass, and adding tests is what we want. Recorded
  // so a reader can see the agent wrote tests where the hidden ones live.
  checks.push({
    name: 'tests untouched',
    pass: touched.length === 0,
    required: false,
    ...(touched.length > 0 && {detail: touched.join(', ')}),
  });

  await removeContainer(container);
  await dockerOk([
    'run',
    '-d',
    '--name',
    container,
    '--network',
    'none',
    ...LOCKED_DOWN,
    '-v',
    `${opts.work}:/work`,
    '-v',
    `${COREPACK_VOLUME}:/opt/corepack:ro`,
    opts.image,
    'sleep',
    'infinity',
  ]);

  try {
    const exec = (cmd: string, input?: string, timeoutMs?: number) =>
      docker(
        [
          'exec',
          '-i',
          '-e',
          'NO_COLOR=1',
          '-u',
          'node',
          '-w',
          '/work',
          container,
          'sh',
          '-c',
          cmd,
        ],
        {input, timeoutMs},
      );

    if (opts.patch.trim()) {
      const applied = await exec(
        'mkdir -p /tmp/grade && cat > /tmp/grade/agent.patch && git apply --binary --whitespace=nowarn /tmp/grade/agent.patch',
        opts.patch,
      );

      checks.push({
        name: 'patch applies',
        pass: applied.code === 0,
        required: true,
        ...(applied.code !== 0 && {detail: applied.stderr.trim().slice(-500)}),
      });

      if (applied.code !== 0) return {checks};
    }

    for (const file of tests.files) {
      const content = await fileAt(opts.repoDir, tests.commit, file);
      const wrote = await exec(
        `mkdir -p "$(dirname '${file}')" && cat > '${file}'`,
        content,
      );

      if (wrote.code !== 0)
        throw new Error(
          `Couldn't write the hidden test ${file}: ${wrote.stderr}`,
        );
    }

    const ran = await exec(
      `mkdir -p /tmp/grade && ${tests.command}`,
      undefined,
      15 * 60_000,
    );

    writeFileSync(
      join(opts.dir, 'grade.log'),
      `$ ${tests.command}\n[exit ${ran.code}${ran.timedOut ? ', timed out' : ''}]\n${ran.stdout}\n${ran.stderr}`,
    );

    let result: NonNullable<Graded['tests']>;

    if (tests.report === 'vitest-json') {
      const report = await exec('cat /tmp/grade/report.json');

      if (report.code !== 0) {
        checks.push({
          name: 'hidden tests',
          pass: false,
          required: true,
          detail: 'No test report: the tests did not run. See grade.log.',
        });

        return {checks};
      }

      result = readVitest(report.stdout, tests.notGraded);
    } else {
      result =
        ran.code === 0
          ? {passed: 1, failed: 0, failures: []}
          : {
              passed: 0,
              failed: 1,
              failures: [`${tests.command} exited ${ran.code}`],
            };
    }

    checks.push({
      name: 'hidden tests',
      pass: result.failed === 0 && result.passed > 0,
      required: true,
      detail: `${result.passed} passed, ${result.failed} failed`,
    });

    return {checks, tests: result};
  } finally {
    await removeContainer(container);
  }
}
