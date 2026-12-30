import assert from 'node:assert/strict';
import test, {mock} from 'node:test';

import type {SourceInput} from '@n8n-werk/protocol/host-api/inputs';
import type {WorkspaceIcon} from '@n8n-werk/protocol/host-api/types';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

interface NewWorkspaceIcon {
  icon: WorkspaceIcon | null;
  setIcon: (icon: WorkspaceIcon | null) => void;
  iconFor: (made: SourceInput | undefined) => Promise<WorkspaceIcon | null>;
}

const suggest = mock.fn<(from: SourceInput) => Promise<string | null>>(
  async () => null,
);

mock.module('@/lib/host', {
  namedExports: {host: {suggestWorkspaceIcon: suggest}},
});

// Loaded through a variable so tsconfig.node.json doesn't pull renderer aliases into its program.
const hookModule =
  '../src/renderer/src/features/workspaces/use-new-workspace-icon.ts';

const LOGO = 'data:image/png;base64,AAAA';
const folder: SourceInput = {kind: 'folder', path: '/work/app'};
const address: SourceInput = {kind: 'repo', url: 'https://github.com/acme/app'};

/** The hook as the form has it when Create is clicked, after `picks`, each made in a render of its own. */
async function formWith(
  source: SourceInput | null | undefined,
  ...picks: (WorkspaceIcon | null)[]
) {
  const {useNewWorkspaceIcon} = await import(hookModule);
  let form!: NewWorkspaceIcon;

  function Form() {
    form = useNewWorkspaceIcon(source);
    if (picks.length > 0) form.setIcon(picks.shift()!);

    return null;
  }

  renderToStaticMarkup(createElement(Form));
  suggest.mock.resetCalls();

  return form;
}

test('a workspace is made with the logo found for it, asked for once', async () => {
  suggest.mock.mockImplementation(async () => LOGO);
  const form = await formWith(folder);
  // Nothing random is shown while that isn't known.
  assert.equal(form.icon, null);
  assert.equal((await form.iconFor(folder))?.image, LOGO);
  await form.iconFor(folder);
  assert.equal(suggest.mock.callCount(), 1);
});

test('a clone is looked at itself, not only its address', async () => {
  suggest.mock.mockImplementation(async from =>
    from.kind === 'folder' ? LOGO : 'data:image/png;base64,BBBB',
  );

  const form = await formWith(address);
  assert.equal((await form.iconFor(folder))?.image, LOGO);
});

test('with no logo, or none to be had, it is one random icon throughout', async () => {
  for (const answer of [
    async () => null,
    async () => Promise.reject(new Error('gone')),
  ]) {
    suggest.mock.mockImplementation(answer);
    const form = await formWith(folder);
    const icon = await form.iconFor(folder);
    assert.ok(icon?.glyph);
    assert.equal(icon.image, undefined);
    assert.deepEqual(await form.iconFor(address), icon);
  }

  // An empty folder yet to be made has nothing to look in, wherever it ends up.
  const form = await formWith(null);
  assert.ok((await form.iconFor(folder))?.glyph);
  assert.equal(suggest.mock.callCount(), 0);
});

test('what the user picks is used as it is, the default included', async () => {
  suggest.mock.mockImplementation(async () => LOGO);
  const rocket: WorkspaceIcon = {glyph: 'rocket', color: 'blue'};

  for (const pick of [rocket, null]) {
    const form = await formWith(folder, pick);
    assert.deepEqual(form.icon, pick);
    assert.deepEqual(await form.iconFor(folder), pick);
    assert.equal(suggest.mock.callCount(), 0);
  }
});
