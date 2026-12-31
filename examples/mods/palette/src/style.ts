/** Only the app's variables, so light, dark and themes work by themselves. */
export const STYLE = `
.myp-scrim {
  position: absolute; inset: 0; pointer-events: auto;
  display: flex; justify-content: center; align-items: flex-start; padding: 10vh 16px 16px;
  background: color-mix(in srgb, var(--color-canvas) 45%, transparent);
  -webkit-app-region: no-drag;
}
.myp-box {
  display: flex; flex-direction: column; width: min(540px, 100%); max-height: min(520px, 80vh);
  background: var(--color-surface); color: var(--color-ink);
  border: 1px solid var(--color-hairline-strong); border-top: 2px solid var(--color-primary);
  border-radius: var(--radius-xs, 4px); box-shadow: 0 18px 48px -12px rgb(0 0 0 / 0.35);
  font: 13px/1.3 var(--font-sans); overflow: hidden; text-align: left;
}
.myp-head { display: flex; align-items: center; gap: 8px; padding: 0 10px; border-bottom: 1px solid var(--color-hairline); }
.myp-prompt { font-family: var(--font-mono); color: var(--color-muted-ink); white-space: nowrap; }
.myp-input {
  flex: 1; min-width: 0; height: 34px; border: 0; outline: 0; background: transparent;
  color: inherit; font: 13px var(--font-mono);
}
.myp-input::placeholder { color: var(--color-muted-ink); }
.myp-list { overflow-y: auto; min-height: 0; padding-bottom: 4px; }
.myp-section {
  padding: 8px 10px 2px; color: var(--color-muted-ink);
  font-size: 10px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase;
}
.myp-row {
  display: flex; align-items: center; gap: 8px; height: 24px; padding: 0 10px 0 8px;
  border-left: 2px solid transparent; cursor: pointer; white-space: nowrap;
}
.myp-row[aria-selected="true"] { background: var(--color-selected); color: var(--color-on-selected); border-left-color: var(--color-primary); }
.myp-row[aria-disabled="true"] { cursor: default; }
.myp-title { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.myp-row[aria-disabled="true"] .myp-title { opacity: 0.45; }
.myp-alias {
  font: 11px var(--font-mono); padding: 0 5px; border-radius: 3px;
  border: 1px solid var(--color-hairline-strong); color: var(--color-muted-ink);
}
.myp-gap { flex: 1; }
.myp-reason { overflow: hidden; text-overflow: ellipsis; min-width: 0; font-size: 11px; color: var(--color-muted-ink); }
.myp-keys { font: 11px var(--font-mono); color: var(--color-muted-ink); }
.myp-row[aria-selected="true"] :is(.myp-alias, .myp-reason, .myp-keys) { color: inherit; }
.myp-empty { padding: 12px 10px; color: var(--color-muted-ink); }
.myp-status { padding: 0 10px; color: var(--color-muted-ink); font-size: 11px; }
.myp-status:not(:empty) { padding-block: 4px; border-top: 1px solid var(--color-hairline); }
.myp-foot {
  display: flex; flex-wrap: wrap; gap: 2px 10px; padding: 5px 10px;
  border-top: 1px solid var(--color-hairline); color: var(--color-muted-ink); font-size: 11px;
}
.myp-foot b { font: 11px var(--font-mono); color: var(--color-ink); }
.myp-hidden-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.myp-toast {
  position: absolute; left: 50%; bottom: 24px; transform: translateX(-50%); max-width: min(520px, 90%);
  padding: 8px 12px; background: var(--color-surface); color: var(--color-ink);
  border: 1px solid var(--color-hairline-strong); border-left: 2px solid var(--color-primary);
  border-radius: var(--radius-xs, 4px); box-shadow: 0 8px 24px -8px rgb(0 0 0 / 0.3); font: 12px var(--font-sans);
}
`;
