import {execFileSync} from 'node:child_process';

export const releasesRepo = 'n8n-io/werk';
export const mirrorReleasesRepo = 'n8n-io/werk-releases';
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

function api(repo, path, query, token) {
  const env = {...process.env};
  if (token) env.GH_TOKEN = token;

  return execFileSync(
    'gh',
    ['api', `repos/${repo}${path}`, '--paginate', '--jq', query],
    {
      encoding: 'utf8',
      env,
    },
  ).trimEnd();
}

function checkNoExistingVersion(repo, version, token) {
  // Drafts can exist without a tag, and tags without a GitHub release.
  const releases = api(repo, '/releases?per_page=100', '.[].tag_name', token);
  const tags = api(repo, '/tags?per_page=100', '.[].name', token);

  for (const tag of `${releases}\n${tags}`.split('\n')) {
    if (!tag.startsWith('v') || !stableVersion.test(tag.slice(1))) continue;

    if (compareVersions(version, tag.slice(1)) <= 0) {
      throw new Error(
        `Cannot publish v${version}. ${tag} already exists on ${repo}. Choose a higher version.`,
      );
    }
  }
}

export function checkReleaseAvailable(version) {
  const primaryToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const mirrorToken = process.env.RELEASES_REPO_TOKEN || process.env.GH_TOKEN;

  checkNoExistingVersion(releasesRepo, version, primaryToken);

  // Bridge mirror: only writers can see drafts. A failed API request must stop the release.
  if (
    api(mirrorReleasesRepo, '', '.permissions.push', mirrorToken) !== 'true'
  ) {
    throw new Error(
      `Write access to ${mirrorReleasesRepo} is required to publish.`,
    );
  }

  // Existing n8n Loop clients have repo: loop-releases baked into app-update.yml and rely on GitHub's 301 redirect.
  const redirectedRepo = api(legacyReleasesRepo, '', '.full_name', mirrorToken);

  if (redirectedRepo !== mirrorReleasesRepo) {
    throw new Error(
      `Expected ${legacyReleasesRepo} to redirect to ${mirrorReleasesRepo} (got "${redirectedRepo}"). Existing n8n Loop clients would not receive updates.`,
    );
  }

  checkNoExistingVersion(mirrorReleasesRepo, version, mirrorToken);
}
