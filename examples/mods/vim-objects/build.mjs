// Makes window.js from src/ with the repository's own esbuild (the one tsx brings).
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = createRequire(import.meta.url);
const {buildSync} = createRequire(here.resolve('tsx'))('esbuild');
const path = name => fileURLToPath(new URL(name, import.meta.url));

buildSync({
  entryPoints: [path('src/main.ts')],
  outfile: path('window.js'),
  bundle: true,
  format: 'iife',
  target: 'chrome130',
  charset: 'utf8',
  banner: {
    js: '// Text objects for the Vim mod of n8n Werk. Built from src/ by build.mjs; its keys are in README.md.',
  },
});

// As the commit hook would leave it, so a build of a clean checkout changes nothing. Three times, as
// formatting makes more for the linter's fixes to do.
const root = fileURLToPath(new URL('../../../', import.meta.url));

/** Runs a tool of the repository's by its script: what is in `.bin` is no program on Windows. */
const run = (name, ...args) => {
  const file = here.resolve(`${name}/package.json`);
  const script = join(dirname(file), here(file).bin[name]);
  execFileSync(process.execPath, [script, ...args, path('window.js')], {
    cwd: root,
    stdio: 'ignore',
  });
};

for (let pass = 0; pass < 3; pass++) {
  run('oxlint', '--fix');
  run('oxfmt');
}
