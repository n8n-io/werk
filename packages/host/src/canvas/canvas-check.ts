/**
 * Checks a page before the user sees it, so the agent fixes what's broken first: a canvas against the kit's rules, a
 * built page for whether it rendered at all. Some checks read the HTML and run anywhere; the rest need the page drawn,
 * which only the desktop app can do (a hidden window, see `PageInspector`).
 */

/** What drawing a page found: script errors, problems a person would see, and (for built pages) the text it shows. */
export interface PageInspection {
  errors: string[];
  issues: string[];
  text?: string;
  /** Results of optional interactive check steps. */
  stepResults?: string[];
  /** Screenshot of the settled page, when the inspector captured one (PNG bytes). */
  screenshot?: Uint8Array;
}

/** Draws a page out of sight and runs `script` in it; null when it can't. Only the desktop app has one. */
export type PageInspector = (opts: {
  url: string;
  width: number;
  script: string;
  /** Also capture a PNG of the settled page so the agent can visually inspect what it rendered. */
  capture?: boolean;
  /** Optional loopback RPC bridge for live `werk_mods check` of RPC-driven HTML slots. */
  modRpcBridge?: {url: string; token: string};
}) => Promise<PageInspection | null>;

/** Most boxes one picture can hold and still be read at the chat's width. */
const MAX_BOXES = 14;

/** How far a diagram may be shrunk to fit before its text is too small. */
const MIN_SCALE = 0.8;

/** What app UI is made of: controls and layout chrome. */
const UI_MARKUP =
  /<(?:button|input|select|textarea|form|nav|aside|header|dialog)\b|\b(?:class|id)\s*=\s*["'][^"']*\b(?:sidebar|navbar|toolbar|topbar|titlebar|composer|modal|dialog|tabs?|menu|btn|button|input|chat|message|avatar|app-shell|window)\b/gi;

/** The kit's explaining parts: diagrams, charts, sequences, boxes, findings. */
const KIT_MARKUP =
  /canvas\.(?:diagram|chart|sequence|compare|steps)\s*\(|class\s*=\s*["'][^"']*\b(?:node|finding|mermaid|group|steps)\b|<pre[^>]*class\s*=\s*["'][^"']*mermaid|<table\b|<svg\b/i;

/** UI elements a canvas can hold before it reads as a mockup. */
const MAX_UI_MARKUP = 6;

/**
 * A mockup of an app screen rather than an explanation: lots of controls and
 * chrome and none of the kit's explaining parts. That belongs in a built page (a prototype).
 */
export function looksLikeAppUi(html: string): boolean {
  if (KIT_MARKUP.test(html)) return false;

  return (html.match(UI_MARKUP)?.length ?? 0) > MAX_UI_MARKUP;
}

/** Problems visible in the HTML itself. How the page is composed is the agent's call; only what breaks is checked. */
export function checkSource(html: string): string[] {
  const issues: string[] = [];
  const raw = new Set<string>();
  const colour = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\([^)]*\)/gi;
  const contexts = [
    ...[...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(m =>
      // Only values: selectors like #add or #bad aren't colours.
      [...m[1]!.matchAll(/:\s*([^;{}]+)/g)].map(d => d[1]).join(' '),
    ),
    ...[
      ...html.matchAll(/\b(?:style|fill|stroke|color)\s*=\s*"([^"]*)"/gi),
    ].map(m => m[1]!),
    ...[
      ...html.matchAll(/\b(?:style|fill|stroke|color)\s*=\s*'([^']*)'/gi),
    ].map(m => m[1]!),
    ...[...html.matchAll(/^\s*(?:style|classDef|linkStyle)\b.*$/gim)].map(
      m => m[0],
    ),
  ];

  for (const text of contexts)
    for (const m of text.matchAll(colour)) raw.add(m[0]);
  if (raw.size)
    issues.push(
      `Raw colours (${[...raw].slice(0, 4).join(', ')}${raw.size > 4 ? ', …' : ''}) won't follow the saved design or the app's dark mode, where the page has no background of its own; use the kit's variables, e.g. var(--color-ink), var(--color-surface-card) or var(--color-primary).`,
    );

  return issues;
}

/** Runs in the drawn page; resolves to a PageInspection. Kept as plain JS: it runs in the page, not here. */
export const CHECK_SCRIPT = `(async () => {
  await Promise.race([window.__canvasReady, new Promise((r) => setTimeout(r, 8000))]);
  await new Promise((r) => setTimeout(r, 150));
  const issues = [];
  const errors = (window.__canvasErrors || []).slice(0, 5);
  const name = (e) => {
    const t = (e.textContent || "").trim().replace(/\\s+/g, " ");
    return '"' + (t.length > 32 ? t.slice(0, 30) + "…" : t || e.id || e.tagName.toLowerCase()) + '"';
  };
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== "hidden"; };
  const boxes = [...document.querySelectorAll(".node, svg g.node")].filter(shown);
  const rect = (e) => e.getBoundingClientRect();

  // Boxes on top of each other.
  const overlaps = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.contains(b) || b.contains(a)) continue;
    const r = rect(a), s = rect(b);
    const w = Math.min(r.right, s.right) - Math.max(r.left, s.left), h = Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top);
    if (w > 3 && h > 3 && w * h > 0.08 * Math.min(r.width * r.height, s.width * s.height)) overlaps.push(name(a) + " and " + name(b));
  }
  if (overlaps.length) issues.push("Boxes overlap: " + overlaps.slice(0, 3).join("; ") + ".");

  // Arrows that run through a box they don't connect.
  const through = [];
  const pathsOf = () => {
    const out = [];
    document.querySelectorAll("pre.mermaid, .dg").forEach((p) => (p.__graph ? p.__graph.edges : []).forEach((e) => out.push({ path: e.path, ends: [p.__graph.nodes.get(e.from), p.__graph.nodes.get(e.to)] })));
    document.querySelectorAll("svg.wires path").forEach((path) => out.push({ path, ends: null }));
    return out;
  };
  for (const { path, ends } of pathsOf()) {
    const len = path.getTotalLength ? path.getTotalLength() : 0;
    if (!len) continue;
    const m = path.getScreenCTM();
    if (!m) continue;
    const pts = [];
    for (let d = 12; d < len - 12; d += 8) { const p = path.getPointAtLength(d); pts.push([p.x * m.a + p.y * m.c + m.e, p.x * m.b + p.y * m.d + m.f]); }
    const hits = new Set();
    for (const b of boxes) {
      if (ends && ends.includes(b)) continue;
      const r = rect(b);
      const inside = pts.filter(([x, y]) => x > r.left + 3 && x < r.right - 3 && y > r.top + 3 && y < r.bottom - 3).length;
      // A hand-made arrow starts and ends inside its own boxes; only count a box it crosses in the middle.
      if (!ends && (inside === 0 || pts.slice(0, 3).some(([x, y]) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) || pts.slice(-3).some(([x, y]) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom))) continue;
      if (inside > 1) hits.add(name(b));
    }
    if (hits.size) through.push([...hits].join(", "));
  }
  if (through.length) issues.push("Arrows run through boxes they don't connect: " + through.slice(0, 3).join("; ") + ". Let canvas.diagram or Mermaid lay it out.");

  // Text cut off.
  const clipped = [];
  document.querySelectorAll(".node b, .node small, .node .path, th, td, h1, h2, h3, p, .badge, .mm .nodeLabel, .mm .edgeLabel, .walk .cap").forEach((e) => {
    if (!shown(e)) return;
    const box = e.closest("foreignObject");
    if (box) { const fo = rect(box), r = rect(e); if (r.right > fo.right + 2 || r.bottom > fo.bottom + 2) clipped.push(name(e)); return; }
    const s = getComputedStyle(e);
    if ((s.overflow !== "visible" || s.textOverflow === "ellipsis") && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 2)) clipped.push(name(e));
  });
  if (clipped.length) issues.push("Text is cut off: " + clipped.slice(0, 4).join(", ") + ".");

  // Wider than the window.
  if (document.documentElement.scrollWidth > innerWidth + 2) issues.push("The page is wider than the window (" + document.documentElement.scrollWidth + "px for " + innerWidth + "px); it scrolls sideways.");

  // Too much in one picture, or one shrunk until its text is small.
  const pictures = [...document.querySelectorAll("pre.mermaid svg, .dg svg")].map((s) => s.querySelectorAll("g.node").length);
  const loose = [...document.querySelectorAll(".node")].filter((n) => n instanceof HTMLElement && shown(n)).length;
  const most = Math.max(0, loose, ...pictures);
  if (most > ${MAX_BOXES}) issues.push("One picture has " + most + " boxes, too many to read at this size; split it into two pictures or leave out the detail.");
  document.querySelectorAll("pre.mermaid svg, .dg svg").forEach((s) => {
    const natural = s.viewBox && s.viewBox.baseVal ? s.viewBox.baseVal.width : 0, scale = natural ? rect(s).width / natural : 1;
    if (scale < ${MIN_SCALE}) issues.push("A diagram is " + Math.round(natural) + "px wide and shown at " + Math.round(scale * 100) + "% to fit the chat (" + innerWidth + "px), so its text is small. Use direction: \\"tb\\", shorter labels and notes, or fewer boxes.");
  });

  // Text that's hard to read.
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgb = (css) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = "#000"; ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  // The page has no background of its own: behind it is the chat, which the kit's canvas colour stands for.
  const probe = document.body.appendChild(document.createElement("i"));
  probe.style.backgroundColor = "var(--color-canvas, #fff)";
  const behind = rgb(getComputedStyle(probe).backgroundColor);
  probe.remove();
  const bgOf = (e) => { for (let n = e; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c[3] > 0.5) return c; } return behind; };
  const low = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let count = 0;
  for (let t = walker.nextNode(); t && count < 400; t = walker.nextNode()) {
    const e = t.parentElement;
    if (!e || !t.textContent.trim() || e.closest("svg:not(:has(foreignObject)), script, style") || !shown(e)) continue;
    count++;
    const fg = rgb(getComputedStyle(e).color), bg = bgOf(e);
    if (e.closest(".mm g.node.dim, .mm .dim, .steps [data-step]:not(.on)")) continue;
    const a = lum(fg) + 0.05, b = lum(bg) + 0.05, ratio = Math.max(a, b) / Math.min(a, b);
    if (ratio < 3) low.add(name(e) + " (" + ratio.toFixed(1) + ":1)");
  }
  if (low.size) issues.push("Hard to read, low contrast: " + [...low].slice(0, 3).join(", ") + ".");

  return { errors, issues };
})()`;

/** Longest a built page may keep changing before it's checked as it is. */
const SETTLE_MS = 6000;

/**
 * Runs in a built page (a prototype); resolves to a PageInspection with the text it rendered. Whatever the stack, it
 * checks what any page needs: that it rendered something, its scripts ran without errors, its files loaded, it didn't
 * reach for the network it doesn't have, and it has styles. The page's own reporter (preview.ts) records what happened
 * while it loaded, before this runs.
 */
export const PAGE_CHECK_SCRIPT = `(async () => {
  if (document.readyState !== "complete") await new Promise((r) => addEventListener("load", r, { once: true }));
  // Wait for the page to stop changing (an app fetching its data and rendering it), or give up and check it as it is.
  await new Promise((resolve) => {
    let quiet;
    const done = () => { observer.disconnect(); clearTimeout(quiet); resolve(); };
    const observer = new MutationObserver(() => { clearTimeout(quiet); quiet = setTimeout(done, 500); });
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    quiet = setTimeout(done, 500);
    setTimeout(done, ${SETTLE_MS});
  });
  const page = window.__pageReport || { errors: [], failed: [], blocked: [] };
  const errors = [...new Set(page.errors)].slice(0, 8);
  const issues = [];
  const short = (u) => { try { const url = new URL(u, location.href); return url.origin === location.origin ? url.pathname : url.href; } catch { return String(u); } };
  const list = (xs) => [...new Set(xs.map(short))].slice(0, 5).join(", ");

  const text = (document.body ? document.body.innerText : "").replace(/[ \\t]+\\n/g, "\\n").replace(/\\n{3,}/g, "\\n\\n").trim();
  const drawn = [...document.querySelectorAll("body *")].some((e) => {
    if (!/^(IMG|SVG|CANVAS|VIDEO|svg)$/.test(e.tagName) && !(e instanceof HTMLElement && e.childElementCount === 0 && e.textContent.trim())) return false;
    const r = e.getBoundingClientRect();
    return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== "hidden";
  });
  if (!text && !drawn) issues.push("The page is blank: nothing rendered." + (errors.length ? " The script errors above are the likely cause." : " Check that its script loaded and mounted into an element that exists."));

  const failed = [
    ...page.failed,
    ...performance.getEntriesByType("resource").filter((e) => e.responseStatus >= 400).map((e) => e.name),
  ];
  if (failed.length) issues.push("Files that didn't load: " + list(failed) + ". Paths are served from the page's folder; build them into it.");
  if (page.blocked.length) issues.push("Requests blocked because the page has no network: " + list(page.blocked) + ". Answer them from fixtures in the page, or bundle the files.");

  let rules = 0;
  const themeTargets = new Set();
  const collectThemeTargets = (list) => {
    for (const rule of list) {
      if (rule.selectorText) {
        const m = rule.selectorText.match(/data-theme\\s*=\\s*["']?([^"'\\]]+)["']?/);
        if (m) themeTargets.add(m[1]);
      }
      if (rule.cssRules) collectThemeTargets(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      rules += sheet.cssRules.length;
      collectThemeTargets(sheet.cssRules);
    } catch { rules++; }
  }
  if (!rules && !document.querySelector("[style]") && (text || drawn)) issues.push("No styles applied: the page has no CSS, so it won't look like the app. Include the project's styles in the build.");
  if (themeTargets.size && !document.documentElement.hasAttribute("data-theme") && !document.querySelector("[data-theme]")) {
    const names = [...themeTargets].slice(0, 3).join(", ");
    issues.push("Theme styles are bundled (for data-theme: " + names + ") but no element sets data-theme, so theme CSS variables stay unset. Set data-theme on <html> or call the app's theme initializer.");
  }

  if (document.documentElement.scrollWidth > innerWidth + 2) issues.push("The page is wider than the window (" + document.documentElement.scrollWidth + "px for " + innerWidth + "px); it scrolls sideways.");

  return { errors, issues, text: text.slice(0, 4000) };
})()`;
