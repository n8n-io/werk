/** Only the app's variables, sizes too, so light, dark, themes and a larger text work by themselves. */
export const STYLE = `
.myp-scrim {
  position: absolute; inset: 0; pointer-events: auto;
  display: flex; justify-content: center; align-items: flex-start; padding: 13vh 16px 16px;
  background: rgb(0 0 0 / 0.18); backdrop-filter: blur(2px);
  -webkit-app-region: no-drag;
  animation: myp-fade 90ms ease-out;
}
.myp-box {
  --myp-text: var(--text-body-size, 14px);
  --myp-small: var(--text-caption-size, 12px);
  --myp-quiet: color-mix(in srgb, var(--color-ink) 62%, transparent);
  --myp-soft: color-mix(in srgb, var(--color-ink) 7%, transparent);
  position: relative; display: flex; flex-direction: column; overflow: hidden; text-align: left;
  width: min(calc(var(--myp-text) * 47), 100%);
  background: color-mix(in srgb, var(--color-surface) 94%, transparent); color: var(--color-ink);
  backdrop-filter: blur(40px) saturate(1.5);
  border-radius: var(--radius-dialog, 16px);
  box-shadow: 0 0 0 1px var(--color-hairline-strong), inset 0 1px 0 rgb(255 255 255 / 0.06), 0 28px 72px -16px rgb(0 0 0 / 0.5);
  font: 400 var(--myp-text)/1.4 var(--font-sans);
  animation: myp-rise 130ms cubic-bezier(0.2, 0.9, 0.3, 1);
}
@keyframes myp-fade { from { opacity: 0; } }
@keyframes myp-rise { from { opacity: 0; transform: translateY(-6px) scale(0.985); } }
@media (prefers-reduced-motion: reduce) { .myp-scrim, .myp-box, .myp-menu { animation: none; } }

.myp-icon { width: 1.15em; height: 1.15em; flex: none; color: var(--myp-quiet); }
.myp-head { display: flex; align-items: center; gap: 11px; padding: 0 18px; }
.myp-prompt { color: var(--myp-quiet); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 55%; }
.myp-input {
  flex: 1; min-width: 0; height: calc(var(--myp-text) * 3.7); border: 0; outline: 0; background: transparent;
  color: inherit; font: inherit; font-size: 1.1em; caret-color: var(--color-primary);
}
.myp-input::placeholder { color: var(--myp-quiet); }

.myp-tabs { display: flex; gap: 4px; padding: 0 12px 10px; border-bottom: 1px solid var(--color-hairline); }
.myp-tab {
  display: flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 99px; cursor: pointer;
  color: var(--myp-quiet); font-size: var(--myp-small);
}
.myp-tab:hover { color: var(--color-ink); }
.myp-tab[aria-pressed="true"] { background: var(--myp-soft); color: var(--color-ink); font-weight: 500; }
.myp-sign { font-family: var(--font-mono); font-weight: 400; opacity: 0.65; }

/* One height, so the box stays still while you type. */
.myp-list {
  height: min(calc(var(--myp-text) * 30), 52vh); overflow-y: auto; padding: 0 6px 8px;
  scroll-padding: calc(var(--myp-small) * 2.8) 0 8px; scrollbar-width: thin; outline: none;
}
.myp-section {
  padding: 12px 12px 5px; color: var(--myp-quiet); font-size: var(--myp-small); font-weight: 500;
}
.myp-row {
  display: flex; align-items: center; gap: 11px; padding: 0 12px; min-height: calc(var(--myp-text) * 2.6);
  border-radius: var(--radius-control, 8px); cursor: pointer; white-space: nowrap;
}
.myp-compact .myp-row { min-height: calc(var(--myp-text) * 2); }
.myp-compact .myp-section { padding-top: 8px; padding-bottom: 2px; }
.myp-row[aria-selected="true"] { background: color-mix(in srgb, var(--color-ink) 11%, transparent); }
.myp-row[aria-selected="true"] > .myp-icon { color: var(--color-ink); }
.myp-row[aria-disabled="true"] { cursor: default; }
.myp-row[aria-disabled="true"] > :is(.myp-title, .myp-icon) { opacity: 0.5; }
.myp-title { overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto; }
.myp-title mark { background: none; color: color-mix(in srgb, var(--color-primary) 55%, var(--color-ink)); font-weight: 600; }
.myp-detail, .myp-note { color: var(--myp-quiet); font-size: var(--myp-small); overflow: hidden; text-overflow: ellipsis; }
.myp-detail { flex: 0 1000 auto; min-width: 3em; }
.myp-note { flex: none; max-width: 45%; }
.myp-gap { flex: 1; }
.myp-alias {
  flex: none; padding: 1px 7px; border-radius: 99px; background: var(--myp-soft);
  color: var(--myp-quiet); font: var(--myp-small) var(--font-mono);
}
.myp-state { flex: none; display: flex; align-items: center; gap: 7px; color: var(--myp-quiet); font-size: var(--myp-small); }
.myp-state::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--color-success-ink); }
.myp-waiting { color: var(--color-ink); }
.myp-waiting::before { background: var(--color-attention, var(--color-primary)); }
.myp-keys { flex: none; display: flex; gap: 3px; }
.myp-key {
  min-width: 1.65em; box-sizing: border-box; padding: 1px 4px; border-radius: 5px; text-align: center;
  background: var(--myp-soft); color: var(--myp-quiet); font: 500 var(--myp-small)/1.5 var(--font-sans);
}
.myp-row > .myp-chevron, .myp-row > .myp-pin { width: 1em; height: 1em; }

.myp-empty { display: grid; place-content: center; justify-items: center; gap: 6px; height: 100%; color: var(--myp-quiet); text-align: center; }
.myp-empty strong { color: var(--color-ink); font-weight: 500; }
.myp-status { padding: 0 18px; color: var(--myp-quiet); font-size: var(--myp-small); }
.myp-status:not(:empty) { padding-block: 7px; border-top: 1px solid var(--color-hairline); }
.myp-foot {
  display: flex; align-items: center; gap: 4px 16px; padding: 8px 18px; border-top: 1px solid var(--color-hairline);
  background: color-mix(in srgb, var(--color-ink) 3%, transparent); color: var(--myp-quiet); font-size: var(--myp-small);
  white-space: nowrap;
}
.myp-hint { display: flex; align-items: center; gap: 6px; color: inherit; }
.myp-press { cursor: pointer; }
.myp-press:hover { color: var(--color-ink); }

.myp-menu {
  position: absolute; right: 10px; bottom: calc(var(--myp-small) * 3.6); min-width: 16em; padding: 5px;
  background: var(--color-surface-card, var(--color-surface)); border-radius: var(--radius-feature, 12px);
  box-shadow: 0 0 0 1px var(--color-hairline-strong), 0 16px 40px -12px rgb(0 0 0 / 0.5);
  animation: myp-fade 80ms ease-out;
}
.myp-menu .myp-row { min-height: calc(var(--myp-text) * 2.3); padding: 0 9px; }
.myp-hidden-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.myp-toast {
  position: absolute; left: 50%; bottom: 24px; transform: translateX(-50%); max-width: min(520px, 90%);
  padding: 10px 14px; background: var(--color-surface-card, var(--color-surface)); color: var(--color-ink);
  border-radius: var(--radius-feature, 12px); box-shadow: 0 0 0 1px var(--color-hairline-strong), 0 12px 32px -8px rgb(0 0 0 / 0.4);
  font: var(--text-body-size, 14px)/1.4 var(--font-sans);
}
`;
