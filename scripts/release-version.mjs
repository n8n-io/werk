import {execFileSync} from 'node:child_process';

export const releasesRepo = 'n8n-io/werk-releases';
export const legacyReleasesRepo = 'n8n-io/loop-releases';

const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parts(version) {
  if (typeof version !== 'string' || !stableVersion.test(version)) {
    throw new Error(
      `Expected a release version in x.y.z format, got "${version}".`,
    );
  }

  const numbers = version.split('.').map(Number);

  if (!numbers.every(Number.isSafeInteger)) {
    throw new Error(`Version component out of range in "${version}".`);
  }

  return numbers;
}

function compareVersions(a, b) {
  const left = parts(a);
  const right = parts(b);

  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

export function resolveVersion(current, input = 'patch') {
  const [major, minor, patch] = parts(current);
  let version = input;
  if (input === 'major') version = `${major + 1}.0.0`;
  if (input === 'minor') version = `${major}.${minor + 1}.0`;
  if (input === 'patch') version = `${major}.${minor}.${patch + 1}`;

  // A combined release writes the version before passing it to the individual jobs.
  if (compareVersions(version, current) < 0) {
    throw new Error(
      `Version ${version} is older than the package version ${current}.`,
    );
  }

  return version;
}

function api(path, query) {
  return execFileSync(
    'gh',
    ['api', `repos/${releasesRepo}${path}`, '--paginate', '--jq', query],
    {
      encoding: 'utf8',
    },
  ).trimEnd();
}

export function checkReleaseAvailable(version) {
  // Only writers can see drafts. A failed API request must stop the release.
  if (api('', '.permissions.push') !== 'true') {
    throw new Error(`Write access to ${releasesRepo} is required to publish.`);
  }

  // Existing n8n Loop clients have repo: loop-releases baked into app-update.yml and rely on GitHub's 301 redirect.
  const redirectedRepo = execFileSync(
    'gh',
    ['api', `repos/${legacyReleasesRepo}`, '--jq', '.full_name'],
    {encoding: 'utf8'},
  ).trim();

  if (redirectedRepo !== releasesRepo) {
    throw new Error(
      `Expected ${legacyReleasesRepo} to redirect to ${releasesRepo} (got "${redirectedRepo}"). Existing n8n Loop clients would not receive updates.`,
    );
  }

  // Drafts can exist without a tag, and tags without a GitHub release.
  const releases = api('/releases?per_page=100', '.[].tag_name');
  const tags = api('/tags?per_page=100', '.[].name');

  for (const tag of `${releases}\n${tags}`.split('\n')) {
    if (!tag.startsWith('v') || !stableVersion.test(tag.slice(1))) continue;

    if (compareVersions(version, tag.slice(1)) <= 0) {
      throw new Error(
        `Cannot publish v${version}. ${tag} already exists on ${releasesRepo}. Choose a higher version.`,
      );
    }
  }
}
