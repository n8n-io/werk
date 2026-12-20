// Single-command release for n8n Werk: triggers the Release GitHub Actions workflow so macOS,
// Linux x86_64 AppImage, CLI tarball and cloud server publish together under the same version.
// Cloud-only releases can still run locally with --cloud-only.
//
// Usage:
//   pnpm release                     # dispatch Release workflow (target=all: cloud + macOS + Linux)
//   pnpm release --desktop-only      # dispatch Release workflow (target=desktop: macOS + Linux)
//   pnpm release --mac-only          # alias for --desktop-only
//   pnpm release --cloud-only        # deploy cloud server + web locally (uses current version unless bump/version given)
//   pnpm release --target=gke        # deploy cloud to legacy n8n-model-training GKE (--cloud-only)
//   pnpm release --no-infra-pr       # skip opening the n8n-io/model-training tfvars sync PR (gke target only)
//   pnpm release --dry-run           # print the workflow dispatch or run cloud preflight without publishing
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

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
  } else if (arg === '--target') {
    target = args[++i] ?? '';
  } else if (arg.startsWith('--target=')) {
    target = arg.slice('--target='.length);
  } else if (arg.startsWith('--')) {
    console.error(`Unknown option: ${arg}`);
    process.exit(1);
  } else {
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

if (cloudOnly) {
  const desktopPkgPath = join(repoRoot, 'apps/desktop/package.json');
  const desktopPkg = JSON.parse(readFileSync(desktopPkgPath, 'utf8'));
  const previousVersion = desktopPkg.version;
  const bump = positional[0] ?? previousVersion;
  const version = resolveVersion(previousVersion, bump);

  console.log(`n8n Werk release ${previousVersion} -> ${version} (cloud)`);

  const cloudArgs = [join(repoRoot, 'scripts/release-cloud.mjs'), version];
  if (target) cloudArgs.push(`--target=${target}`);
  if (noInfraPr) cloudArgs.push('--no-infra-pr');
  if (dryRun) cloudArgs.push('--dry-run');

  run(process.execPath, cloudArgs);
  process.exit(0);
}

if (positional.length > 0 && positional[0] !== 'patch') {
  console.error(
    'Desktop releases run via the Release workflow on main, which always bumps the patch version.',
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

if (dryRun) {
  console.log(`Dry run: would run: gh ${dispatchArgs.join(' ')}`);
  process.exit(0);
}

run('gh', dispatchArgs);
console.log(
  `\nDispatched Release workflow (target=${workflowTarget}) on main so macOS and Linux publish together.`,
);
