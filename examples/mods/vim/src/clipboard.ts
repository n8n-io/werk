/** Puts `text` on the clipboard within the press, ahead of the page's own handling of a copy. */
export function toClipboard(text: string): boolean {
  if (text === '') return false;
  let put = false;

  const fill = (event: ClipboardEvent) => {
    event.clipboardData?.setData('text/plain', text);
    event.preventDefault();
    event.stopImmediatePropagation();
    put = true;
  };

  window.addEventListener('copy', fill, {capture: true});
  document.execCommand('copy');
  window.removeEventListener('copy', fill, {capture: true});

  return put;
}
