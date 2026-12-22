import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {nextThreadIndex} from '../src/renderer/src/features/sidebar/thread-nav';
import {
  clearSteppedSidebarRow,
  isSteppedSidebarRowFocused,
  isSteppingSidebarRow,
  stepSidebarRow,
} from '../src/renderer/src/lib/focus';

describe('nextThreadIndex', () => {
  it('returns -1 for an empty list', () => {
    assert.equal(nextThreadIndex(-1, 0, 1), -1);
    assert.equal(nextThreadIndex(0, 0, -1), -1);
  });

  it('picks first on ArrowDown and last on ArrowUp when nothing is selected', () => {
    assert.equal(nextThreadIndex(-1, 4, 1), 0);
    assert.equal(nextThreadIndex(-1, 4, -1), 3);
  });

  it('steps forward and backward and clamps at the ends', () => {
    assert.equal(nextThreadIndex(0, 3, -1), 0);
    assert.equal(nextThreadIndex(0, 3, 1), 1);
    assert.equal(nextThreadIndex(1, 3, 1), 2);
    assert.equal(nextThreadIndex(2, 3, 1), 2);
    assert.equal(nextThreadIndex(2, 3, -1), 1);
  });
});

describe('stepSidebarRow focus tracking', () => {
  it('marks stepping synchronously and tracks focus on the stepped row until cleared', () => {
    const rowA = {} as Element;
    const rowB = {} as Element;
    const prevDocument = globalThis.document;
    let active: Element | null = rowA;
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get activeElement() {
          return active;
        },
      },
    });

    try {
      clearSteppedSidebarRow();
      assert.equal(isSteppingSidebarRow(), false);
      assert.equal(isSteppedSidebarRowFocused(), false);

      let insideStepping = false;
      stepSidebarRow(rowA, () => {
        insideStepping = isSteppingSidebarRow();
      });

      assert.equal(insideStepping, true);
      assert.equal(isSteppingSidebarRow(), false);
      assert.equal(isSteppedSidebarRowFocused(), true);

      // Moving focus to another row (e.g. mouse click) no longer matches the stepped row.
      active = rowB;
      assert.equal(isSteppedSidebarRowFocused(), false);

      // Clearing explicitly (e.g. Cmd+N or Enter) stops suppressing composer autofocus even on rowA.
      active = rowA;
      assert.equal(isSteppedSidebarRowFocused(), true);
      clearSteppedSidebarRow();
      assert.equal(isSteppedSidebarRowFocused(), false);
    } finally {
      clearSteppedSidebarRow();
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: prevDocument,
      });
    }
  });
});
