// Builds n8n Werk Control, the helper voice uses in other Mac apps, into native/mac-control/dist. The release build
// signs it again with the app. macOS ties the Accessibility permission to the signature. To keep the permission between
// dev builds, set WERK_CONTROL_IDENTITY (and WERK_CONTROL_KEYCHAIN) to a self-signed certificate. One from an Apple
// developer team doesn't work here: the helper then answers only to an n8n Werk signed by the same team, and a dev
// build runs in a stock Electron.
import {execFileSync} from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.platform !== 'darwin') {
  console.log('n8n Werk Control is only built on a Mac.');
  process.exit(0);
}

const desktop = dirname(dirname(fileURLToPath(import.meta.url)));
const root = join(desktop, 'native', 'mac-control');
const {version} = JSON.parse(
  readFileSync(join(desktop, 'package.json'), 'utf8'),
);

const swift = ['build', '-c', 'release', '--disable-sandbox'];
const run = (file, args, opts = {}) =>
  execFileSync(file, args, {cwd: root, stdio: 'inherit', ...opts});

run('swift', [...swift, '--product', 'MacControl']);

const bin = run('swift', [...swift, '--show-bin-path'], {
  stdio: 'pipe',
  encoding: 'utf8',
}).trim();

const bundle = join(root, 'dist', 'n8n Werk Control.app');
rmSync(join(root, 'dist'), {recursive: true, force: true});
mkdirSync(join(bundle, 'Contents', 'MacOS'), {recursive: true});
copyFileSync(
  join(bin, 'MacControl'),
  join(bundle, 'Contents', 'MacOS', 'MacControl'),
);

const entries = {
  CFBundleIdentifier: 'com.riqwan.rokura.control',
  CFBundleName: 'n8n Werk Control',
  CFBundleExecutable: 'MacControl',
  CFBundlePackageType: 'APPL',
  CFBundleShortVersionString: version,
  CFBundleVersion: version,
  LSMinimumSystemVersion: '14.0',
};

writeFileSync(
  join(bundle, 'Contents', 'Info.plist'),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${Object.entries(entries)
  .map(([key, value]) => `<key>${key}</key><string>${value}</string>`)
  .join('\n')}
<key>LSUIElement</key><true/>
</dict></plist>
`,
);

const keychain = process.env.WERK_CONTROL_KEYCHAIN;

run('codesign', [
  '--force',
  ...(keychain ? ['--keychain', keychain] : []),
  '--sign',
  process.env.WERK_CONTROL_IDENTITY ?? '-',
  bundle,
]);

console.log(`Built ${bundle}`);
