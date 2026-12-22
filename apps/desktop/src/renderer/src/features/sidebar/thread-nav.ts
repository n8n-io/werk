import type {KeyboardEvent} from 'react';

import {
  clearSteppedSidebarRow,
  focusComposerIn,
  stepSidebarRow,
} from '../../lib/focus';

const TEXT_CONTROL = 'input, textarea, select, [contenteditable]';

/** Next index in a list of `total` threads when stepping by `step`, clamped to the ends. */
export function nextThreadIndex(
  current: number,
  total: number,
  step: 1 | -1,
): number {
  if (total <= 0) return -1;
  if (current < 0) return step > 0 ? 0 : total - 1;

  return Math.max(0, Math.min(total - 1, current + step));
}

function visibleThreadRows(container: HTMLElement | null): HTMLButtonElement[] {
  if (!container) return [];

  return Array.from(
    container.querySelectorAll<HTMLButtonElement>(
      '[data-thread-row]:not(:disabled)',
    ),
  ).filter(el => !el.closest('[inert], [hidden]'));
}

function isPlainKey(event: KeyboardEvent<HTMLElement>): boolean {
  return (
    !event.defaultPrevented &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}

/**
 * From a sidebar filter input, plain ArrowDown moves focus to and opens the first matching thread row.
 */
export function enterSidebarThreadsFromFilter(
  event: KeyboardEvent<HTMLElement>,
  container: HTMLElement | null,
): void {
  if (!isPlainKey(event) || event.key !== 'ArrowDown') return;

  const first = visibleThreadRows(container)[0];
  if (!first) return;

  event.preventDefault();
  first.focus({preventScroll: true});
  first.scrollIntoView({block: 'nearest'});
  stepSidebarRow(first, () => first.click());
}

/**
 * Steps through the visible thread rows in a sidebar scroll container on plain ArrowUp / ArrowDown,
 * focusing and opening each row as you go, and hands focus to the composer on Enter. Skips rows
 * inside folded (`inert`) groups and steps aside when a modifier is held or focus is in a text field
 * or menu.
 */
export function moveSidebarThread(event: KeyboardEvent<HTMLElement>): void {
  if (!isPlainKey(event)) return;

  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.closest(TEXT_CONTROL) || target.closest('[role="menu"]')) return;

  if (event.key === 'Enter') {
    const row = target.closest<HTMLButtonElement>('[data-thread-row]');
    if (!row) return;
    event.preventDefault();
    clearSteppedSidebarRow();
    if (row.getAttribute('aria-current') !== 'page') row.click();
    focusComposerIn(document.querySelector('main') ?? document.body);

    return;
  }

  const step: 1 | -1 | 0 =
    event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;

  if (step === 0) return;

  const rows = visibleThreadRows(event.currentTarget);
  if (rows.length === 0) return;

  const focusedRow =
    target.closest<HTMLButtonElement>('[data-thread-row]') ??
    target
      .closest('li[data-archive-row]')
      ?.querySelector<HTMLButtonElement>(':scope > div [data-thread-row]') ??
    null;

  const currentIndex = focusedRow
    ? rows.indexOf(focusedRow)
    : rows.findIndex(r => r.getAttribute('aria-current') === 'page');

  const nextIndex = nextThreadIndex(currentIndex, rows.length, step);

  event.preventDefault();
  if (nextIndex < 0 || nextIndex === currentIndex) return;

  const next = rows[nextIndex];
  if (!next) return;
  next.focus({preventScroll: true});
  next.scrollIntoView({block: 'nearest'});
  stepSidebarRow(next, () => next.click());
}
