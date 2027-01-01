// @ts-check
/// <reference path="../.types/werk.d.ts" />

/** The panel while it's open. @type {HTMLElement | undefined} */
let panel;
let back = () => false;

// The app's own colours, corners and font, so that it fits every theme.
werk.ui.style(`.starter {
  position: absolute; inset: 96px auto auto 50%; translate: -50%; width: 420px;
  display: grid; padding: 6px; outline: none; pointer-events: auto;
  background: var(--color-surface); color: var(--color-ink);
  border: 1px solid var(--color-hairline-strong);
  border-radius: var(--radius-card); box-shadow: var(--shadow-lg);
  font: var(--text-small-size) var(--font-sans);
}
.starter button { padding: 8px; border-radius: 6px; text-align: left; }
.starter button:hover { background: var(--color-floor-hover); }`);

function hide() {
  panel?.remove();
  if (panel && !back()) werk.focus.set('composer');
  panel = undefined;
}

function show() {
  if (panel) return hide();
  back = werk.focus.save(); // before the panel takes the keyboard
  panel = document.createElement('div');
  panel.className = 'starter';
  panel.tabIndex = -1;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Prompts');
  const lines = String(werk.settings.get('prompts') ?? '').split('\n');

  for (const prompt of lines.filter(line => line.trim())) {
    const row = document.createElement('button');
    row.textContent = `${panel.children.length + 1}  ${prompt}`;
    row.onclick = () => (hide(), werk.composer.insert(prompt));
    panel.append(row);
  }

  // While the keyboard is in here, other mods don't get its keys.
  panel.onkeydown = event => {
    const row = /^[1-9]$/.test(event.key) && panel?.children[+event.key - 1];
    if (!row && event.key !== 'Escape') return;
    event.preventDefault(); // or the number is typed where the keyboard goes
    if (row instanceof HTMLElement) row.click();
    else hide();
  };

  werk.ui.root().append(panel);
  panel.focus();
}

werk.keys.on('Cmd+Shift+P', show);
werk.commands.register({id: 'open', title: 'Prompts: write one', run: show});
// What `werk` made goes by itself. This gives the keyboard back too.
werk.onStop(hide);
