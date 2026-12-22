// Single-command release for n8n Werk: triggers the Release GitHub Actions workflow so macOS,
// Linux x86_64 AppImage, CLI tarball and cloud server publish together under the same version.
// Cloud-only releases can still run locally with --cloud-only.
//
// Usage:
//   pnpm release                     # dispatch Release workflow (target=all: cloud + macOS + Linux)
//   pnpm release minor              # patch (default), minor, major or an explicit x.y.z
//   pnpm release --desktop-only      # dispatch Release workflow (target=desktop: macOS + Linux)
//   pnpm release --mac-only          # alias for --desktop-only
//   pnpm release --cloud-only        # deploy cloud server + web locally (uses current version unless bump/version given)
//   pnpm release --target=gke        # deploy cloud to legacy n8n-model-training GKE (--cloud-only)
//   pnpm release --no-infra-pr       # skip opening the n8n-io/model-training tfvars sync PR (gke target only)
//   pnpm release --dry-run           # print the workflow dispatch or run cloud preflight without publishing
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseEnv} from 'node:util';

import {resolveVersion} from './release-version.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const positional = [];
let cloudOnly = false;
let desktopOnly = false;
let noInfraPr = false;
let dryRun = false;
let target = null;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];

  if (arg === '--cloud-only') {
    cloudOnly = true;
  } else if (arg === '--mac-only' || arg === '--desktop-only') {
    desktopOnly = true;
  } else if (arg === '--no-infra-pr') {
    noInfraPr = true;
  } else if (arg === '--dry-run') {
    dryRun = true;
  } else if (arg === '--target' || arg.startsWith('--target=')) {
    const value =
      arg === '--target' ? args[++i] : arg.slice('--target='.length);

    if (
      target !== null ||
      !['gke', 'cloud-run'].includes(value?.toLowerCase())
    ) {
      console.error('Pass --target once with a value of gke or cloud-run.');
      process.exit(1);
    }

    target = value;
  } else if (arg.startsWith('-')) {
    console.error(`Unknown option: ${arg}`);
    process.exit(1);
  } else {
    if (!arg || positional.length) {
      console.error('Expected at most one non-empty bump or version.');
      process.exit(1);
    }

    positional.push(arg);
  }
}

if (cloudOnly && desktopOnly) {
  console.error('Pass at most one of --cloud-only or --desktop-only.');
  process.exit(1);
}

const run = (cmd, cmdArgs, cwd = repoRoot) => {
  console.log(`\n$ ${cmd} ${cmdArgs.join(' ')}`);
  execFileSync(cmd, cmdArgs, {cwd, stdio: 'inherit'});
};

const desktopPkgPath = join(repoRoot, 'apps/desktop/package.json');
const desktopPkg = JSON.parse(readFileSync(desktopPkgPath, 'utf8'));
const previousVersion = desktopPkg.version;
const bump = positional[0] ?? (cloudOnly ? previousVersion : 'patch');
const version = resolveVersion(previousVersion, bump);

if (cloudOnly) {
  console.log(`n8n Werk release ${previousVersion} -> ${version} (cloud)`);

  const cloudArgs = [join(repoRoot, 'scripts/release-cloud.mjs'), version];
  if (target) cloudArgs.push(`--target=${target}`);
  if (noInfraPr) cloudArgs.push('--no-infra-pr');
  if (dryRun) cloudArgs.push('--dry-run');

  run(process.execPath, cloudArgs);
  process.exit(0);
}

// Match the local macOS script's dotenv precedence without forwarding local secrets.
let {WERK_RELEASE_NOTES, LOOP_RELEASE_NOTES} = process.env;

for (const file of [
  'apps/desktop/.env.local',
  'apps/desktop/.env',
  '.env.local',
  '.env',
]) {
  const path = join(repoRoot, file);
  if (!existsSync(path)) continue;
  const env = parseEnv(readFileSync(path, 'utf8'));
  WERK_RELEASE_NOTES ??= env.WERK_RELEASE_NOTES;
  LOOP_RELEASE_NOTES ??= env.LOOP_RELEASE_NOTES;
}

if (WERK_RELEASE_NOTES || LOOP_RELEASE_NOTES) {
  console.error(
    'The Release workflow cannot read local WERK_RELEASE_NOTES or LOOP_RELEASE_NOTES files. Unset them to use generated notes.',
  );

  process.exit(1);
}

if (target || noInfraPr) {
  console.error(
    '--target and --no-infra-pr are only supported with --cloud-only.',
  );

  process.exit(1);
}

const workflowTarget = desktopOnly ? 'desktop' : 'all';
const dispatchArgs = [
  'workflow',
  'run',
  'release.yml',
  '--ref',
  'main',
  '-f',
  `target=${workflowTarget}`,
];

// Resolve relative bumps against main, not the local checkout.
if (bump !== 'patch') dispatchArgs.push('-f', `version=${bump}`);

if (dryRun) {
  console.log(`Dry run: would run: gh ${dispatchArgs.join(' ')}`);
  process.exit(0);
}

run('gh', dispatchArgs);
console.log(
  `\nDispatched Release workflow (target=${workflowTarget}) on main so macOS and Linux publish together.`,
);
