import type {Terminal} from '@xterm/xterm';

import {getTerminalSettings} from '../../lib/terminal-settings';

/** Keep relative indentation and the original line endings. */
export function trimTerminalGutter(text: string): string {
  if (!text.includes('\n')) return text;
  const lines = text.split('\n');
  let spaces = Infinity;

  for (const line of lines) {
    if (!line.trim()) continue;
    spaces = Math.min(spaces, line.search(/[^ ]/));
    if (!spaces) return text;
  }

  if (!Number.isFinite(spaces)) return text;

  return lines
    .map(line =>
      line.startsWith(' '.repeat(spaces)) ? line.slice(spaces) : line,
    )
    .join('\n');
}

export function installTerminalInteraction(
  terminal: Terminal,
  el: HTMLElement,
): () => void {
  const selection = () => {
    const text = terminal.getSelection();

    return getTerminalSettings().trimGutter ? trimTerminalGutter(text) : text;
  };

  const onCopy = (event: ClipboardEvent) => {
    if (
      !terminal.hasSelection() ||
      !event.clipboardData ||
      !getTerminalSettings().trimGutter
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    event.clipboardData.setData('text/plain', selection());
  };

  const onMouseUp = (event: MouseEvent) => {
    if (
      event.button !== 0 ||
      !getTerminalSettings().copyOnSelect ||
      !terminal.hasSelection()
    )
      return;
    void navigator.clipboard?.writeText(selection()).catch(() => undefined);
  };

  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || !getTerminalSettings().copyOnSelect) return;
    // A selection can end outside the terminal that started it.
    window.addEventListener('mouseup', onMouseUp, {capture: true, once: true});
  };

  const onContext = (event: MouseEvent) => {
    if (
      !event.isTrusted ||
      event.shiftKey ||
      !getTerminalSettings().rightClickPaste ||
      !navigator.clipboard?.readText
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    terminal.focus();
    void navigator.clipboard
      .readText()
      .then(text => {
        if (el.contains(document.activeElement)) terminal.paste(text);
      })
      .catch(() => undefined);
  };

  const showPointer = () => el.removeAttribute('data-hide-pointer');
  const key = terminal.onKey(() => {
    if (getTerminalSettings().hidePointer)
      el.setAttribute('data-hide-pointer', '');
  });

  el.addEventListener('mousemove', showPointer);
  el.addEventListener('mouseleave', showPointer);
  el.addEventListener('copy', onCopy, true);
  el.addEventListener('mousedown', onMouseDown, true);
  el.addEventListener('contextmenu', onContext, true);

  return () => {
    key.dispose();
    showPointer();
    el.removeEventListener('mousemove', showPointer);
    el.removeEventListener('mouseleave', showPointer);
    el.removeEventListener('copy', onCopy, true);
    el.removeEventListener('mousedown', onMouseDown, true);
    window.removeEventListener('mouseup', onMouseUp, true);
    el.removeEventListener('contextmenu', onContext, true);
  };
}
