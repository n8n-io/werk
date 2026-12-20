// GitHub Actions runs this before either target can build or deploy.
import {appendFileSync, readFileSync} from 'node:fs';

import {checkReleaseAvailable, resolveVersion} from './release-version.mjs';

if (process.argv.length > 2) throw new Error('Unexpected release arguments.');

const {version: previous} = JSON.parse(
  readFileSync('apps/desktop/package.json', 'utf8'),
);

const version = resolveVersion(
  previous,
  process.env.RELEASE_VERSION || 'patch',
);

const {TARGET, GITHUB_OUTPUT} = process.env;

if (TARGET !== 'cloud') checkReleaseAvailable(version);

appendFileSync(
  GITHUB_OUTPUT,
  `previous_version=${previous}\nversion=${version}\n`,
);

console.log(`Releasing ${previous} -> ${version} (target: ${TARGET})`);
