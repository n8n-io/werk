import assert from 'node:assert/strict';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

import {
  invokeCapability,
  pushCapability,
} from '@n8n-werk/protocol/host-api/capabilities';
import {
  invokeChannels,
  pushChannels,
} from '@n8n-werk/protocol/host-api/ipc-channels';

// The renderer reaches the host only through src/renderer/src/lib/host.ts, whose `host` is typed to the portable calls
// and whose `local()` is undefined on a host that isn't on this machine. A direct `window.n8nWerk` bypasses that, and a
// remote host would then show buttons for things it can't do.
const rendererDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src/renderer/src',
);

const client = path.join(rendererDir, 'lib/host.ts');

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) yield* sourceFiles(full);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) yield full;
  }
}

const withoutComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

test('renderer code reaches the host only through lib/host', () => {
  const offenders: string[] = [];

  for (const file of sourceFiles(rendererDir)) {
    if (file === client) continue;
    if (
      /\bwindow\s*\.\s*rokura\b/.test(
        withoutComments(readFileSync(file, 'utf8')),
      )
    )
      offenders.push(path.relative(rendererDir, file));
  }

  assert.deepEqual(offenders, [], 'use host or local() from @/lib/host');
});

test('every call and push has a capability, and local-only ones exist', () => {
  // A renamed or removed channel would leave a stale name in the local-only list; the satisfies clause catches that
  // at compile time, and this checks the split isn't empty in either direction.
  const invokes = Object.keys(
    invokeChannels,
  ) as (keyof typeof invokeChannels)[];

  const pushes = Object.keys(pushChannels) as (keyof typeof pushChannels)[];

  assert.ok(invokes.some(n => invokeCapability(n) === 'local-only'));
  assert.ok(invokes.some(n => invokeCapability(n) === 'portable'));
  assert.ok(pushes.some(n => pushCapability(n) === 'local-only'));
  assert.ok(pushes.some(n => pushCapability(n) === 'portable'));
});
