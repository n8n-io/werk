// Joins src/ into window.js with the repository's own esbuild (the one Vite brings). usage: node build.mjs
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = createRequire(join(here, '../../../package.json'));
const {build} = createRequire(root.resolve('tsx/package.json'))('esbuild');

await build({
  absWorkingDir: here,
  entryPoints: ['src/main.ts'],
  outfile: 'window.js',
  bundle: true,
  format: 'iife',
  target: 'chrome130',
  charset: 'utf8',
  legalComments: 'none',
  banner: {js: '// Made by build.mjs from src/: change that, not this.'},
  logLevel: 'warning',
});

// As the commit hook leaves it, so what is committed is what this makes. Its fixes take more than one pass to settle.
const made = () => readFileSync(join(here, 'window.js'), 'utf8');
const run = (...args) =>
  spawnSync('pnpm', ['exec', ...args, 'window.js'], {
    cwd: here,
    shell: process.platform === 'win32',
  });

for (let before = '', pass = 0; before !== made() && pass < 5; pass++) {
  before = made();
  run('oxlint', '--fix');
  run('oxfmt');
}
