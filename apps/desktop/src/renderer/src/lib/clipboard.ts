function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Builds `<pre><code>` HTML for rich clipboard writes so code copies paste as a code block in rich editors. */
export function codeBlockClipboardHtml(
  code: string,
  language?: string,
): string {
  const lang = language?.trim();
  const classAttr = lang ? ` class="language-${escapeHtml(lang)}"` : '';

  return `<pre><code${classAttr}>${escapeHtml(code)}</code></pre>`;
}

/** Writes plain text (and optional rich HTML) to the clipboard, falling back to plain text if rich write fails. */
export async function writeClipboard(
  text: string,
  html?: string,
): Promise<void> {
  if (
    html &&
    typeof ClipboardItem !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function'
  ) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([text], {type: 'text/plain'}),
          'text/html': new Blob([html], {type: 'text/html'}),
        }),
      ]);

      return;
    } catch {
      // Fall back to plain-text clipboard write when rich write is unavailable or denied.
    }
  }

  await navigator.clipboard.writeText(text);
}
