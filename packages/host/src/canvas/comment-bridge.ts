import {COMMENT_FRAME_SOURCE} from '@n8n-werk/protocol/host-api/comments';
import {PREVIEW_SCHEME} from '@n8n-werk/protocol/host-api/preview';

/**
 * The page's side of comments, added to every page with the reporter. In comment mode a click pins a comment instead
 * of reaching the page: on the element under it, or (with Option, or on the page's background) on a free point. The
 * app sends down the pins to show; the page answers with where each is in its viewport, again after every scroll,
 * resize or change, so the app can draw the pins over the frame. The page can't reach the app any other way.
 */
export const COMMENT_BRIDGE = `(() => {
  const post = (msg) => parent.postMessage({ source: "${PREVIEW_SCHEME}", ...msg }, "*");
  const root = document.documentElement;
  let on = false;
  let pins = [];
  let hover = null;
  let frame = 0;

  const outline = () => {
    if (!hover) {
      hover = document.createElement("div");
      hover.setAttribute("aria-hidden", "true");
      hover.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;border:1.5px solid #ff8fa3;border-radius:4px;box-sizing:border-box;display:none";
      root.appendChild(hover);
      const style = document.createElement("style");
      // In comment mode the cursor is the new comment's pin, drawn like the app draws it (28px, the theme's
      // cta pink #ff91ac with a 2px white ring and a dark plus), its corner tip on the point a click pins.
      const shape = "M6 30A4 4 0 0 1 2 26V16A14 14 0 0 1 30 16A14 14 0 0 1 16 30Z";
      const pin = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="' + shape + '" fill="#fff" stroke="#fff" stroke-width="4" stroke-linejoin="round"/><path d="' + shape + '" fill="#ff91ac"/><path d="M16 12.5v7M12.5 16h7" stroke="#171717" stroke-width="1.6" stroke-linecap="round"/></svg>';
      style.textContent = "html.loop-commenting, html.loop-commenting * { cursor: url('data:image/svg+xml," + encodeURIComponent(pin) + "') 2 30, crosshair !important; }";
      root.appendChild(style);
    }
    return hover;
  };
  const textOf = (el) => (el.getAttribute("alt") || el.getAttribute("aria-label") || el.textContent || "").replace(/\\s+/g, " ").trim();
  const pathOf = (el) => {
    const parts = [];
    while (el && el.nodeType === 1 && el !== root) {
      if (el.id && document.querySelectorAll("#" + CSS.escape(el.id)).length === 1) {
        parts.unshift("#" + CSS.escape(el.id));
        break;
      }
      let i = 1;
      for (let s = el.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === el.tagName) i++;
      parts.unshift(el.tagName.toLowerCase() + ":nth-of-type(" + i + ")");
      el = el.parentElement;
    }
    return parts.join(" > ") || "body";
  };
  // The element a pin names: by its path while its text still starts the same, else the first of its tag that does.
  const find = (a) => {
    let el = null;
    try { el = document.querySelector(a.selector); } catch {}
    const want = (a.text || "").slice(0, 24);
    if (el && (!want || textOf(el).startsWith(want))) return el;
    if (!want) return null;
    for (const other of document.getElementsByTagName(a.tag)) if (textOf(other).startsWith(want)) return other;
    return null;
  };
  const report = () => {
    frame = 0;
    post({
      type: "comment-places",
      places: pins.map((p) => {
        const a = p.anchor;
        if (a.kind === "point") return { id: p.id, x: a.x - scrollX, y: a.y - scrollY, found: true };
        const el = find(a);
        if (!el) return { id: p.id, x: 0, y: 0, found: false };
        // There but not drawn (a closed menu or tab): its box is all zeros, so the pin waits until it shows again.
        if (!el.getClientRects().length) return { id: p.id, x: 0, y: 0, found: true, hidden: true };
        const r = el.getBoundingClientRect();
        return { id: p.id, x: r.left + r.width * a.fx, y: r.top + r.height * a.fy, found: true };
      }),
    });
  };
  const later = () => { if (pins.length && !frame) frame = requestAnimationFrame(report); };
  const clamp = (n) => Math.min(1, Math.max(0, n || 0));
  const isPage = (el) => !el || el.nodeType !== 1 || el === root || el === document.body;

  addEventListener("message", (e) => {
    const m = e.data;
    if (e.source !== parent || !m || m.source !== "${COMMENT_FRAME_SOURCE}") return;
    if (m.type === "mode") {
      on = !!m.on;
      root.classList.toggle("loop-commenting", on);
      outline().style.display = "none";
    } else if (m.type === "pins") {
      pins = Array.isArray(m.pins) ? m.pins : [];
      report();
    } else if (m.type === "reveal") {
      const pin = pins.find((p) => p.id === m.id);
      if (!pin) return;
      if (pin.anchor.kind === "point") scrollTo({ top: pin.anchor.y - innerHeight / 2, behavior: "smooth" });
      else find(pin.anchor)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  });
  addEventListener("scroll", later, true);
  addEventListener("resize", later);
  addEventListener("DOMContentLoaded", () => {
    // Says the page is there (a reload or a new frame), so the app sends the mode and the pins again.
    post({ type: "comment-ready" });
    new MutationObserver((records) => {
      if (records.some((r) => r.target !== hover)) later();
    }).observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  });

  // In comment mode the page gets none of the pointer's presses: they place pins.
  const stop = (e) => {
    if (!on) return false;
    e.preventDefault();
    e.stopImmediatePropagation();
    return true;
  };
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick", "auxclick"]) addEventListener(type, stop, true);
  addEventListener("click", (e) => {
    if (!stop(e)) return;
    const el = e.target;
    let anchor;
    if (!e.altKey && !isPage(el)) {
      const r = el.getBoundingClientRect();
      anchor = {
        kind: "element",
        selector: pathOf(el),
        tag: el.tagName.toLowerCase(),
        text: textOf(el).slice(0, 200),
        fx: clamp((e.clientX - r.left) / (r.width || 1)),
        fy: clamp((e.clientY - r.top) / (r.height || 1)),
      };
    } else anchor = { kind: "point", x: e.clientX + scrollX, y: e.clientY + scrollY };
    outline().style.display = "none";
    post({ type: "comment-pick", anchor, x: e.clientX, y: e.clientY });
  }, true);
  addEventListener("mousemove", (e) => {
    if (!on) return;
    const box = outline();
    if (e.altKey || isPage(e.target)) return void (box.style.display = "none");
    const r = e.target.getBoundingClientRect();
    Object.assign(box.style, {
      display: "block",
      left: r.left - 2 + "px",
      top: r.top - 2 + "px",
      width: r.width + 4 + "px",
      height: r.height + 4 + "px",
    });
  }, true);
})();`;
