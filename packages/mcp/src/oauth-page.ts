/**
 * Self-contained HTML page shown in the browser tab when an OAuth redirect returns to n8n Werk
 * (local loopback for desktop/CLI or the cloud host callback). Uses n8n Werk's light/dark palette,
 * strips query params from the address bar so authorization codes aren't left in browser history,
 * and requires no external assets.
 */

export interface OAuthCallbackPageOptions {
  /** Whether sign-in succeeded. */
  ok: boolean;
  /** Name of the service just signed in to (e.g. "Gmail", "Linear"); omitted for n8n Werk account sign-in. */
  service?: string;
  /** Optional icon URL (data:image/* or https://) for the service tile. */
  serviceIcon?: string;
  /** Provider error message when `ok` is false, if one came back. */
  error?: string;
  /** Where the user should return (default: "n8n Werk"). */
  returnTo?: string;
}

const N8N_SYMBOL_PATH =
  'M48 96C52.5 96 54 94.5 54 90V78C54 60 60 54 78 54H90C108 54 114 60 114 78V90C114 94.5 115.5 96 120 96C124.5 96 126 94.5 126 90V78C126 60 132 54 150 54H162C180 54 186 60 186 78V90C186 94.5 187.5 96 192 96C196.5 96 198 94.5 198 90V78C198 60 204 54 222 54H234C238.5 54 240 52.5 240 48C240 43.5 238.5 42 234 42H222C204 42 198 36 198 18V6C198 1.5 196.5 0 192 0C187.5 0 186 1.5 186 6V18C186 36 180 42 162 42H150C132 42 126 36 126 18V6C126 1.5 124.5 0 120 0C115.5 0 114 1.5 114 6V18C114 36 108 42 90 42H78C60 42 54 36 54 18V6C54 1.5 52.5 0 48 0C43.5 0 42 1.5 42 6V18C42 36 36 42 18 42H6C1.5 42 0 43.5 0 48C0 52.5 1.5 54 6 54H18C36 54 42 60 42 78V90C42 94.5 43.5 96 48 96Z';

const FAVICON = `data:image/svg+xml;base64,${Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect x="64" y="64" width="896" height="896" rx="220" fill="#ffffff"/><g transform="translate(182 377) scale(2.75)"><path fill="#EA4B71" d="${N8N_SYMBOL_PATH}"/></g></svg>`,
).toString('base64')}`;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeIconUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed)) return trimmed;
  if (/^https:\/\//i.test(trimmed)) return trimmed;

  return undefined;
}

export function oauthCallbackPage({
  ok,
  service,
  serviceIcon,
  error,
  returnTo = 'n8n Werk',
}: OAuthCallbackPageOptions): string {
  const cleanService = service?.trim() || undefined;
  const cleanIcon = safeIconUrl(serviceIcon);
  const cleanError = error?.trim() || undefined;
  const safeReturnTo = escapeHtml(returnTo);

  let pageTitle = 'Sign-in failed · n8n Werk';
  let heading = "Sign-in didn't finish";
  let body = `Return to ${safeReturnTo} to try again.`;

  if (ok) {
    pageTitle = cleanService
      ? `Signed in to ${cleanService} · n8n Werk`
      : 'Signed in · n8n Werk';

    heading = cleanService
      ? `Signed in to ${escapeHtml(cleanService)}`
      : 'Signed in to n8n Werk';

    body = `You can close this tab and return to ${safeReturnTo}.`;
  } else if (cleanService) {
    body = `Couldn't complete sign-in to ${escapeHtml(cleanService)}. Return to ${safeReturnTo} to try again.`;
  }

  const errorBlock =
    !ok && cleanError ? `<p class="detail">${escapeHtml(cleanError)}</p>` : '';

  const statusGlyph = ok
    ? '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8.4L6.6 11.4L12.5 4.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    : '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.8 4.8L11.2 11.2M11.2 4.8L4.8 11.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';

  const loopGlyph = `<svg class="loop-mark" viewBox="0 0 240 96" aria-hidden="true"><path fill="currentColor" d="${N8N_SYMBOL_PATH}"/></svg>`;

  let visual: string;

  if (cleanService) {
    const initial = escapeHtml(cleanService.slice(0, 1).toUpperCase());
    const serviceContent = cleanIcon
      ? `<img class="service-img" src="${escapeHtml(cleanIcon)}" alt="${escapeHtml(cleanService)}">`
      : `<span class="monogram" aria-hidden="true">${initial}</span>`;

    visual = `<div class="pair">
    <div class="tile tile-loop" title="n8n Werk">${loopGlyph}</div>
    <div class="bridge" aria-hidden="true">
      <span class="line"></span>
      <span class="status-dot">${statusGlyph}</span>
      <span class="line"></span>
    </div>
    <div class="tile tile-service" title="${escapeHtml(cleanService)}">${serviceContent}</div>
  </div>`;
  } else {
    visual = `<div class="solo">
    <div class="tile tile-loop tile-lg" title="n8n Werk">${loopGlyph}</div>
    <span class="status-dot status-corner" aria-hidden="true">${statusGlyph}</span>
  </div>`;
  }

  const hint = ok
    ? '<p class="hint"><kbd id="close-key">⌘W</kbd> to close this tab</p>'
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(pageTitle)}</title>
<link rel="icon" href="${FAVICON}">
<style>
  :root {
    color-scheme: light dark;
    --canvas: oklch(95.5% 0.002 90);
    --surface: oklch(98.8% 0.001 90);
    --surface-soft: oklch(94.8% 0.002 90);
    --tile-bg: #ffffff;
    --tile-border: rgb(0 0 0 / 8%);
    --tile-shadow: 0 1px 2px rgb(0 0 0 / 5%), 0 6px 16px -4px rgb(0 0 0 / 8%);
    --ink: oklch(20.46% 0 89.88);
    --muted: oklch(46% 0 89.88);
    --hairline: rgb(0 0 0 / 9%);
    --brand: #EA4B71;
    --status-fill: ${ok ? 'oklch(58% 0.155 152)' : 'oklch(55% 0.185 23)'};
    --status-fg: #ffffff;
    --shadow: 0 1px 2px rgb(0 0 0 / 4%), 0 14px 36px -8px rgb(0 0 0 / 7%);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --canvas: oklch(21.5% 0 89.88);
      --surface: oklch(27% 0 89.88);
      --surface-soft: oklch(32% 0 89.88);
      --tile-bg: oklch(33% 0 89.88);
      --tile-border: rgb(255 255 255 / 11%);
      --tile-shadow: inset 0 1px 0 rgb(255 255 255 / 7%), 0 8px 20px -6px rgb(0 0 0 / 45%);
      --ink: #ffffff;
      --muted: oklch(74% 0 89.88);
      --hairline: rgb(255 255 255 / 11%);
      --brand: #FF91AC;
      --status-fill: ${ok ? 'oklch(64% 0.155 152)' : 'oklch(60% 0.185 22)'};
      --status-fg: #ffffff;
      --shadow: 0 1px 2px rgb(0 0 0 / 28%), 0 20px 48px -12px rgb(0 0 0 / 45%);
    }
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: grid;
    place-items: center;
    padding: 24px;
    background: var(--canvas);
    color: var(--ink);
    font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  main {
    width: 100%;
    max-width: 380px;
    padding: 36px 28px 28px;
    border-radius: 16px;
    background: var(--surface);
    border: 1px solid var(--hairline);
    box-shadow: var(--shadow);
    text-align: center;
    animation: rise 220ms cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  .pair {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 24px;
  }
  .solo {
    position: relative;
    display: inline-flex;
    margin-bottom: 24px;
  }
  .tile {
    width: 52px;
    height: 52px;
    border-radius: 14px;
    background: var(--tile-bg);
    border: 1px solid var(--tile-border);
    box-shadow: var(--tile-shadow);
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }
  .tile-lg {
    width: 60px;
    height: 60px;
    border-radius: 16px;
  }
  .loop-mark {
    width: 34px;
    height: auto;
    color: var(--brand);
  }
  .tile-lg .loop-mark {
    width: 38px;
  }
  .service-img {
    width: 28px;
    height: 28px;
    object-fit: contain;
    border-radius: 5px;
  }
  .monogram {
    font-size: 20px;
    font-weight: 600;
    color: var(--ink);
    letter-spacing: -0.02em;
  }
  .bridge {
    display: flex;
    align-items: center;
    width: 60px;
  }
  .line {
    flex: 1;
    height: 1px;
    border-top: 1.5px dashed var(--hairline);
  }
  .status-dot {
    width: 24px;
    height: 24px;
    border-radius: 999px;
    background: var(--status-fill);
    color: var(--status-fg);
    display: grid;
    place-items: center;
    flex-shrink: 0;
    box-shadow: 0 0 0 3px var(--surface);
  }
  .status-dot svg {
    width: 13px;
    height: 13px;
  }
  .status-corner {
    position: absolute;
    right: -6px;
    bottom: -6px;
    width: 22px;
    height: 22px;
  }
  .status-corner svg {
    width: 12px;
    height: 12px;
  }
  h1 {
    margin: 0 0 8px;
    font-size: 18px;
    font-weight: 600;
    line-height: 1.3;
    letter-spacing: -0.02em;
  }
  .body {
    margin: 0;
    color: var(--muted);
    font-size: 13.5px;
    line-height: 1.5;
  }
  .detail {
    margin: 14px 0 0;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--surface-soft);
    border: 1px solid var(--hairline);
    color: var(--muted);
    font-size: 12.5px;
    line-height: 1.45;
    word-break: break-word;
  }
  .hint {
    margin: 22px 0 0;
    padding-top: 18px;
    border-top: 1px solid var(--hairline);
    color: var(--muted);
    font-size: 12px;
  }
  kbd {
    display: inline-block;
    padding: 1px 6px;
    margin-right: 4px;
    border-radius: 5px;
    background: var(--surface-soft);
    border: 1px solid var(--hairline);
    font: 500 11px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--ink);
  }
  @keyframes rise {
    from { opacity: 0; transform: translateY(6px); }
    to { opacity: 1; transform: translateY(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    main { animation: none; }
  }
</style>
</head>
<body>
<main>
  ${visual}
  <h1>${heading}</h1>
  <p class="body">${body}</p>
  ${errorBlock}
  ${hint}
</main>
<script>
  if (location.search) history.replaceState(null, '', location.pathname);
  var k = document.getElementById('close-key');
  if (k && !/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)) k.textContent = 'Ctrl+W';
</script>
</body>
</html>`;
}
