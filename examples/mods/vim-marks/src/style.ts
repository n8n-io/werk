/** With the app's own variables, so that it fits every theme. */
export const CSS_TEXT = `
.vim-marks {
  position: absolute; left: 50%; translate: -50%; box-sizing: border-box; pointer-events: auto; outline: none;
  background: var(--color-surface); color: var(--color-ink); border: 1px solid var(--color-hairline-strong);
  border-radius: var(--radius-card); box-shadow: var(--shadow-lg); font: var(--text-small-size) var(--font-sans);
}
.vim-marks-note, .vim-marks-ask { top: 56px; padding: 6px 12px; white-space: nowrap; }
.vim-marks-list { top: 96px; width: min(560px, 90vw); max-height: 60vh; overflow: auto; padding: 6px; }
.vim-marks-list div { display: flex; gap: 10px; padding: 7px 8px; border-radius: 6px; }
.vim-marks-list div[aria-selected=true] { background: var(--color-selected); color: var(--color-on-selected); }
.vim-marks kbd { font-family: var(--font-mono); min-width: 1ch; }
.vim-marks-list span { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.vim-marks small { max-width: 30%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; opacity: 0.6; }
.vim-marks p { margin: 0; padding: 6px 8px 2px; color: var(--color-muted-ink); }
`;
