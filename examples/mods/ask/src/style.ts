/** Only the app's own variables, so light, dark and themes follow by themselves. */
const hover = 'color-mix(in srgb, var(--color-ink) 5%, transparent)';
const picked = 'color-mix(in srgb, var(--color-ink) 9%, transparent)';

export const CSS_TEXT = `
/* The app's own card gives way only while the panel is really there to answer on. */
body:has(.werk-ask[data-hides]) [data-nav-region="transcript"] [data-werk-ask-hidden] { display: none !important; }
.werk-ask { display: flex; flex-direction: column; flex-shrink: 0; min-height: 0; max-height: min(55vh, 32rem);
  overflow: hidden; border: 1px solid var(--color-hairline); border-radius: var(--radius-card);
  background: var(--color-surface); box-shadow: var(--shadow-md); color: var(--color-ink);
  font-size: var(--text-small-size); outline: none; }
.werk-ask:focus-visible { border-color: var(--color-focus-ring); }
.werk-ask :focus-visible { outline: 2px solid var(--color-focus-ring); outline-offset: -2px; }
.werk-ask-head { display: flex; align-items: baseline; gap: 8px; padding: 12px 16px 8px; }
.werk-ask-prompt { flex: 1; min-width: 0; margin: 0; max-height: 8em; overflow-y: auto; white-space: pre-wrap;
  overflow-wrap: anywhere; font-size: var(--text-body-size); font-weight: 500; }
.werk-ask-quiet { color: var(--color-muted-ink); }
.werk-ask-count { flex-shrink: 0; font-variant-numeric: tabular-nums; }
.werk-ask-body { display: flex; flex-direction: column; gap: 2px; min-height: 0; overflow-y: auto; padding: 0 8px 8px; }
.werk-ask-details { flex-shrink: 0; max-height: 9em; overflow-y: auto; padding: 0 8px 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
.werk-ask-row { display: flex; flex-shrink: 0; align-items: flex-start; gap: 10px; width: 100%; padding: 7px 8px;
  border-radius: var(--radius-control); text-align: start; }
.werk-ask-row:hover { background: ${hover}; }
.werk-ask-row[aria-checked="true"] { background: ${picked}; }
.werk-ask-key { flex-shrink: 0; width: 20px; border: 1px solid var(--color-hairline); border-radius: 5px;
  text-align: center; font-size: var(--text-caption-size); color: var(--color-muted-ink); }
.werk-ask-mark { display: flex; flex-shrink: 0; align-items: center; justify-content: center; width: 14px; height: 14px;
  margin-top: 3px; border: 1px solid var(--color-muted-soft); border-radius: 50%; font-size: 10px; line-height: 1; }
[role="checkbox"] > .werk-ask-mark { border-radius: 4px; }
[aria-checked="true"] > .werk-ask-mark { border-color: var(--color-ink); background: var(--color-ink); color: var(--color-canvas); }
.werk-ask-words { display: flex; flex: 1; flex-direction: column; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.werk-ask-tag { flex-shrink: 0; border-radius: var(--radius-pill); padding: 0 8px; background: var(--color-success-soft);
  color: var(--color-success-ink); font-size: var(--text-caption-size); }
.werk-ask-field { flex-shrink: 0; width: 100%; margin-top: 4px; padding: 8px 10px; resize: none;
  border: 1px solid var(--color-hairline); border-radius: var(--radius-control); background: transparent; color: var(--color-ink); }
.werk-ask-foot { display: flex; flex-shrink: 0; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 8px;
  border-top: 1px solid var(--color-hairline-soft); background: var(--color-surface-soft); }
.werk-ask-push { margin-left: auto; }
.werk-ask-button { height: 28px; padding: 0 10px; border-radius: var(--radius-control); color: var(--color-muted-ink); }
.werk-ask-button:hover:enabled { background: var(--color-surface-strong); color: var(--color-ink); }
.werk-ask-button:disabled { opacity: 0.4; }
.werk-ask-primary, .werk-ask-primary:hover:enabled { background: var(--color-ink); color: var(--color-canvas); }
.werk-ask-error { padding: 0 16px 8px; color: var(--color-error-ink); }
.werk-ask[data-away] { flex-direction: row; align-items: center; gap: 8px; padding: 4px 8px 4px 16px; box-shadow: none; }
`;
