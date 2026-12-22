// Actions passes presence flags so signing credentials stay in the Mac job.
if (process.argv.length > 2) throw new Error('Unexpected release arguments.');

const mac = [
  'MAC_CERTIFICATE_P12_BASE64',
  'MAC_CERTIFICATE_PASSWORD',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
  'RELEASES_REPO_TOKEN',
];

const cloud = ['GCP_WORKLOAD_IDENTITY_PROVIDER', 'GCP_RELEASE_SERVICE_ACCOUNT'];
const TARGET = process.env.TARGET === 'mac' ? 'desktop' : process.env.TARGET;

if (!['all', 'desktop', 'cloud'].includes(TARGET)) {
  throw new Error(
    'Expected a release target of all, desktop (alias: mac) or cloud.',
  );
}

const required = [
  ...(TARGET !== 'cloud' ? mac : []),
  ...(TARGET !== 'desktop' ? cloud : []),
];

const missing = required.filter(name => process.env[`HAS_${name}`] !== 'true');

if (missing.length) {
  console.error(
    `::error::Missing release configuration for ${TARGET} - ${missing.join(', ')}`,
  );

  process.exit(1);
}
