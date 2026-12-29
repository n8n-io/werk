/**
 * Helpers for normalizing DOM selection Ranges when Chromium lands a range boundary
 * outside the selected block (e.g. triple-clicking a paragraph sets endContainer to
 * offset 0 of the next sibling, such as a `<details><summary>` or turn footer).
 */

const MEANINGFUL_SELECTOR =
  'img, [data-link-url], [data-url], [data-image-text], [data-file-path], [data-mention-target], [data-image-key]';

function elementOf(node: Node | null): Element | null {
  if (!node) return null;

  return node instanceof Element ? node : node.parentElement;
}

function rangeHasMeaningfulContent(range: Range): boolean {
  if (range.collapsed) return false;
  if (range.toString().trim().length > 0) return true;
  const fragment = range.cloneContents();

  return fragment.querySelector(MEANINGFUL_SELECTOR) !== null;
}

/**
 * Returns `range` clamped to `container` when all meaningfully selected content lies
 * inside `container` (allowing empty leading/trailing boundary spillover such as
 * triple-click landing `endContainer` at offset 0 of the following sibling).
 * Returns `null` when the selection genuinely includes content outside `container`
 * or does not intersect `container`.
 */
export function clampRangeToContainer(
  range: Range,
  container: Node,
): Range | null {
  if (range.collapsed) return null;
  if (container.contains(range.commonAncestorContainer)) return range;
  if (!range.intersectsNode(container)) return null;

  const startInside = container.contains(range.startContainer);
  const endInside = container.contains(range.endContainer);

  if (!startInside) {
    const pos = container.compareDocumentPosition(range.startContainer);
    const beforeOrAncestor =
      Boolean(pos & Node.DOCUMENT_POSITION_PRECEDING) ||
      Boolean(pos & Node.DOCUMENT_POSITION_CONTAINS);

    if (!beforeOrAncestor) return null;

    const head = document.createRange();

    try {
      head.setStart(range.startContainer, range.startOffset);
      head.setEndBefore(container);
    } catch {
      return null;
    }

    if (rangeHasMeaningfulContent(head)) return null;
  }

  if (!endInside) {
    const pos = container.compareDocumentPosition(range.endContainer);
    const afterOrAncestor =
      Boolean(pos & Node.DOCUMENT_POSITION_FOLLOWING) ||
      Boolean(pos & Node.DOCUMENT_POSITION_CONTAINS);

    if (!afterOrAncestor) return null;

    const tail = document.createRange();

    try {
      tail.setStartAfter(container);
      tail.setEnd(range.endContainer, range.endOffset);
    } catch {
      return null;
    }

    if (rangeHasMeaningfulContent(tail)) return null;
  }

  const clamped = document.createRange();

  if (startInside) {
    clamped.setStart(range.startContainer, range.startOffset);
  } else {
    clamped.setStart(container, 0);
  }

  if (endInside) {
    clamped.setEnd(range.endContainer, range.endOffset);
  } else {
    clamped.setEnd(container, container.childNodes.length);
  }

  return clamped.collapsed ? null : clamped;
}

/**
 * Resolves the single container matching `selector` that owns `range`, clamping away
 * empty leading/trailing boundary spillover when Chromium places a boundary on an
 * adjacent sibling.
 */
export function effectiveSelectionRange(
  range: Range,
  selector: string,
): {container: HTMLElement; range: Range} | null {
  if (range.collapsed) return null;

  const commonContainer = elementOf(
    range.commonAncestorContainer,
  )?.closest<HTMLElement>(selector);

  if (commonContainer) return {container: commonContainer, range};

  const startContainer = elementOf(range.startContainer)?.closest<HTMLElement>(
    selector,
  );

  if (startContainer) {
    const clamped = clampRangeToContainer(range, startContainer);
    if (clamped) return {container: startContainer, range: clamped};
  }

  const endContainer = elementOf(range.endContainer)?.closest<HTMLElement>(
    selector,
  );

  if (endContainer && endContainer !== startContainer) {
    const clamped = clampRangeToContainer(range, endContainer);
    if (clamped) return {container: endContainer, range: clamped};
  }

  return null;
}

/**
 * True when `range` touches a `<summary>` or crosses a `<details>` boundary from outside.
 * Chromium's StyledMarkupSerializer has a serialization bug on `<details>`/`<summary>`
 * boundaries that leaks following DOM siblings into `text/html` clipboard data.
 */
export function rangeCrossesDetailsBoundary(range: Range): boolean {
  if (elementOf(range.startContainer)?.closest('summary')) return true;
  if (elementOf(range.endContainer)?.closest('summary')) return true;

  const commonEl = elementOf(range.commonAncestorContainer);

  if (commonEl && !commonEl.closest('details')) {
    const list = commonEl.querySelectorAll('details');

    for (let i = 0; i < list.length; i++) {
      const details = list[i];
      if (details && range.intersectsNode(details)) return true;
    }
  }

  return false;
}
