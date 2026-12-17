import type {KeyboardEvent} from 'react';

/** Move focus within this tab list. Keep the current page until the user activates a tab. */
export function moveTabFocus(event: KeyboardEvent<HTMLElement>): void {
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.defaultPrevented
  )
    return;
  const target = event.target;
  if (!(target instanceof HTMLElement) || target.getAttribute('role') !== 'tab')
    return;
  const list = event.currentTarget;
  const vertical = list.getAttribute('aria-orientation') === 'vertical';
  const tabs = Array.from(
    list.querySelectorAll<HTMLElement>(
      '[role="tab"]:not(:disabled):not([aria-disabled="true"])',
    ),
  );

  const index = tabs.indexOf(target);
  if (index < 0) return;

  let next: number;
  if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = tabs.length - 1;
  else if (event.key === (vertical ? 'ArrowDown' : 'ArrowRight'))
    next = (index + 1) % tabs.length;
  else if (event.key === (vertical ? 'ArrowUp' : 'ArrowLeft'))
    next = (index - 1 + tabs.length) % tabs.length;
  else return;

  event.preventDefault();
  tabs[next]?.focus();
}
