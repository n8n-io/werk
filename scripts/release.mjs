// Single-command release for n8n Werk: releases cloud server + web and macOS desktop (with the CLI's tarball among its
// release assets) in parallel with the same version.
// Version is resolved once from apps/desktop/package.json (patch by default, or minor / major / x.y.z).
//
// Usage:
//   pnpm release                     # patch bump (e.g. 0.1.39 -> 0.1.40): cloud + Mac in parallel
//   pnpm release minor               # minor bump: cloud + Mac in parallel
//   pnpm release 0.1.40              # explicit version: cloud + Mac in parallel
//   pnpm release --cloud-only        # cloud server + web only (uses current version unless bump/version given)
//   pnpm release --mac-only          # macOS desktop only (same as apps/desktop pnpm release:mac)
//   pnpm release --target=gke        # deploy cloud to legacy n8n-model-training GKE (default: cloud-run)
//   pnpm release --no-infra-pr       # skip opening the n8n-io/model-training tfvars sync PR (gke target only)
//   pnpm release --dry-run           # run preflight checks for cloud and Mac without publishing
import {execFileSync, spawn} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {checkReleaseAvailable, resolveVersion} from './release-version.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const notaryProfile = process.env.APPLE_KEYCHAIN_PROFILE || 'rokura-notary';

const args = process.argv.slice(2);
const positional = [];
let cloudOnly = false;
let macOnly = false;
let noInfraPr = false;
let dryRun = false;
let target = null;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];

  if (arg === '--cloud-only') {
    cloudOnly = true;
  } else if (arg === '--mac-only') {
    macOnly = true;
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

if (cloudOnly && macOnly) {
  console.error('Pass at most one of --cloud-only or --mac-only.');
  process.exit(1);
}

const runCloud = !macOnly;
const runMac = !cloudOnly;

const works = (cmd, cmdArgs) => {
  try {
    execFileSync(cmd, cmdArgs, {stdio: 'ignore'});

    return true;
  } catch {
    return false;
  }
};

const run = (cmd, cmdArgs, cwd = repoRoot) => {
  console.log(`\n$ ${cmd} ${cmdArgs.join(' ')}`);
  execFileSync(cmd, cmdArgs, {cwd, stdio: 'inherit'});
};

const formatDuration = ms => {
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);

  return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
};

const pipePrefixed = (stream, dest, prefix) => {
  let buf = '';

  stream.on('data', chunk => {
    buf += chunk.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';

    for (const line of lines) {
      dest.write(`${prefix}${line}\n`);
    }
  });

  stream.on('end', () => {
    if (buf.length > 0) {
      dest.write(`${prefix}${buf}\n`);
      buf = '';
    }
  });
};

const runParallel = (label, cmd, cmdArgs, {cwd = repoRoot, env = {}} = {}) =>
  new Promise(resolve => {
    const started = Date.now();
    const prefix = `[${label}] `;
    process.stdout.write(`${prefix}$ ${cmd} ${cmdArgs.join(' ')}\n`);

    const child = spawn(cmd, cmdArgs, {
      cwd,
      env: {...process.env, ...env},
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    pipePrefixed(child.stdout, process.stdout, prefix);
    pipePrefixed(child.stderr, process.stderr, prefix);

    child.on('error', err => {
      process.stderr.write(`${prefix}${err.message}\n`);
      resolve({label, code: 1, elapsedMs: Date.now() - started});
    });

    child.on('close', code => {
      resolve({label, code: code ?? 1, elapsedMs: Date.now() - started});
    });
  });

// Resolve target version once from apps/desktop/package.json so cloud and Mac share it.
const desktopPkgPath = join(repoRoot, 'apps/desktop/package.json');
const desktopPkg = JSON.parse(readFileSync(desktopPkgPath, 'utf8'));
const previousVersion = desktopPkg.version;
const bump = positional[0] ?? (cloudOnly ? previousVersion : 'patch');
const version = resolveVersion(previousVersion, bump);

// Preflight everything up front so a missing credential on either side never leaves the other half-released.
if (runMac) {
  if (
    !works('xcrun', [
      'notarytool',
      'history',
      '--keychain-profile',
      notaryProfile,
    ])
  ) {
    console.error(
      `No notary credentials under keychain profile "${notaryProfile}". Run once:\n` +
        `  xcrun notarytool store-credentials ${notaryProfile} --apple-id <apple-id> --team-id GRHFXT3RL9`,
    );

    process.exit(1);
  }

  checkReleaseAvailable(version);
}

console.log(
  `n8n Werk release ${previousVersion} -> ${version} ` +
    `(${[runCloud && 'cloud', runMac && 'mac'].filter(Boolean).join(' + ')})`,
);

const cloudBaseArgs = [join(repoRoot, 'scripts/release-cloud.mjs'), version];

if (target) cloudBaseArgs.push(`--target=${target}`);
if (noInfraPr) cloudBaseArgs.push('--no-infra-pr');

if (dryRun) {
  if (runCloud) {
    run(process.execPath, [...cloudBaseArgs, '--dry-run']);
  }

  if (runMac) {
    console.log(`\nDry run: Mac preflight passed for v${version}.`);
  }

  process.exit(0);
}

if (runCloud && runMac) {
  // Run cloud preflight before bumping package.json or kicking off parallel builds.
  run(process.execPath, [...cloudBaseArgs, '--dry-run']);

  // Bump apps/desktop/package.json once before spawning both jobs so cloud's build:web and Mac's
  // electron-vite build see the same version with no file-write race.
  if (desktopPkg.version !== version) {
    desktopPkg.version = version;
    writeFileSync(desktopPkgPath, `${JSON.stringify(desktopPkg, null, 2)}\n`);
  }

  const started = Date.now();
  console.log('\nStarting cloud and Mac releases in parallel...\n');

  const results = await Promise.all([
    runParallel('cloud', process.execPath, cloudBaseArgs),
    runParallel(
      'mac',
      process.execPath,
      [join(repoRoot, 'scripts/release-mac.mjs'), version],
      {
        cwd: join(repoRoot, 'apps/desktop'),
        env: {LOOP_PREVIOUS_VERSION: previousVersion},
      },
    ),
  ]);

  console.log(
    `\nRelease summary (total ${formatDuration(Date.now() - started)}):`,
  );

  for (const r of results) {
    const status = r.code === 0 ? 'ok' : `failed (exit ${r.code})`;
    console.log(`  - ${r.label}: ${status} in ${formatDuration(r.elapsedMs)}`);
  }

  if (results.some(r => r.code !== 0)) {
    process.exit(1);
  }
} else if (runCloud) {
  run(process.execPath, cloudBaseArgs);
} else if (runMac) {
  run(
    process.execPath,
    [join(repoRoot, 'scripts/release-mac.mjs'), version],
    join(repoRoot, 'apps/desktop'),
  );
}
