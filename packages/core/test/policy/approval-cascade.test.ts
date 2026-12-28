import assert from 'node:assert/strict';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {CoreEventInput, PermissionRule} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {ApprovalFlow} from '../../src/control/policy/approval-flow.ts';

type Asked = Extract<CoreEventInput, {type: 'approval.request'}>;
type Resolved = Extract<CoreEventInput, {type: 'approval.resolved'}>;

function makeFlow(initialRules: PermissionRule[] = []) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'werk-cascade-')));
  const sandbox = new LocalSandbox({root: dir, isolation: 'none'});
  const events: CoreEventInput[] = [];
  const rules: PermissionRule[] = [...initialRules];
  const turn = new AbortController();

  const flow = new ApprovalFlow({
    opts: {
      policy: 'ask',
      sandbox,
      permissions: {
        rules: () => rules,
        // Match production stores: saving a rule replaces any existing rule with the identical match.
        remember: next => {
          for (const rule of next) {
            const key = JSON.stringify(rule.match);
            const idx = rules.findIndex(r => JSON.stringify(r.match) === key);
            if (idx >= 0) rules[idx] = rule;
            else rules.push(rule);
          }
        },
      },
    },
    emit: e => events.push(e),
    signal: () => turn.signal,
  });

  const cleanup = () => rmSync(dir, {recursive: true, force: true});

  return {flow, events, rules, cleanup};
}

test('Always allow cascades to already-waiting sibling requests matching the saved rule', async () => {
  const {flow, events, cleanup} = makeFlow();

  try {
    const p1 = flow.request(
      {
        decision: 'ask',
        action: {
          kind: 'mcp',
          server: 'github',
          tool: 'pull_request_review_write',
          input: {body: 'Comment 1'},
        },
      },
      'call-1',
    );

    const p2 = flow.request(
      {
        decision: 'ask',
        action: {
          kind: 'mcp',
          server: 'github',
          tool: 'pull_request_review_write',
          input: {body: 'Comment 2'},
        },
      },
      'call-2',
    );

    const pOther = flow.request(
      {
        decision: 'ask',
        action: {
          kind: 'mcp',
          server: 'github',
          tool: 'delete_file',
          input: {path: 'README.md'},
        },
      },
      'call-3',
    );

    const asked = events.filter(
      (e): e is Asked => e.type === 'approval.request',
    );

    assert.equal(asked.length, 3);

    const rule: PermissionRule = {
      decision: 'allow',
      match: {kind: 'mcp', server: 'github', tool: 'pull_request_review_write'},
    };

    flow.respond(asked[0]!.requestId, {approved: true, remember: [rule]});

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.approved, true);
    assert.equal(r2.approved, true);

    // Primary card resolves first, then sibling; unrelated tool stays waiting.
    const resolved = events.filter(
      (e): e is Resolved => e.type === 'approval.resolved',
    );

    assert.deepEqual(
      resolved.map(r => [r.requestId, r.approved]),
      [
        [asked[0]!.requestId, true],
        [asked[1]!.requestId, true],
      ],
    );

    flow.respond(asked[2]!.requestId, {approved: false});
    const rOther = await pOther;
    assert.equal(rOther.approved, false);
  } finally {
    cleanup();
  }
});

test('Always allow cascade respects noRemember gates and deny rules', async () => {
  const denyRule: PermissionRule = {
    decision: 'deny',
    match: {kind: 'mcp', server: 'github', tool: 'delete_file'},
  };

  const {flow, events, cleanup} = makeFlow([denyRule]);

  try {
    const p1 = flow.request(
      {
        decision: 'ask',
        action: {
          kind: 'mcp',
          server: 'github',
          tool: 'pull_request_review_write',
          input: {body: 'Comment 1'},
        },
      },
      'call-1',
    );

    const pNoRemember = flow.request(
      {
        decision: 'ask',
        noRemember: true,
        action: {
          kind: 'mcp',
          server: 'github',
          tool: 'pull_request_review_write',
          input: {body: 'Sensitive'},
        },
      },
      'call-2',
    );

    const pDenied = flow.request(
      {
        decision: 'ask',
        action: {
          kind: 'mcp',
          server: 'github',
          tool: 'delete_file',
          input: {path: 'README.md'},
        },
      },
      'call-3',
    );

    const asked = events.filter(
      (e): e is Asked => e.type === 'approval.request',
    );

    assert.equal(asked.length, 3);

    flow.respond(asked[0]!.requestId, {
      approved: true,
      remember: [
        {
          decision: 'allow',
          match: {
            kind: 'mcp',
            server: 'github',
            tool: 'pull_request_review_write',
          },
        },
        {
          decision: 'allow',
          match: {kind: 'mcp', server: 'github', tool: '*'},
        },
      ],
    });

    const r1 = await p1;
    assert.equal(r1.approved, true);

    const resolved = events.filter(
      (e): e is Resolved => e.type === 'approval.resolved',
    );

    assert.deepEqual(
      resolved.map(r => r.requestId),
      [asked[0]!.requestId],
    );

    flow.respond(asked[1]!.requestId, {approved: false});
    flow.respond(asked[2]!.requestId, {approved: false});
    await Promise.all([pNoRemember, pDenied]);
  } finally {
    cleanup();
  }
});
