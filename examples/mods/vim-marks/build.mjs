// Makes window.js, the one plain script the app runs, from src/. Uses the esbuild the repository already has.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const fromDesktop = createRequire(
  new URL('../../../apps/desktop/package.json', import.meta.url),
);

const {build} = createRequire(fromDesktop.resolve('vite/package.json'))(
  'esbuild',
);

const out = fileURLToPath(new URL('window.js', import.meta.url));

await build({
  // So that the paths in window.js are the same wherever this is run from.
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: [fileURLToPath(new URL('src/main.ts', import.meta.url))],
  outfile: out,
  bundle: true,
  format: 'iife',
  target: 'chrome140',
  charset: 'utf8',
  legalComments: 'none',
  banner: {js: '// Built from src/ by build.mjs: change that and build again.'},
});

// As the repository's commit hook would leave it, so committing changes nothing. A fix can call for another, so
// until it stays the same.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const fromHere = createRequire(import.meta.url);

/** Runs a tool of the repository's by its script: what is in `.bin` is no program on Windows. */
const run = (name, ...args) => {
  const file = fromHere.resolve(`${name}/package.json`);
  const script = join(dirname(file), fromHere(file).bin[name]);
  execFileSync(process.execPath, [script, ...args, out], {
    cwd: root,
    stdio: 'inherit',
  });
};

let before;

do {
  before = readFileSync(out, 'utf8');

  run('oxlint', '--fix', '--silent');
  run('oxfmt');
} while (readFileSync(out, 'utf8') !== before);
