import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {after, before, test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

/**
 * Voice's hands on the real window. Every thread's menu looks the same, so only the page itself can show whether a yes
 * said about one thread is taken for another.
 */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const WERKCTL = join(ROOT, '.agents/skills/verify-werk/werkctl.mjs');
const run = promisify(execFile);

async function werkctl<T = Record<string, unknown>>(
  ...args: string[]
): Promise<T> {
  const {stdout} = await run(
    process.execPath,
    [WERKCTL, ...args, '--task', 'voice-consent-e2e'],
    {cwd: ROOT, maxBuffer: 32 * 1024 * 1024},
  ).catch((err: {stdout?: string; message: string}) => {
    throw new Error(`werkctl ${args.join(' ')}: ${err.stdout || err.message}`);
  });

  return JSON.parse(stdout) as T;
}

const inPage = async <T>(js: string): Promise<T> =>
  (await werkctl<{value: T}>('eval', `(async () => { ${js} })()`)).value;

/** The threads in the sidebar. The fake model gives them all the same name. */
const ROWS = `window.voice.lines().filter(l => l.includes('"Fake title" in "THREADS"'))`;
const threads = () => inPage<number>(`return ${ROWS}.length;`);

/** Opens the menu of the nth thread, as a right-click does. */
const openMenu = (nth: number) =>
  inPage(`await window.voice.act('menu', ${ROWS}[${nth}], 1, false);`);

const closeMenu = () =>
  inPage("await window.voice.act('close', '', 1, false);");

/** Presses Archive in the open menu as a step that needs a yes, in the given spoken turn. */
const archive = (turn: number, yes: boolean) =>
  inPage<{ok: boolean; needsYes?: string}>(`
    const line = window.voice.lines().find(l => l.includes('menuitem "Archive'));
    return window.voice.act('press', line, ${turn}, ${yes});
  `);

/** Names come a moment after the first answer, and an archived thread leaves the list a moment after the press. */
async function listed(count: number): Promise<void> {
  for (let i = 0; i < 50 && (await threads()) !== count; i++) await wait(200);
  assert.equal(await threads(), count);
}

before(async () => {
  await werkctl('launch', '--fresh');
  await werkctl('seed', 'project', 'demo');

  for (const message of ['one', 'two', 'three']) {
    await werkctl('press', 'Meta+N');
    await werkctl('send', message);
    await werkctl('wait-settle', '--timeout', '20000');
  }

  await inPage(`
    const {createVoiceScreen} = await import('/src/features/voice/screen-control.ts');
    const screen = createVoiceScreen();
    const settle = () => new Promise(resolve => setTimeout(resolve, 400));
    window.voice = {
      lines: () => screen.look().split('\\n').filter(l => l.startsWith('#')),
      act: async (op, line, turn, confirmed) => {
        const name = /"([^"]*)"/.exec(line)?.[1] ?? '';
        const result = await screen.act({op, target: line.split(' ')[0], name, text: '', risky: op === 'press'}, {turn, confirmed});
        await settle();
        return result;
      },
    };
  `);
});

after(async () => {
  await werkctl('cleanup');
});

test('a yes about one thread is not taken for another with the same name', async () => {
  await listed(3);

  await openMenu(1);
  assert.ok((await archive(1, false)).needsYes, 'it asks first');
  await closeMenu();

  await openMenu(2);
  const other = await archive(2, true);
  assert.ok(other.needsYes, 'the yes was about another thread');
  await wait(500);
  await closeMenu();
  assert.equal(await threads(), 3, 'nothing was archived');
});

test('a yes counts for the thread it was said about, once', async () => {
  await openMenu(1);
  assert.ok((await archive(3, false)).needsYes);
  assert.equal((await archive(4, true)).ok, true);
  await listed(2);

  await openMenu(1);
  assert.ok((await archive(4, true)).needsYes, 'the same yes is used up');
  await closeMenu();
});
