import assert from 'node:assert/strict';
import {mkdtempSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import type {ApprovalPolicy, PermissionRule} from '@n8n-werk/protocol';
import type {FlowItem} from '@n8n-werk/protocol/host-api/flows';
import {LocalSandbox} from '@n8n-werk/sandbox';

import type {AppContext} from '../src/app-context.ts';
import {runCheck} from '../src/flows/checks.ts';

const node = JSON.stringify(process.execPath);
const item = {workspaceId: 'p1', threadId: 't1'} as FlowItem;

function setup(
  opts: {
    policy?: ApprovalPolicy;
    rules?: PermissionRule[];
    stageRules?: PermissionRule[];
  } = {},
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'flow-checks-')));
  const sandbox = new LocalSandbox({root: dir, isolation: 'none'});
  const ran: {unsandboxed?: boolean}[] = [];
  const exec = sandbox.exec.bind(sandbox);

  Object.assign(sandbox, {
    canEscalate: true,
    exec: (command: string, o: object) => {
      ran.push(o);

      return exec(command, {...o, unsandboxed: false});
    },
  });

  const ctx = {
    runtime: () => ({sandbox}),
    settings: {policy: 'auto', rules: opts.rules ?? []},
    store: {thread: () => ({policy: opts.policy})},
  } as unknown as AppContext;

  return {
    dir,
    ran,
    check: (command: string, signal = new AbortController().signal) =>
      runCheck(ctx, item, command, {
        signal,
        stageRules: opts.stageRules ?? [],
      }),
  };
}

test("a check runs in the task's folder, and only its exit code counts", async () => {
  const {dir, check} = setup();
  writeFileSync(
    join(dir, 'lies.js'),
    "console.log('All tests passed'); process.exit(3)",
  );

  const failed = await check(`${node} lies.js`);
  assert.equal(failed.ok, false);
  assert.equal(failed.exitCode, 3);
  assert.equal(failed.output, 'All tests passed');

  writeFileSync(join(dir, 'fine.js'), "console.error('a warning')");
  const passed = await check(`${node} fine.js`);
  assert.equal(passed.ok, true);
  assert.equal(passed.output, undefined);
});

test('a long output keeps its end, without colours', async () => {
  const {dir, check} = setup();
  writeFileSync(
    join(dir, 'loud.js'),
    "console.log('start'); console.log('x\\n'.repeat(9000)); console.log('\\x1b[31m2 failed\\x1b[0m'); process.exitCode = 1",
  );

  const {output} = await check(`${node} loud.js`);
  assert.ok(output!.length < 6_100);
  assert.match(output!, /^…/);
  assert.match(output!, /\n2 failed$/);
});

test("a check leaves the sandbox only where the agent's own command may", async () => {
  const rule = (command: string, outsideSandbox?: boolean): PermissionRule => ({
    decision: 'allow',
    match: {kind: 'exec', command, ...(outsideSandbox && {outsideSandbox})},
  });

  const free = async (opts: Parameters<typeof setup>[0]) => {
    const {check, ran} = setup(opts);
    await check('node --version');

    return Boolean(ran[0]!.unsandboxed);
  };

  assert.equal(await free({}), false);
  assert.equal(await free({rules: [rule('node *')]}), false);
  assert.equal(await free({rules: [rule('node *', true)]}), true);
  assert.equal(await free({stageRules: [rule('node --version', true)]}), true);
  assert.equal(await free({policy: 'yolo'}), true);
});
