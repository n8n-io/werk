// Makes window.js from src/ with the repository's own esbuild (the one tsx brings).
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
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

// As the commit hook would leave it, so a build of a clean checkout changes nothing. Twice, as formatting makes more
// for the linter's fixes to do.
const root = here.resolve('tsx').split('/node_modules/')[0];
const tidy = [['oxlint', '--fix'], ['oxfmt']];
for (const [tool, ...args] of [...tidy, ...tidy, ...tidy])
  execFileSync(
    `${root}/node_modules/.bin/${tool}`,
    [...args, path('window.js')],
    {cwd: root, stdio: 'ignore'},
  );
