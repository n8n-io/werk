// Evidence: with --task <name> (or LOOPCTL_TASK), every step and screenshot lands in .n8n-loop/evidence/<name>/.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {join, relative} from 'node:path';

import {CHECKOUT} from './state.mjs';

export const EVIDENCE_ROOT = join(CHECKOUT, '.n8n-loop', 'evidence');

/** Commands that set up or read state instead of acting as a user: marked so proof can't lean on them. */
const NOT_USER_PATH = new Set([
  'eval',
  'call',
  'model',
  'profile',
  'seed',
  'requests',
]);

export function taskName(flags) {
  const raw = flags.task ?? process.env.LOOPCTL_TASK;
  if (!raw || raw === true) return null;
  const clean = String(raw)
    .toLowerCase()
    .replace(/[^\w.-]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!clean) throw new Error(`--task "${raw}" has no usable characters`);

  return clean;
}

export function taskDir(task) {
  const dir = join(EVIDENCE_ROOT, task);
  mkdirSync(dir, {recursive: true});

  return dir;
}

/** The next numbered file name in the task folder: 01-<label>.png, 02-…, shared across kinds. */
export function nextFile(task, label, ext) {
  const dir = taskDir(task);
  const n = readdirSync(dir).filter(f => /^\d{2,}-/.test(f)).length + 1;
  const safe =
    String(label || 'shot')
      .toLowerCase()
      .replace(/[^\w.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'shot';

  return join(dir, `${String(n).padStart(2, '0')}-${safe}.${ext}`);
}

export function logStep(task, command, args, result) {
  if (!task) return;
  const dir = taskDir(task);
  const entry = {
    at: new Date().toISOString(),
    command,
    args,
    userPath: !NOT_USER_PATH.has(command),
    ok: result.ok,
    ...(result.ok ? {} : {error: result.error}),
    ...(result.file ? {file: relative(dir, result.file)} : {}),
  };

  appendFileSync(join(dir, 'steps.jsonl'), JSON.stringify(entry) + '\n');
}

export function readSteps(task) {
  const file = join(taskDir(task), 'steps.jsonl');
  if (!existsSync(file)) return [];

  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l));
}

const VERDICTS = [
  'live-ui-verified',
  'unit-test-verified',
  'type-check-only',
  'blocked',
  'failed',
];

/** Writes index.md: every step in order with its file, and the verdict line when given. */
export function writeIndex(task, {verdict, note} = {}) {
  if (verdict && !VERDICTS.includes(verdict))
    throw new Error(`verdict must be one of ${VERDICTS.join(', ')}`);
  const dir = taskDir(task);
  const steps = readSteps(task);
  const lines = [`# Evidence: ${task}`, ''];

  if (verdict)
    lines.push(`**Verdict: ${verdict}**${note ? ` ${note}` : ''}`, '');

  lines.push('## Steps', '');
  steps.forEach((s, i) => {
    const args = s.args.map(a => JSON.stringify(a)).join(' ');
    const mark = s.ok ? '' : ' **failed**';
    const setup = s.userPath ? '' : ' _(setup, not a user path)_';
    lines.push(
      `${i + 1}. \`${s.command}${args ? ` ${args}` : ''}\`${setup}${mark}${s.error ? `: ${s.error}` : ''}`,
    );

    if (s.file?.endsWith('.png')) lines.push(`   ![${s.file}](${s.file})`);
    else if (s.file) lines.push(`   [${s.file}](${s.file})`);
  });

  const failed = steps.filter(s => !s.ok).length;
  lines.push(
    '',
    `${steps.length} steps, ${failed} failed, ${steps.filter(s => !s.userPath).length} setup.`,
  );

  const file = join(dir, 'index.md');
  writeFileSync(file, lines.join('\n') + '\n');

  return {file, steps: steps.length, failed};
}
