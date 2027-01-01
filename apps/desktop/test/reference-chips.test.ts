import assert from 'node:assert/strict';
import test, {before} from 'node:test';

import type {CoreEvent, MessageReference} from '@n8n-werk/protocol';
import {type ComponentType, createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const RADOME_REF: MessageReference = {
  id: 'internal-ref-uuid-999',
  label: '@radome_lid',
  kind: 'cad-part',
  summary: 'Radome lid shell (142 × 142 × 38 mm)',
  source: '3D Build',
  data: {
    modelPath: 'cad/drone_assembly.glb',
    partId: 'radome_lid',
    coordinates: {x: 0, y: 12.5, z: 44},
    measurementsMm: {width: 142, depth: 142, height: 38},
  },
};

const BRACKET_REF: MessageReference = {
  id: 'internal-ref-uuid-888',
  label: '@motor_bracket',
  kind: 'cad-part',
  data: {partId: 'motor_bracket'},
};

const src = '../src/renderer/src';
const load = async <T>(file: string) => (await import(`${src}/${file}`)) as T;

let ReferenceChipList: ComponentType<{
  references: readonly MessageReference[];
  onRemove?: (id: string) => void;
  align?: 'start' | 'end';
  compact?: boolean;
}>;

let emptyTranscript: unknown;
let reduce: (
  state: unknown,
  action: unknown,
) => {items: Array<Record<string, unknown>>};

before(async () => {
  ({ReferenceChipList} = await load<{
    ReferenceChipList: typeof ReferenceChipList;
  }>('components/reference-chip.tsx'));

  ({emptyTranscript, reduce} = await load<{
    emptyTranscript: typeof emptyTranscript;
    reduce: typeof reduce;
  }>('features/transcript/transcript-reducer.ts'));
});

test('ReferenceChipList renders compact accessible labels without exposing raw JSON or internal IDs inline', () => {
  const html = renderToStaticMarkup(
    createElement(ReferenceChipList, {
      references: [RADOME_REF, BRACKET_REF],
      onRemove: () => {},
    }),
  );

  // Shows compact labels
  assert.ok(html.includes('@radome_lid'));
  assert.ok(html.includes('@motor_bracket'));
  // Accessible trigger and remove buttons
  assert.ok(html.includes('aria-label="Inspect reference @radome_lid"'));
  assert.ok(html.includes('aria-label="Remove reference @radome_lid"'));
  // Does not leak raw JSON or internal IDs inline into the chat chip markup
  assert.ok(!html.includes('internal-ref-uuid-999'));
  assert.ok(!html.includes('cad/drone_assembly.glb'));
  assert.ok(!html.includes('measurementsMm'));
});

test('ReferenceChipList omits remove buttons in read-only transcript mode', () => {
  const html = renderToStaticMarkup(
    createElement(ReferenceChipList, {
      references: [RADOME_REF],
      align: 'end',
    }),
  );

  assert.ok(html.includes('@radome_lid'));
  assert.ok(html.includes('aria-label="Inspect reference @radome_lid"'));
  assert.ok(!html.includes('Remove reference'));
});

test('transcript reducer preserves references on turn.started and turn.steered across reload', () => {
  const started: CoreEvent = {
    type: 'turn.started',
    sessionId: 'thread-1',
    seq: 1,
    at: 1000,
    text: '@Werk make it grey',
    references: [RADOME_REF],
  };

  const steered: CoreEvent = {
    type: 'turn.steered',
    sessionId: 'thread-1',
    seq: 2,
    at: 2000,
    text: 'Also match this bracket',
    references: [BRACKET_REF],
  };

  const afterBatch = reduce(emptyTranscript, {
    type: 'load',
    events: [started, steered],
  });

  const userItems = afterBatch.items.filter(i => i.kind === 'user');
  assert.equal(userItems.length, 2);
  assert.deepEqual(userItems[0]?.references, [RADOME_REF]);
  assert.deepEqual(userItems[1]?.references, [BRACKET_REF]);
});
