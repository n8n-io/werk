import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {MemoryEntry} from '@n8n-werk/protocol';

import {renderMemory} from '../../src/intelligence/memory/long-term.ts';

const project = {kind: 'group', workspaceId: 'w', groupId: 'p'} as const;

function entries(scope: MemoryEntry['scope'], count: number): MemoryEntry[] {
  return Array.from({length: count}, (_, i) => ({
    id: `${scope.kind}-${i}`,
    text: 'x'.repeat(120),
    topic: `topic-${i}`,
    scope,
    source: 'thread:t1',
    origin: 'agent',
    confidence: 'observed',
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
    version: 1,
  }));
}

test('saturated user memory leaves independent project and workspace budgets', () => {
  const text = renderMemory([
    {title: 'Yours', entries: entries({kind: 'user'}, 50)},
    {title: 'Project', entries: entries(project, 50), flat: true},
    {
      title: 'Repo',
      entries: entries({kind: 'workspace', workspaceId: 'w'}, 50),
    },
  ]);

  assert.ok(text.length <= 8000);
  const sections = text.split(/^## /m).slice(1);
  assert.equal(sections.length, 3);

  for (const [i, scope] of ['user', 'group', 'workspace'].entries()) {
    const section = sections[i];
    assert.ok(section);
    const ids = [...section.matchAll(/\[id: (\w+)-\d+\]/g)];
    assert.ok(ids.length >= (scope === 'group' ? 26 : 11));
    assert.ok(ids.every(match => match[1] === scope));
    assert.equal(
      Number(/(\d+) more entries/.exec(section)?.[1]),
      50 - ids.length,
    );
  }
});

test('a flat project can borrow unused space beyond its 4000 characters', () => {
  const text = renderMemory([
    {title: 'Project', flat: true, entries: entries(project, 40)},
  ]);

  assert.match(text, /\[id: group-39\]/);
});

test('an explicit cap includes headings and overflow even when pins alone exceed it', () => {
  const facts = entries(project, 8);
  const section = {
    title: 'Project',
    flat: true,
    entries: facts.map((e, i) =>
      i >= 6
        ? {...e, kind: 'goal' as const, expires: i === 6 ? 20 : 10}
        : {...e, pinned: i > 0},
    ),
  };

  const text = renderMemory([section], 500, 10);
  assert.ok(text.length <= 500);
  assert.match(text, /group-6[\s\S]*group-1/);
  assert.doesNotMatch(text, /group-[07]/);
  assert.match(text, /5 more entries/);
  assert.equal(renderMemory([section], 0, 10), '');
});

test('two short facts fit even if an omission notice would not', () => {
  const facts = entries(project, 2).map((e, i) => ({
    ...e,
    id: i ? 'b' : 'a',
    text: i ? 'y' : 'x',
  }));

  const text = renderMemory([{title: 'P', entries: facts, flat: true}], 40);
  assert.match(text, /x \[id: a\][\s\S]*y \[id: b\]/);
  assert.ok(text.length <= 40);
});
