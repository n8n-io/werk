/**
 * The design kit every canvas page is wrapped in: tokens, a few classes and helpers, so the agent writes plain HTML
 * that sits in the chat like part of the reply. The page has no background of its own and follows the app's light or
 * dark mode, which the frame's address says (`#mode=dark`, see `pageFrameUrl`). Token values mirror the renderer's
 * n8n-light.css and n8n-dark.css, the default when no design is saved; keep them in step. A theme (canvas-theme.ts)
 * goes on top of them. canvas.diagram is laid out by ELK and Mermaid draws its own blocks, both served with the font
 * from the app's own files (canvas-assets.ts), so pages never need the network.
 * The kit itself is canvas/kit.css and canvas/kit.js, plain files inlined into each page; `__KIT__/<file>` in them
 * stands for that kit file's address in the app.
 * The kit's reference for the agent is the app's canvas skill (packages/host/skills/canvas/SKILL.md); keep it in step.
 */

// The reference brings `?raw`'s type into apps that compile this file without the host's tsconfig (apps/server).
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./raw.d.ts" />
import {kitUrl} from '@n8n-werk/protocol/host-api/preview';

import kitJs from './kit.js?raw';

import kitCss from './kit.css?raw';

const withKitUrls = (text: string) =>
  text.replaceAll(/__KIT__\/([\w.-]+)/g, (_, file: string) => kitUrl(file));

const KIT_CSS = withKitUrls(kitCss);

const KIT_JS = withKitUrls(kitJs);

/** Runs first: the frame's address says which mode the app is in and whether the page sits in the chat. */
const MODE_JS = `(() => { const h = location.hash, r = document.documentElement; r.dataset.mode = /\\bmode=dark\\b/.test(h) ? "dark" : "light"; if (/\\binline\\b/.test(h)) r.dataset.inline = ""; })();`;

/** The agent's HTML as a full page with the kit in its head, and a theme's CSS (canvas-theme.ts) over the kit's tokens. */
export function canvasDocument(
  title: string,
  html: string,
  theme = '',
): string {
  const head = `<meta charset="utf-8"><script>${MODE_JS}</script><style>${KIT_CSS}${theme}</style><script>${KIT_JS}</script>`;
  if (/<head[\s>]/i.test(html))
    return html.replace(/<head(\s[^>]*)?>/i, m => `${m}${head}`);
  if (/<html[\s>]/i.test(html))
    return html.replace(/<html(\s[^>]*)?>/i, m => `${m}<head>${head}</head>`);
  const escaped = title.replace(
    /[&<>]/g,
    c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'})[c]!,
  );

  return `<!doctype html><html><head>${head}<title>${escaped}</title></head><body>${html}</body></html>`;
}
