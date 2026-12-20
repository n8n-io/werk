// Releases a new version of the macOS app: bumps the version, builds a signed, notarized and stapled DMG and update
// zip, checks them with Gatekeeper, and publishes them to github.com/n8n-io/werk-releases with the CLI's tarball
// (`npm uninstall -g @n8n-loop/cli && npm install -g werk-cli-<version>.tgz`). Installed apps pick the release up from there by themselves
// (src/main/updater.ts).
//
// Run with `pnpm release:mac` (patch bump), `pnpm release:mac minor`, `pnpm release:mac major` or `pnpm release:mac 1.2.3`.
// One-time setup: xcrun notarytool store-credentials rokura-notary --apple-id <id> --team-id GRHFXT3RL9, and `gh auth login`.
// Override the notary profile with APPLE_KEYCHAIN_PROFILE. Release notes list the commits since the last release (shown in
// Settings › Updates); pass LOOP_RELEASE_NOTES=<file> to write them yourself.
import {execFile, execFileSync} from 'node:child_process';
import {copyFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseEnv, promisify} from 'node:util';

import {finalizeMacMetadata} from './release-mac-metadata.mjs';
import {
  checkReleaseAvailable,
  releasesRepo,
  resolveVersion,
} from './release-version.mjs';

const execFileAsync = promisify(execFile);

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(repoRoot, 'apps/desktop');

// Load local gitignored .env files (most specific first, without overriding explicit shell env vars)
// so release credentials like POSTHOG_CLI_API_KEY and APPLE_KEYCHAIN_PROFILE work automatically.
for (const envPath of [
  join(root, '.env.local'),
  join(root, '.env'),
  join(repoRoot, '.env.local'),
  join(repoRoot, '.env'),
]) {
  if (!existsSync(envPath)) continue;

  for (const [key, val] of Object.entries(
    parseEnv(readFileSync(envPath, 'utf8')),
  )) {
    if (process.env[key] === undefined && val !== undefined) {
      process.env[key] = val;
    }
  }
}

const hasAppleIdNotary = Boolean(
  process.env.APPLE_ID &&
  process.env.APPLE_APP_SPECIFIC_PASSWORD &&
  process.env.APPLE_TEAM_ID,
);

const profile = process.env.APPLE_KEYCHAIN_PROFILE || 'rokura-notary';
const notaryAuthArgs = hasAppleIdNotary
  ? [
      '--apple-id',
      process.env.APPLE_ID,
      '--password',
      process.env.APPLE_APP_SPECIFIC_PASSWORD,
      '--team-id',
      process.env.APPLE_TEAM_ID,
    ]
  : ['--keychain-profile', profile];

const formatArgs = args =>
  args.map((arg, i) => (args[i - 1] === '--password' ? '***' : arg)).join(' ');

const run = (cmd, args, env = {}) => {
  console.log(`\n$ ${cmd} ${formatArgs(args)}`);
  execFileSync(cmd, args, {
    cwd: root,
    stdio: 'inherit',
    env: {...process.env, ...env},
  });
};

const works = (cmd, args) => {
  try {
    execFileSync(cmd, args, {stdio: 'ignore'});

    return true;
  } catch {
    return false;
  }
};

if (!works('xcrun', ['notarytool', 'history', ...notaryAuthArgs])) {
  console.error(
    hasAppleIdNotary
      ? 'Apple notary credentials (APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID) failed verification.'
      : `No notary credentials under keychain profile "${profile}". Run once:\n` +
          `  xcrun notarytool store-credentials ${profile} --apple-id <apple-id> --team-id GRHFXT3RL9`,
  );

  process.exit(1);
}

// The next version: installed apps only update to a higher one.
const pkgPath = join(root, 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
const version = resolveVersion(pkg.version, process.argv[2]);
checkReleaseAvailable(version);

/**
 * The commits since the previous release, one per line. The previous release starts at the commit that bumped
 * package.json to its version; there are no tags to go by.
 */
const releaseNotes = previous => {
  const file = process.env.WERK_RELEASE_NOTES || process.env.LOOP_RELEASE_NOTES;
  if (file) return readFileSync(file, 'utf8').trim();
  const git = args =>
    execFileSync('git', args, {cwd: root, encoding: 'utf8'}).trim();

  try {
    const since = git([
      'log',
      `-S"version": "${previous}"`,
      '--format=%H',
      '--',
      'package.json',
    ])
      .split('\n')
      .at(-1);

    const changes = since
      ? git(['log', `${since}..HEAD`, '--no-merges', '--format=- %s'])
      : '';

    const cliUpgradeNote =
      '\n\n### CLI upgrade\n\nIf you previously installed `@n8n-loop/cli` globally, uninstall it before installing `werk-cli-' +
      version +
      '.tgz` so npm can replace the `loop` bin:\n\n```sh\nnpm uninstall -g @n8n-loop/cli\nnpm install -g werk-cli-' +
      version +
      '.tgz\n```';

    if (changes) return `### What’s new\n\n${changes}${cliUpgradeNote}`;
  } catch {
    // Not a git checkout: fall back to the plain line below.
  }

  return `n8n Werk ${version} for Apple Silicon Macs.`;
};

const previousVersion =
  process.env.WERK_PREVIOUS_VERSION ||
  process.env.LOOP_PREVIOUS_VERSION ||
  pkg.version;

const notes = releaseNotes(previousVersion);
console.log(`Releasing ${previousVersion} -> ${version}\n\n${notes}`);

if (pkg.version !== version) {
  pkg.version = version;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
}

// The CLI, at the same version (apps/cli/scripts/package.mjs reads it from this package.json): one tarball for every
// platform, as npm installs its native dependencies where it lands.
run('pnpm', ['--filter', '@n8n-werk/cli', 'package']);
const cli = join(repoRoot, 'apps/cli/out', `werk-cli-${version}.tgz`);

const dist = join(root, 'dist');
const dmg = join(dist, `n8n-Werk-${version}-mac.dmg`);
const zip = join(dist, `n8n-Werk-${version}-mac.zip`);
const app = join(dist, 'mac-arm64', 'n8n Werk.app');

// Builds, signs and notarizes the app, then signs the DMG (dmg.sign in electron-builder.yml) and writes the zip and
// latest-mac.yml that installed apps update from. Uploading is done below, once the DMG is notarized too.
run('pnpm', ['exec', 'electron-vite', 'build'], {
  N8N_WERK_RELEASE_BUILD: '1',
  N8N_LOOP_RELEASE_BUILD: '1',
});

const posthogCliKey =
  process.env.POSTHOG_CLI_API_KEY || process.env.POSTHOG_CLI_TOKEN;

if (posthogCliKey) {
  const posthogEnv = {
    POSTHOG_CLI_API_KEY: posthogCliKey,
    POSTHOG_CLI_PROJECT_ID: process.env.POSTHOG_CLI_PROJECT_ID || '393382',
  };

  const posthogHost = process.env.POSTHOG_CLI_HOST || 'https://eu.posthog.com';
  const envWithPosthog = {...process.env, ...posthogEnv};

  const runPosthog = async args => {
    console.log(`\n$ pnpm exec posthog-cli ${args.join(' ')}`);
    const {stdout, stderr} = await execFileAsync(
      'pnpm',
      ['exec', 'posthog-cli', ...args],
      {cwd: root, env: envWithPosthog},
    );

    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
  };

  await Promise.all(
    [join(root, 'out', 'main'), join(root, 'out', 'renderer')].map(
      async dir => {
        await runPosthog([
          '--host',
          posthogHost,
          'sourcemap',
          'inject',
          '-d',
          dir,
          '--release-name',
          'n8n-werk',
          '--release-version',
          version,
        ]);

        await runPosthog([
          '--host',
          posthogHost,
          'sourcemap',
          'upload',
          '-d',
          dir,
          '--release-name',
          'n8n-werk',
          '--release-version',
          version,
          '--delete-after',
        ]);
      },
    ),
  );
} else {
  console.log(
    '\nSkipping PostHog source map upload (set POSTHOG_CLI_API_KEY or POSTHOG_CLI_TOKEN to enable).',
  );
}

run(
  'pnpm',
  ['exec', 'electron-builder', '--mac', '--publish', 'never'],
  hasAppleIdNotary ? {} : {APPLE_KEYCHAIN_PROFILE: profile},
);

// The DMG is a separate artifact: notarize and staple it so it passes offline Gatekeeper checks.
run('xcrun', ['notarytool', 'submit', dmg, ...notaryAuthArgs, '--wait']);

run('xcrun', ['stapler', 'staple', dmg]);

run('spctl', ['-a', '-vv', '-t', 'exec', app]);
run('spctl', ['-a', '-vv', '-t', 'install', dmg]);

// Copies under fixed names so /releases/latest/download/n8n-Werk-mac.dmg (and legacy Loop-mac.dmg links) always point at the newest one.
const latestDmg = join(dist, 'n8n-Werk-mac.dmg');
const legacyLatestDmg = join(dist, 'Loop-mac.dmg');
copyFileSync(dmg, latestDmg);
copyFileSync(dmg, legacyLatestDmg);

const legacyCli = join(repoRoot, 'apps/cli/out', `loop-cli-${version}.tgz`);
copyFileSync(cli, legacyCli);

const manifest = join(dist, 'latest-mac.yml');
const files = [
  dmg,
  latestDmg,
  legacyLatestDmg,
  zip,
  `${zip}.blockmap`,
  manifest,
  cli,
  legacyCli,
];

for (const f of files) {
  if (!existsSync(f)) {
    console.error(`Missing build output: ${f}`);
    process.exit(1);
  }
}

await finalizeMacMetadata({manifest, version, dmg, zip});

run('gh', [
  'release',
  'create',
  `v${version}`,
  ...files,
  '--repo',
  releasesRepo,
  '--title',
  `n8n Werk ${version}`,
  '--notes',
  notes,
  '--latest',
]);

const link = `https://github.com/${releasesRepo}/releases/latest/download/n8n-Werk-mac.dmg`;
console.log(
  `\nReleased ${version}. Installed apps update within 30 minutes.\n` +
    `Download link for new users: ${link}\n` +
    `Commit the version bump in apps/desktop/package.json.`,
);
