import assert from 'node:assert/strict';
import test from 'node:test';

import {brandsByServer} from '../src/renderer/src/features/mcp/mcp-brands';

test('brandsByServer keys each logo and catalog name by server', () => {
  assert.deepEqual(
    brandsByServer([
      {name: 'github', icon: 'github.svg', catalogName: 'GitHub'},
      {name: 'n8n-staging', icon: 'n8n.svg'},
    ]),
    {
      github: {icon: 'github.svg', catalogName: 'GitHub'},
      'n8n-staging': {icon: 'n8n.svg', catalogName: undefined},
    },
  );
});

test('brandsByServer keeps a server that has neither a logo nor a catalog name', () => {
  assert.deepEqual(brandsByServer([{name: 'my-notes'}]), {
    'my-notes': {icon: undefined, catalogName: undefined},
  });
});
