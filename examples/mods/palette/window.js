// Made by build.mjs from src/: change that, not this.
(() => {
  // src/style.ts
  const STYLE = `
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

  // src/icons.ts
  const SHAPES = {
    search: [
      ['path', {d: 'm21 21-4.34-4.34'}],
      ['circle', {cx: '11', cy: '11', r: '8'}],
    ],
    thread: [
      [
        'path',
        {
          d: 'M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z',
        },
      ],
    ],
    file: [
      [
        'path',
        {
          d: 'M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z',
        },
      ],
      ['path', {d: 'M14 2v5a1 1 0 0 0 1 1h5'}],
    ],
    folder: [
      [
        'path',
        {
          d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z',
        },
      ],
    ],
    more: [
      ['circle', {cx: '12', cy: '12', r: '1'}],
      ['circle', {cx: '19', cy: '12', r: '1'}],
      ['circle', {cx: '5', cy: '12', r: '1'}],
    ],
    draft: [
      [
        'path',
        {d: 'M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7'},
      ],
      [
        'path',
        {
          d: 'M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z',
        },
      ],
    ],
    command: [
      [
        'path',
        {
          d: 'M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3',
        },
      ],
    ],
    mod: [
      [
        'path',
        {
          d: 'M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2',
        },
      ],
      ['rect', {x: '14', y: '2', width: '8', height: '8', rx: '1'}],
    ],
    pin: [
      ['path', {d: 'M12 17v5'}],
      [
        'path',
        {
          d: 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
        },
      ],
    ],
    plus: [
      ['path', {d: 'M5 12h14'}],
      ['path', {d: 'M12 5v14'}],
    ],
    archive: [
      ['rect', {width: '20', height: '5', x: '2', y: '3', rx: '1'}],
      ['path', {d: 'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8'}],
      ['path', {d: 'M10 12h4'}],
    ],
    right: [
      ['path', {d: 'M5 12h14'}],
      ['path', {d: 'm12 5 7 7-7 7'}],
    ],
    left: [
      ['path', {d: 'm12 19-7-7 7-7'}],
      ['path', {d: 'M19 12H5'}],
    ],
    branchPlus: [
      ['path', {d: 'M6 3v12'}],
      ['path', {d: 'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'}],
      ['path', {d: 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'}],
      ['path', {d: 'M15 6a9 9 0 0 0-9 9'}],
      ['path', {d: 'M18 15v6'}],
      ['path', {d: 'M21 18h-6'}],
    ],
    worktrees: [
      ['path', {d: 'M18 19a5 5 0 0 1-5-5v8'}],
      [
        'path',
        {
          d: 'M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5',
        },
      ],
      ['circle', {cx: '13', cy: '12', r: '2'}],
      ['circle', {cx: '20', cy: '19', r: '2'}],
    ],
    settings: [
      [
        'path',
        {
          d: 'M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915',
        },
      ],
      ['circle', {cx: '12', cy: '12', r: '3'}],
    ],
    model: [
      ['path', {d: 'M12 20v2'}],
      ['path', {d: 'M12 2v2'}],
      ['path', {d: 'M17 20v2'}],
      ['path', {d: 'M17 2v2'}],
      ['path', {d: 'M2 12h2'}],
      ['path', {d: 'M2 17h2'}],
      ['path', {d: 'M2 7h2'}],
      ['path', {d: 'M20 12h2'}],
      ['path', {d: 'M20 17h2'}],
      ['path', {d: 'M20 7h2'}],
      ['path', {d: 'M7 20v2'}],
      ['path', {d: 'M7 2v2'}],
      ['rect', {x: '4', y: '4', width: '16', height: '16', rx: '2'}],
      ['rect', {x: '8', y: '8', width: '8', height: '8', rx: '1'}],
    ],
    bot: [
      ['path', {d: 'M12 8V4H8'}],
      ['rect', {width: '16', height: '12', x: '4', y: '8', rx: '2'}],
      ['path', {d: 'M2 14h2'}],
      ['path', {d: 'M20 14h2'}],
      ['path', {d: 'M15 13v2'}],
      ['path', {d: 'M9 13v2'}],
    ],
    brain: [
      ['path', {d: 'M12 18V5'}],
      ['path', {d: 'M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4'}],
      ['path', {d: 'M17.598 6.5A3 3 0 1 0 12 5a3 3 0 1 0-5.598 1.5'}],
      ['path', {d: 'M17.997 5.125a4 4 0 0 1 2.526 5.77'}],
      ['path', {d: 'M18 18a4 4 0 0 0 2-7.464'}],
      ['path', {d: 'M19.967 17.483A4 4 0 1 1 12 18a4 4 0 1 1-7.967-.517'}],
      ['path', {d: 'M6 18a4 4 0 0 1-2-7.464'}],
      ['path', {d: 'M6.003 5.125a4 4 0 0 0-2.526 5.77'}],
    ],
    layers: [
      [
        'path',
        {
          d: 'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z',
        },
      ],
      [
        'path',
        {
          d: 'M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12',
        },
      ],
      [
        'path',
        {
          d: 'M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17',
        },
      ],
    ],
    globe: [
      ['circle', {cx: '12', cy: '12', r: '10'}],
      ['path', {d: 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20'}],
      ['path', {d: 'M2 12h20'}],
    ],
    x: [
      ['path', {d: 'M18 6 6 18'}],
      ['path', {d: 'm6 6 12 12'}],
    ],
    splitRight: [
      ['path', {d: 'M12 2v20'}],
      ['path', {d: 'M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3'}],
      ['path', {d: 'M8 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3'}],
    ],
    splitDown: [
      ['path', {d: 'M2 12h20'}],
      ['path', {d: 'M21 16v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3'}],
      ['path', {d: 'M3 8V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3'}],
    ],
    terminal: [
      ['path', {d: 'M12 19h8'}],
      ['path', {d: 'm4 17 6-6-6-6'}],
    ],
    bug: [
      ['path', {d: 'M12 20v-9'}],
      ['path', {d: 'M14 7a4 4 0 0 1 4 4v3a6 6 0 0 1-12 0v-3a4 4 0 0 1 4-4z'}],
      ['path', {d: 'M14.12 3.88 16 2'}],
      ['path', {d: 'M21 21a4 4 0 0 0-3.81-4'}],
      ['path', {d: 'M21 5a4 4 0 0 1-3.55 3.97'}],
      ['path', {d: 'M22 13h-4'}],
      ['path', {d: 'M3 21a4 4 0 0 1 3.81-4'}],
      ['path', {d: 'M3 5a4 4 0 0 0 3.55 3.97'}],
      ['path', {d: 'M6 13H2'}],
      ['path', {d: 'm8 2 1.88 1.88'}],
      ['path', {d: 'M9 7.13V6a3 3 0 1 1 6 0v1.13'}],
    ],
    idea: [
      [
        'path',
        {
          d: 'M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5',
        },
      ],
      ['path', {d: 'M9 18h6'}],
      ['path', {d: 'M10 22h4'}],
    ],
    help: [
      ['circle', {cx: '12', cy: '12', r: '10'}],
      ['path', {d: 'm4.93 4.93 4.24 4.24'}],
      ['path', {d: 'm14.83 9.17 4.24-4.24'}],
      ['path', {d: 'm14.83 14.83 4.24 4.24'}],
      ['path', {d: 'm9.17 14.83-4.24 4.24'}],
      ['circle', {cx: '12', cy: '12', r: '4'}],
    ],
    import: [
      [
        'path',
        {
          d: 'M4 11V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-1',
        },
      ],
      ['path', {d: 'M14 2v5a1 1 0 0 0 1 1h5'}],
      ['path', {d: 'M2 15h10'}],
      ['path', {d: 'm9 18 3-3-3-3'}],
    ],
    panelLeft: [
      ['rect', {width: '18', height: '18', x: '3', y: '3', rx: '2'}],
      ['path', {d: 'M9 3v18'}],
    ],
    panelRight: [
      ['rect', {width: '18', height: '18', x: '3', y: '3', rx: '2'}],
      ['path', {d: 'M15 3v18'}],
    ],
    panelBottom: [
      ['rect', {width: '18', height: '18', x: '3', y: '3', rx: '2'}],
      ['path', {d: 'M3 15h18'}],
    ],
    threads: [
      [
        'path',
        {
          d: 'M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z',
        },
      ],
      [
        'path',
        {
          d: 'M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1',
        },
      ],
    ],
    diff: [
      [
        'path',
        {
          d: 'M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z',
        },
      ],
      ['path', {d: 'M9 10h6'}],
      ['path', {d: 'M12 13V7'}],
      ['path', {d: 'M9 17h6'}],
    ],
    tasks: [
      ['path', {d: 'M13 5h8'}],
      ['path', {d: 'M13 12h8'}],
      ['path', {d: 'M13 19h8'}],
      ['path', {d: 'm3 17 2 2 4-4'}],
      ['path', {d: 'm3 7 2 2 4-4'}],
    ],
    notebook: [
      ['path', {d: 'M2 6h4'}],
      ['path', {d: 'M2 10h4'}],
      ['path', {d: 'M2 14h4'}],
      ['path', {d: 'M2 18h4'}],
      ['rect', {width: '16', height: '20', x: '4', y: '2', rx: '2'}],
      ['path', {d: 'M9.5 8h5'}],
      ['path', {d: 'M9.5 12H16'}],
      ['path', {d: 'M9.5 16H14'}],
    ],
    plug: [
      ['path', {d: 'M12 22v-5'}],
      ['path', {d: 'M15 8V2'}],
      [
        'path',
        {
          d: 'M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z',
        },
      ],
      ['path', {d: 'M9 8V2'}],
    ],
    mic: [
      ['path', {d: 'M12 19v3'}],
      ['path', {d: 'M19 10v2a7 7 0 0 1-14 0v-2'}],
      ['rect', {x: '9', y: '2', width: '6', height: '13', rx: '3'}],
    ],
    fileSearch: [
      [
        'path',
        {
          d: 'M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z',
        },
      ],
      ['path', {d: 'M14 2v5a1 1 0 0 0 1 1h5'}],
      ['circle', {cx: '11.5', cy: '14.5', r: '2.5'}],
      ['path', {d: 'M13.3 16.3 15 18'}],
    ],
    textSearch: [
      ['path', {d: 'M21 5H3'}],
      ['path', {d: 'M10 12H3'}],
      ['path', {d: 'M10 19H3'}],
      ['circle', {cx: '17', cy: '15', r: '3'}],
      ['path', {d: 'm21 19-1.9-1.9'}],
    ],
    filePlus: [
      [
        'path',
        {
          d: 'M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z',
        },
      ],
      ['path', {d: 'M14 2v5a1 1 0 0 0 1 1h5'}],
      ['path', {d: 'M9 15h6'}],
      ['path', {d: 'M12 18v-6'}],
    ],
    tree: [
      [
        'path',
        {
          d: 'M20 10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5a1 1 0 0 1-.8-.4l-.9-1.2A1 1 0 0 0 15 3h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z',
        },
      ],
      [
        'path',
        {
          d: 'M20 21a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1h-2.9a1 1 0 0 1-.88-.55l-.42-.85a1 1 0 0 0-.92-.6H13a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z',
        },
      ],
      ['path', {d: 'M3 5a2 2 0 0 0 2 2h3'}],
      ['path', {d: 'M3 3v13a2 2 0 0 0 2 2h3'}],
    ],
    palette: [
      [
        'path',
        {
          d: 'M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z',
        },
      ],
      ['circle', {cx: '13.5', cy: '6.5', r: '.5', fill: 'currentColor'}],
      ['circle', {cx: '17.5', cy: '10.5', r: '.5', fill: 'currentColor'}],
      ['circle', {cx: '6.5', cy: '12.5', r: '.5', fill: 'currentColor'}],
      ['circle', {cx: '8.5', cy: '7.5', r: '.5', fill: 'currentColor'}],
    ],
  };

  const OF_COMMAND = {
    'explorer:files': 'fileSearch',
    'explorer:search': 'textSearch',
    'explorer:browse': 'folder',
    'explorer:new': 'filePlus',
    'explorer:open': 'tree',
    'new-thread': 'plus',
    'new-sub-thread': 'plus',
    'archive-thread': 'archive',
    'next-needy': 'right',
    'new-worktree': 'branchPlus',
    'manage-worktrees': 'worktrees',
    'workspace-settings': 'settings',
    project: 'folder',
    'new-tab': 'layers',
    'new-browser': 'globe',
    'close-tab': 'x',
    'next-tab': 'right',
    'prev-tab': 'left',
    'split-right': 'splitRight',
    'split-down': 'splitDown',
    'toggle-terminal': 'terminal',
    'report-bug': 'bug',
    'suggest-idea': 'idea',
    report: 'help',
    import: 'import',
    sidebar: 'panelLeft',
    'nav-back': 'left',
    'nav-forward': 'right',
    'toggle-panel': 'panelRight',
    'panel-dock-left': 'panelLeft',
    'panel-dock-right': 'panelRight',
    'panel-dock-bottom': 'panelBottom',
    'voice-control': 'mic',
    model: 'model',
    subagent: 'bot',
    effort: 'brain',
    'subagent-effort': 'brain',
    threads: 'threads',
    changes: 'diff',
    bots: 'bot',
    todos: 'tasks',
    memory: 'brain',
    scratchpad: 'notebook',
    mcp: 'plug',
    settings: 'settings',
  };

  function commandIcon({id, mod}) {
    if (mod) return mod.id === 'themes' ? 'palette' : 'mod';

    return Object.hasOwn(OF_COMMAND, id)
      ? (OF_COMMAND[id] ?? 'command')
      : 'command';
  }

  const SVG = 'http://www.w3.org/2000/svg';

  function icon(name) {
    const svg = document.createElementNS(SVG, 'svg');
    for (const [key, value] of Object.entries({
      class: 'myp-icon',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    }))
      svg.setAttribute(key, value);

    for (const [tag, attributes] of SHAPES[name]) {
      const shape = document.createElementNS(SVG, tag);
      for (const [key, value] of Object.entries(attributes))
        shape.setAttribute(key, value);
      svg.append(shape);
    }

    return svg;
  }

  // src/rank.ts
  const HALF_LIFE = 5 * 24 * 60 * 60 * 1e3;
  const MAX_ALIAS = 24;
  const MAX_REMEMBERED = 300;
  const isRecord = v =>
    typeof v === 'object' && v !== null && !Array.isArray(v);

  const strings = v =>
    Array.isArray(v) ? v.filter(s => typeof s === 'string') : [];

  function readPrefs(get) {
    const aliases = get('aliases');
    const usage = get('usage');

    return {
      pinned: strings(get('pinned')),
      hidden: strings(get('hidden')),
      aliases: Object.fromEntries(
        Object.entries(isRecord(aliases) ? aliases : {}).filter(
          e => typeof e[1] === 'string' && e[1] !== '',
        ),
      ),
      usage: Object.fromEntries(
        Object.entries(isRecord(usage) ? usage : {}).filter(
          e =>
            isRecord(e[1]) &&
            Number.isFinite(e[1].score) &&
            Number.isFinite(e[1].at),
        ),
      ),
    };
  }

  function frecency(prefs, id, now) {
    const used = prefs.usage[id];

    return used
      ? used.score * 0.5 ** (Math.max(0, now - used.at) / HALF_LIFE)
      : 0;
  }

  function recordUse(prefs, id, now) {
    const usage = {
      ...prefs.usage,
      [id]: {score: frecency(prefs, id, now) + 1, at: now},
    };

    const kept = Object.entries(usage)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_REMEMBERED);

    return {...prefs, usage: Object.fromEntries(kept)};
  }

  const toggle = (list, id) =>
    list.includes(id) ? list.filter(x => x !== id) : [...list, id];

  const togglePin = (prefs, id) => ({
    ...prefs,
    pinned: toggle(prefs.pinned, id),
    hidden: prefs.hidden.filter(x => x !== id),
  });

  const toggleHidden = (prefs, id) => ({
    ...prefs,
    hidden: toggle(prefs.hidden, id),
    pinned: prefs.pinned.filter(x => x !== id),
  });

  const normalize = text => text.trim().toLowerCase().replace(/\s+/g, ' ');
  const keyLabel = (key, mac) =>
    mac ? key : key.replace('⌥', 'Alt+').replace('⌘', 'Ctrl+');

  function setAlias(prefs, id, alias) {
    const next = normalize(alias).slice(0, MAX_ALIAS);
    const aliases = Object.fromEntries(
      Object.entries(prefs.aliases).filter(([k, v]) => k !== id && v !== next),
    );

    return {...prefs, aliases: next ? {...aliases, [id]: next} : aliases};
  }

  function wordMatch(q, text) {
    let best = 0;

    for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1)) {
      if (at > 0 && !/[\s/:(\-_.“"]/.test(text[at - 1] ?? '')) continue;
      const whole = !/^[\p{L}\p{N}]/u.test(text.slice(at + q.length));
      const place = (at === 0 ? 3 : 1) + (whole ? 1 : 0);
      if (place > best) best = place;
    }

    return best;
  }

  function inOrder(q, text) {
    let i = 0;
    for (const char of text) if (char === q[i]) i++;

    return i === q.length;
  }

  function match(q, title, {keywords = '', alias, loose = false} = {}) {
    if (alias === q) return [6, 0];
    if (alias?.startsWith(q)) return [5, 0];
    const lower = title.toLowerCase();
    const word = wordMatch(q, lower);
    if (word) return [4, word];
    if (lower.includes(q)) return [3, 0];
    const all = `${lower} ${keywords.toLowerCase()}`;
    if (q.split(' ').every(term => all.includes(term))) return [2, 0];
    if (loose && q.length > 1 && inOrder(q.replaceAll(' ', ''), lower))
      return [1, 0];

    return null;
  }

  function marks(typed, title) {
    const q = normalize(typed);
    const lower = title.toLowerCase();
    if (!q || lower.length !== title.length) return [];

    const starts = part => {
      let first = -1;

      for (
        let at = lower.indexOf(part);
        at >= 0;
        at = lower.indexOf(part, at + 1)
      ) {
        if (first < 0) first = at;
        if (at === 0 || /[\s/:(\-_.“"]/.test(lower[at - 1] ?? '')) return at;
      }

      return first;
    };

    const whole = starts(q);
    if (whole >= 0) return [[whole, whole + q.length]];
    const terms = q
      .split(' ')
      .map(term => [starts(term), starts(term) + term.length])
      .filter(([from2]) => from2 >= 0)
      .sort((x, y) => x[0] - y[0]);

    if (terms.length)
      return terms.filter(
        ([from2], i) => i === 0 || from2 >= (terms[i - 1]?.[1] ?? 0),
      );
    const letters = q.replaceAll(' ', '');
    if (!inOrder(letters, lower)) return [];
    const out = [];
    let from = 0;

    for (const letter of letters) {
      const at = lower.indexOf(letter, from);
      const last = out.at(-1);
      if (last?.[1] === at) last[1] = at + 1;
      else out.push([at, at + 1]);
      from = at + 1;
    }

    return out;
  }

  // src/items.ts
  const SCOPES = [
    {id: 'all', name: 'All', hint: 'Search threads, files and commands…'},
    {id: 'threads', name: 'Threads', sign: '@', hint: 'Go to a thread…'},
    {id: 'files', name: 'Files', sign: '/', hint: 'Open a file…'},
    {id: 'commands', name: 'Commands', sign: '>', hint: 'Run a command…'},
  ];

  const MANY = 100;
  const SUGGESTED = 5;
  const STARTERS = [
    'new-thread',
    'next-needy',
    'model',
    'split-right',
    'toggle-terminal',
    'new-worktree',
    'settings',
  ];

  const threadKey = id => `thread:${id}`;

  function fileItem(path) {
    const cut = path.lastIndexOf('/');

    return {
      kind: 'file',
      id: `file:${path}`,
      title: path.slice(cut + 1),
      icon: 'file',
      path,
      ...(cut > 0 ? {detail: path.slice(0, cut)} : {}),
    };
  }

  function sections(
    source,
    prefs,
    {scope, query, showHidden = false, now = Date.now()},
  ) {
    const q = normalize(query);
    const names = new Map(source.workspaces.map(w => [w.id, w.name]));
    const hidden = new Set(prefs.hidden);
    const pinned = new Set(prefs.pinned);
    const seen = /* @__PURE__ */ new Set();
    const alike = /* @__PURE__ */ new Set();
    for (const {title} of source.commands)
      (seen.has(title) ? alike : seen).add(title);

    const command = c => {
      const alias = prefs.aliases[c.id];
      const from = c.mod?.name ?? (alike.has(c.title) ? 'Werk' : void 0);

      return {
        kind: 'command',
        id: c.id,
        title: c.title,
        icon: commandIcon(c),
        command: c,
        ...(alias ? {alias} : {}),
        ...(from ? {detail: from} : {}),
      };
    };

    const thread = t => {
      const workspace = names.get(t.workspaceId);

      return {
        kind: 'thread',
        id: threadKey(t.id),
        title: t.title || 'New thread',
        icon: 'thread',
        thread: t,
        ...(workspace ? {detail: workspace} : {}),
      };
    };

    const shown = source.commands.filter(c => !hidden.has(c.id));
    const usable = shown.filter(c => !c.unavailable);
    const others = source.threads.filter(t => t.id !== source.current);
    const out = [];

    const add = (name, items) => {
      if (items.length) out.push({name, items});
    };

    const rank = (all2, item, keywords) =>
      all2
        .map((each, index) => {
          const made = item(each);
          const isCommand = made.kind === 'command';

          return {
            item: made,
            index,
            fit: match(q, made.title, {
              keywords: keywords(each),
              alias: isCommand ? made.alias : void 0,
              // Letters here and there find a command by its initials, and in long titles nearly anything.
              loose: isCommand,
            }),
            used: frecency(prefs, made.id, now),
            pinned: pinned.has(made.id),
            off: isCommand && Boolean(made.command.unavailable),
          };
        })
        .flatMap(each => (each.fit ? [{...each, fit: each.fit}] : []))
        .sort(
          (a, b) =>
            Number(a.off) - Number(b.off) ||
            b.fit[0] - a.fit[0] ||
            b.used - a.used ||
            Number(b.pinned) - Number(a.pinned) ||
            b.fit[1] - a.fit[1] ||
            a.index - b.index,
        );

    const rankCommands = all2 =>
      rank(
        all2,
        command,
        c => `${c.keywords ?? ''} ${c.group} ${c.mod?.name ?? ''}`,
      );

    const hiddenOnes = () => {
      if (!showHidden || (scope !== 'all' && scope !== 'commands')) return;
      const all2 = source.commands.filter(c => hidden.has(c.id));
      add(
        'Hidden',
        q ? rankCommands(all2).map(r => r.item) : all2.map(command),
      );
    };

    if (q) {
      const found = [];

      const take = (name, only, ranked, few) => {
        if (!ranked.length) return;
        const meant = ranked.filter(r => r.fit[0] >= 4).length;
        const room = Math.min(few, Math.max(2, meant));
        const cut = scope === 'all' && ranked.length > room + 1;
        const items = ranked.slice(0, cut ? room : MANY).map(r => r.item);
        if (cut)
          items.push({
            kind: 'more',
            id: `more:${name}`,
            title: `All ${ranked.length} ${name.toLowerCase()}`,
            icon: 'more',
            scope: only,
          });
        found.push({
          name,
          items,
          best: ranked[0]?.off ? 0 : (ranked[0]?.fit[0] ?? 0),
        });
      };

      if (scope === 'all' || scope === 'commands')
        take('Commands', 'commands', rankCommands(shown), 5);

      if (scope === 'all' || scope === 'threads') {
        take(
          'Threads',
          'threads',
          rank(
            source.threads,
            thread,
            t => `${names.get(t.workspaceId) ?? ''} ${t.branch ?? ''}`,
          ),
          5,
        );

        const places = source.workspaces.flatMap(w => {
          const last = source.threads.find(t => t.workspaceId === w.id);

          return last ? [{w, last}] : [];
        });

        take(
          'Workspaces',
          'threads',
          rank(
            places,
            ({w, last}) => ({
              kind: 'workspace',
              id: `workspace:${w.id}`,
              title: w.name,
              icon: 'folder',
              thread: last,
              detail: last.title || 'New thread',
            }),
            () => '',
          ),
          3,
        );
      }

      for (const {name, items} of found.sort((a, b) => b.best - a.best))
        add(name, items);
      if (scope === 'all' && source.files.length > 6)
        add('Files', [
          ...source.files.slice(0, 5).map(fileItem),
          {
            kind: 'more',
            id: 'more:Files',
            title: 'More files',
            icon: 'more',
            scope: 'files',
          },
        ]);
      else if (scope === 'all' || scope === 'files')
        add('Files', source.files.map(fileItem));
      hiddenOnes();
      const prompt = query.trim();
      if ((scope === 'all' || scope === 'threads') && prompt.length > 2)
        add('Start something new', [
          {
            kind: 'draft',
            id: 'draft',
            title: `New thread: “${prompt}”`,
            icon: 'draft',
            prompt,
          },
        ]);

      return out;
    }

    if (scope === 'files') {
      add('Changed files', source.files.map(fileItem));

      return out;
    }

    if (scope === 'threads') {
      const here = source.threads.find(
        t => t.id === source.current,
      )?.workspaceId;

      const calm = others.filter(
        t => !t.waiting && !pinned.has(threadKey(t.id)),
      );

      add('Needs you', others.filter(t => t.waiting).map(thread));
      add(
        'Pinned',
        others
          .filter(t => !t.waiting && pinned.has(threadKey(t.id)))
          .map(thread),
      );

      add(
        names.get(here ?? '') ?? 'This workspace',
        calm
          .filter(t => t.workspaceId === here)
          .slice(0, MANY)
          .map(t => ({...thread(t), detail: t.branch ?? ''})),
      );

      add(
        here ? 'Other workspaces' : 'Threads',
        calm
          .filter(t => t.workspaceId !== here)
          .slice(0, MANY)
          .map(thread),
      );

      return out;
    }

    const all = scope === 'all';
    const waiting = all ? others.filter(t => t.waiting).slice(0, 5) : [];
    add('Needs you', waiting.map(thread));
    const commandById = new Map(shown.map(c => [c.id, c]));
    const threadById = new Map(others.map(t => [threadKey(t.id), t]));
    add(
      'Pinned',
      prefs.pinned.flatMap(id => {
        const c = commandById.get(id);
        const t = all ? threadById.get(id) : void 0;

        return c ? [command(c)] : t && !waiting.includes(t) ? [thread(t)] : [];
      }),
    );

    if (all)
      add(
        'Recent threads',
        others
          .filter(t => !waiting.includes(t) && !pinned.has(threadKey(t.id)))
          .slice(0, 5)
          .map(thread),
      );
    const free = usable.filter(c => !pinned.has(c.id));
    const used = free
      .map(c => ({c, used: frecency(prefs, c.id, now)}))
      .filter(x => x.used > 0.05)
      .sort((a, b) => b.used - a.used)
      .map(x => x.c);

    const starters = STARTERS.flatMap(id => free.find(c => c.id === id) ?? []);
    const suggested = [
      .../* @__PURE__ */ new Set([...used, ...starters]),
    ].slice(0, SUGGESTED);

    add('Suggested', suggested.map(command));
    const groups = /* @__PURE__ */ new Map();
    for (const c of free)
      if (!suggested.includes(c))
        groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
    for (const [name, each] of groups) add(name, each.map(command));
    hiddenOnes();

    return out;
  }

  // src/view.ts
  const TOAST_MS = 4e3;
  const REST_MS = 60;
  const APP_DIALOG =
    '[role="dialog"][aria-modal="true"], [role="alertdialog"], [data-slot="dialog-content"]';

  const ROW = '[data-chrome=sidebar] [data-archive-row]';
  const isAppDialog = el2 =>
    !el2.closest(
      '[data-werk-mod], [data-closed], [data-ending-style], [inert]',
    );

  function el(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== void 0) node.textContent = text;

    return node;
  }

  function ago(time) {
    const minutes = Math.floor((Date.now() - time) / 6e4);
    if (minutes < 1) return 'now';
    if (minutes < 60) return `${minutes}m`;
    if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
    if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / 60 / 24)}d`;

    return new Date(time).toLocaleDateString(void 0, {
      month: 'short',
      day: 'numeric',
    });
  }

  function keys(shortcut) {
    const node = el('span', 'myp-keys');
    const each = shortcut.includes('+')
      ? shortcut.split('+').filter(Boolean)
      : (shortcut.match(/[⌃⌥⇧⌘]|[^⌃⌥⇧⌘]+/g) ?? []);

    node.append(...each.map(key => el('kbd', 'myp-key', key)));

    return node;
  }

  function titled(title, query) {
    const node = el('span', 'myp-title');
    let from = 0;

    for (const [start, end] of marks(query, title)) {
      node.append(
        title.slice(from, start),
        el('mark', '', title.slice(start, end)),
      );

      from = end;
    }

    node.append(title.slice(from));

    return node;
  }

  function verb(item) {
    if (!item) return '';
    if (item.kind === 'command')
      return item.command.unavailable
        ? ''
        : item.command.opensList
          ? 'Open'
          : 'Run';
    if (item.kind === 'draft') return 'Start writing';
    if (item.kind === 'more') return 'Show';

    return item.kind === 'file' ? 'Open' : 'Go there';
  }

  function createPalette(werk2) {
    let current = null;
    let broken = false;
    let toast = null;
    let toastTimer;
    let everything = {threads: [], workspaces: []};
    const update = () =>
      werk2.host.call('everything').then(
        now => {
          everything = now;
          current?.refresh();
        },
        // Then it lists commands only, or the threads it knew.
        () => {},
      );

    void update();

    const takeOff = part => {
      const layer = part.parentElement;
      part.remove();
      if (layer && !layer.childElementCount) layer.remove();
    };

    const hideToast = () => {
      clearTimeout(toastTimer);
      if (toast) takeOff(toast);
      toast = null;
    };

    const showToast = text => {
      hideToast();
      toast = el('div', 'myp-toast', text);
      toast.setAttribute('role', 'alert');
      werk2.ui.root().append(toast);
      toastTimer = setTimeout(hideToast, TOAST_MS);
    };

    const save = prefs => {
      for (const [key, value] of Object.entries(prefs))
        werk2.storage.set(key, value);
    };

    const toWerk = () => {
      const typed = current?.typed() ?? '';
      current?.close(true);
      werk2.palette.open(typed);
    };

    const currentThread = () =>
      [...document.querySelectorAll(ROW)]
        .find(row => row.querySelector('[data-active]'))
        ?.getAttribute('data-archive-row') ?? void 0;

    function build() {
      const commands = werk2.commands.list();
      let prefs = readPrefs(key => werk2.storage.get(key));
      const back = werk2.focus.save();
      const wasWriting =
        document.activeElement?.matches('textarea, [contenteditable=true]') ??
        false;

      const thread = currentThread();
      const mac = navigator.platform.startsWith('Mac');
      let scope = 'all';
      let files = [];
      let filesFor = null;
      let filesTimer;
      let showHidden = false;
      let aliasing = null;
      let typed = '';
      let items = [];
      let selected = 0;
      let chosen = false;
      let enterWaits = false;
      let menu = null;
      const scrim = el('div', 'myp-scrim');
      const box = el('div', 'myp-box');
      box.classList.toggle(
        'myp-compact',
        werk2.settings.get('compact') === true,
      );

      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-label', 'My palette');
      box.setAttribute('data-command-palette', '');
      const head = el('div', 'myp-head');
      const prompt = el('span', 'myp-prompt');
      prompt.hidden = true;
      const input = el('input', 'myp-input');
      input.type = 'text';
      input.spellcheck = false;
      input.autocomplete = 'off';
      const tabs = el('div', 'myp-tabs');
      tabs.setAttribute('role', 'group');
      tabs.setAttribute('aria-label', 'Search in');
      const list = el('div', 'myp-list');
      list.id = 'myp-list';
      list.tabIndex = -1;
      list.setAttribute('aria-label', 'Results');
      const status = el('div', 'myp-status');
      status.setAttribute('role', 'status');
      const foot = el('div', 'myp-foot');
      head.append(icon('search'), prompt, input);
      box.append(head, tabs, list, status, foot);
      scrim.append(box);
      box.addEventListener('mousedown', e => {
        if (e.target !== input) e.preventDefault();
      });

      const hint = (key, what, press) => {
        const node = el('span', press ? 'myp-hint myp-press' : 'myp-hint');
        node.append(keys(keyLabel(key, mac)), what);
        if (press) node.addEventListener('click', safely(press));

        return node;
      };

      const drawFoot = () => {
        const item = items[selected];
        const does = verb(item);
        foot.replaceChildren(
          ...(aliasing
            ? [hint('↵', 'Save'), hint('esc', 'Cancel')]
            : [
                ...(does ? [hint('↵', does)] : []),
                ...(item && actionsOf(item).length
                  ? [hint('⌥↵', 'Actions', toggleMenu)]
                  : []),
                hint('tab', 'Narrow', () => nextScope(1)),
                el('span', 'myp-gap'),
                hint('⌘K', 'Werk’s palette', toWerk),
              ]),
        );
      };

      const drawTabs = () =>
        tabs.replaceChildren(
          ...SCOPES.map(({id, name, sign}) => {
            const tab = el('span', 'myp-tab', name);
            tab.setAttribute('role', 'button');
            tab.setAttribute('aria-pressed', String(id === scope));

            if (sign) {
              const mark = el('span', 'myp-sign', sign);
              mark.setAttribute('aria-hidden', 'true');
              tab.append(mark);
            }

            tab.addEventListener(
              'click',
              safely(() => setScope(id)),
            );

            return tab;
          }),
        );

      const select = i => {
        const options = list.querySelectorAll('[role="option"]');
        options[selected]?.setAttribute('aria-selected', 'false');
        selected = Math.max(0, Math.min(i, items.length - 1));
        const option = options[selected];
        drawFoot();

        if (!option) {
          input.removeAttribute('aria-activedescendant');

          return;
        }

        option.setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', option.id);
        if (selected === 0) list.scrollTop = 0;
        else option.scrollIntoView({block: 'nearest'});
      };

      const choose = i => {
        chosen = true;
        enterWaits = false;
        select(i);
      };

      const row = (item, i, section) => {
        const node = el('div', 'myp-row');
        node.id = `myp-option-${i}`;
        node.setAttribute('role', 'option');
        node.setAttribute('aria-selected', 'false');
        node.append(
          icon(item.icon),
          titled(
            item.title,
            item.kind === 'draft' || item.kind === 'more' ? '' : input.value,
          ),
        );

        if (item.detail) node.append(el('span', 'myp-detail', item.detail));
        node.append(el('span', 'myp-gap'));

        if (section !== 'Pinned' && prefs.pinned.includes(item.id)) {
          const pin = icon('pin');
          pin.classList.add('myp-pin');
          node.append(pin, el('span', 'myp-hidden-text', 'pinned'));
        }

        if (item.kind === 'command') {
          const {command, alias} = item;

          if (alias) {
            const chip = el('span', 'myp-alias', alias);
            chip.prepend(el('span', 'myp-hidden-text', 'alias '));
            node.append(chip);
          }

          if (command.unavailable) {
            node.setAttribute('aria-disabled', 'true');
            node.append(el('span', 'myp-note', command.unavailable));
          } else if (command.shortcut) node.append(keys(command.shortcut));

          if (command.opensList && !command.unavailable) {
            const chevron = el('span', 'myp-note', '›');
            chevron.setAttribute('aria-hidden', 'true');
            node.append(chevron);
          }
        } else if (item.kind === 'thread') {
          const {waiting, running, updatedAt, id} = item.thread;
          if (waiting)
            node.append(el('span', 'myp-state myp-waiting', 'Waiting for you'));
          else if (running) node.append(el('span', 'myp-state', 'Running'));
          else
            node.append(
              el(
                'span',
                'myp-note',
                id === thread ? 'You’re here' : ago(updatedAt),
              ),
            );
        }

        node.addEventListener('mousemove', e => {
          if (!e.movementX && !e.movementY) return;
          if (selected !== i && !aliasing && !menu) choose(i);
        });

        node.addEventListener(
          'click',
          safely(() => {
            if (aliasing) return;
            closeMenu();
            choose(i);
            run();
          }),
        );

        return node;
      };

      const nothing = () => {
        const node = el('div', 'myp-empty');
        const looking =
          filesFor !== input.value && (scope === 'files' || scope === 'all');

        if (scope === 'files' && !thread)
          node.append(
            el('strong', '', 'No thread is open'),
            'Go to one to open its files.',
          );
        else if (looking) node.append('Looking…');
        else if (scope === 'files' && !input.value.trim())
          node.append(
            el('strong', '', 'No changed files'),
            'Type to find any file.',
          );
        else {
          const count = commands.filter(c =>
            prefs.hidden.includes(c.id),
          ).length;

          node.append(
            el('strong', '', 'Nothing found'),
            count && !showHidden && scope !== 'threads' && scope !== 'files'
              ? `${count} hidden: ${keyLabel('⌥S', mac)} shows them.`
              : scope === 'all'
                ? 'Try fewer letters.'
                : `${keyLabel('⌫', mac)} in the empty field searches everything.`,
          );
        }

        return node;
      };

      const filesNow = () => {
        if (filesFor === input.value) return files;
        const terms = normalize(input.value).split(' ').filter(Boolean);

        return terms.length
          ? files.filter(f => terms.every(t => f.toLowerCase().includes(t)))
          : [];
      };

      const filesToCome = () =>
        thread !== void 0 &&
        filesFor !== input.value &&
        (scope === 'files' ||
          (scope === 'all' && input.value.trim().length > 1));

      const render = (keep, at = 0) => {
        const source = {
          commands,
          ...everything,
          files: filesNow(),
          ...(thread ? {current: thread} : {}),
        };

        const shown = sections(source, prefs, {
          scope,
          query: input.value,
          showHidden,
        });

        items = shown.flatMap(s => s.items);
        let i = 0;
        list.replaceChildren(
          ...(items.length
            ? shown.map(section => {
                const group = el('div', '');
                group.setAttribute('role', 'group');
                group.setAttribute('aria-label', section.name);
                const heading = el('div', 'myp-section', section.name);
                heading.setAttribute('aria-hidden', 'true');
                group.append(
                  heading,
                  ...section.items.map(item => row(item, i++, section.name)),
                );

                return group;
              })
            : [nothing()]),
        );

        list.setAttribute('role', items.length ? 'listbox' : 'status');
        input.setAttribute('aria-expanded', String(items.length > 0));
        const kept = keep ? items.findIndex(item => item.id === keep) : -1;
        selected = 0;
        select(kept >= 0 ? kept : at);

        if (!chosen && items[0]?.kind === 'draft' && filesToCome()) {
          list
            .querySelector('[aria-selected="true"]')
            ?.setAttribute('aria-selected', 'false');

          input.removeAttribute('aria-activedescendant');
          selected = -1;
          drawFoot();
        }
      };

      const redraw = () => {
        if (aliasing) return;
        const top = list.scrollTop;
        const item = items[selected];
        const stays = chosen || (input.value.trim() && item?.kind !== 'file');
        render(stays ? item?.id : void 0, chosen ? selected : 0);
        list.scrollTop = top;
      };

      const findFiles = () => {
        clearTimeout(filesTimer);
        if (!thread || scope === 'threads' || scope === 'commands') return;
        const query = input.value;
        if (scope === 'all' && query.trim().length < 2) return;
        if (filesFor === query) return;
        filesTimer = setTimeout(
          () => {
            const found = paths => {
              if (!onPage || query !== input.value || aliasing) return;
              files = paths;
              filesFor = query;
              redraw();
              if (!enterWaits) return;
              enterWaits = false;
              status.textContent = '';
              run();
            };

            werk2.host
              .call('files', {thread, query})
              .then(found, () => found([]));
          },
          query ? REST_MS : 0,
        );
      };

      const search = () => {
        chosen = false;
        enterWaits = false;
        status.textContent = '';
        closeMenu();
        render();
        findFiles();
      };

      const searching = () => {
        const {hint: placeholder = ''} = SCOPES.find(s => s.id === scope) ?? {};
        input.setAttribute('role', 'combobox');
        input.setAttribute('aria-label', placeholder.replace('…', ''));
        input.setAttribute('aria-autocomplete', 'list');
        input.setAttribute('aria-controls', list.id);
        input.placeholder = placeholder;
        input.removeAttribute('maxlength');
        prompt.hidden = true;
      };

      const setScope = next => {
        if (aliasing) return;
        scope = next;
        filesFor = null;
        searching();
        drawTabs();
        search();
      };

      const nextScope = by => {
        const at = SCOPES.findIndex(s => s.id === scope);
        setScope(
          SCOPES[(at + by + SCOPES.length) % SCOPES.length]?.id ?? 'all',
        );
      };

      const startAlias = item => {
        aliasing = item;
        typed = input.value;
        input.setAttribute('role', 'textbox');
        input.setAttribute('aria-label', `Alias for ${item.title}`);
        input.removeAttribute('aria-activedescendant');
        input.removeAttribute('aria-expanded');
        input.removeAttribute('aria-controls');
        input.removeAttribute('aria-autocomplete');
        input.maxLength = MAX_ALIAS;
        input.placeholder = 'A short name; empty removes it';
        input.value = item.alias ?? '';
        input.select();
        prompt.textContent = `Alias for “${item.title}”`;
        prompt.hidden = false;
        status.textContent = '';
        drawFoot();
      };

      const endAlias = keepIt => {
        if (!aliasing) return;
        const {id, title} = aliasing;

        if (keepIt) {
          prefs = setAlias(prefs, id, input.value);
          save(prefs);
        }

        const alias = prefs.aliases[id];
        aliasing = null;
        input.value = typed;
        searching();
        render(id);
        findFiles();
        if (keepIt)
          status.textContent = alias
            ? `“${title}” is now “${alias}”.`
            : `“${title}” has no alias.`;
      };

      const actionsOf = item => {
        const changed = (next, said) => {
          prefs = next;
          save(prefs);
          chosen = true;
          render(item.id, selected);
          status.textContent = said;
        };

        const out = [];

        if (item.kind === 'command' || item.kind === 'thread') {
          const isPinned = prefs.pinned.includes(item.id);
          out.push({
            key: 'P',
            name: isPinned ? 'Unpin' : 'Pin to the top',
            run: () =>
              changed(
                togglePin(prefs, item.id),
                `“${item.title}” is ${isPinned ? 'no longer pinned' : 'pinned'}.`,
              ),
          });
        }

        if (item.kind === 'command') {
          const isHidden = prefs.hidden.includes(item.id);
          out.push(
            {
              key: 'A',
              name: item.alias ? 'Change its alias' : 'Give it an alias',
              run: () => startAlias(item),
            },
            {
              key: 'H',
              name: isHidden ? 'Show it again' : 'Hide it',
              run: () =>
                changed(
                  toggleHidden(prefs, item.id),
                  isHidden
                    ? `“${item.title}” is back.`
                    : `“${item.title}” is hidden. ${keyLabel('⌥S', mac)} shows hidden ones.`,
                ),
            },
          );
        }

        if (item.kind === 'file')
          out.push({
            key: 'I',
            name: 'Write its path in the message',
            run: () => {
              close(true);
              if (!werk2.composer.insert(`\`${item.path}\` `))
                showToast('There’s no message box here.');
            },
          });
        if (prefs.hidden.length && (scope === 'all' || scope === 'commands'))
          out.push({
            key: 'S',
            name: showHidden
              ? 'Leave out hidden commands'
              : 'Show hidden commands',
            run: () => {
              showHidden = !showHidden;
              render(item.id, selected);
            },
          });

        return out;
      };

      const closeMenu = () => {
        menu?.node.remove();
        menu = null;
        if (items.length)
          input.setAttribute('aria-activedescendant', `myp-option-${selected}`);
      };

      const pointMenu = at => {
        if (!menu) return;
        const {node, actions} = menu;
        menu.at = (at + actions.length) % actions.length;
        [...node.children].forEach((each, i) =>
          each.setAttribute('aria-selected', String(i === menu?.at)),
        );

        input.setAttribute('aria-activedescendant', `myp-action-${menu.at}`);
      };

      const toggleMenu = () => {
        if (menu) return closeMenu();
        const item = items[selected];
        const actions = item ? actionsOf(item) : [];
        if (!actions.length) return;
        const node = el('div', 'myp-menu');
        node.setAttribute('role', 'listbox');
        node.setAttribute('aria-label', 'Actions');
        node.append(
          ...actions.map((action, i) => {
            const each = el('div', 'myp-row');
            each.id = `myp-action-${i}`;
            each.setAttribute('role', 'option');
            each.append(
              el('span', 'myp-title', action.name),
              el('span', 'myp-gap'),
              keys(keyLabel(`⌥${action.key}`, mac)),
            );

            each.addEventListener('mousemove', () => pointMenu(i));
            each.addEventListener(
              'click',
              safely(() => {
                closeMenu();
                action.run();
              }),
            );

            return each;
          }),
        );

        box.append(node);
        menu = {node, actions, at: 0};
        pointMenu(0);
      };

      const ask = (method, payload, then) => {
        werk2.host
          .call(method, payload)
          .then(then, err =>
            showToast(err instanceof Error ? err.message : String(err)),
          );
      };

      const run = () => {
        const item = items[selected];

        if (!chosen && filesToCome() && (!item || item.kind === 'file')) {
          enterWaits = true;
          status.textContent = 'Looking for files…';

          return;
        }

        if (!item) return;
        if (item.kind === 'more') return setScope(item.scope);

        if (item.kind === 'command' && item.command.unavailable) {
          status.textContent = `${item.title}: ${item.command.unavailable}`;

          return;
        }

        close(true);
        if (item.kind === 'command') {
          const result = werk2.commands.run(item.id);
          if (result.ok)
            save(
              recordUse(
                readPrefs(k => werk2.storage.get(k)),
                item.id,
                Date.now(),
              ),
            );
          else showToast(result.reason);
        } else if (item.kind === 'file') ask('openFile', {path: item.path});
        else if (item.kind === 'draft')
          ask('draft', {prompt: item.prompt, thread});
        else if (item.thread.id !== thread)
          ask('openThread', {id: item.thread.id}, () =>
            setTimeout(() => {
              if (current || document.activeElement !== document.body) return;
              werk2.focus.set(wasWriting ? 'composer' : 'transcript');
            }, 150),
          );
      };

      const onMenuKey = e => {
        if (!menu) return false;
        const {actions, at} = menu;
        const down =
          e.key === 'ArrowDown' ||
          (e.ctrlKey && (e.key === 'n' || e.key === 'j'));

        const up =
          e.key === 'ArrowUp' ||
          (e.ctrlKey && (e.key === 'p' || e.key === 'k'));

        if (down) pointMenu(at + 1);
        else if (up) pointMenu(at - 1);
        else if (e.key === 'Escape') closeMenu();
        else if (e.key === 'Enter') {
          if (e.repeat) return true;
          closeMenu();
          if (!e.altKey) actions[at]?.run();
        } else return false;

        return true;
      };

      const onAltKey = e => {
        if (e.key === 'Enter') {
          toggleMenu();

          return true;
        }

        const item = items[selected];
        const action = item
          ? actionsOf(item).find(a => e.code === `Key${a.key}`)
          : void 0;

        if (action) {
          closeMenu();
          action.run();
        } else if (e.code === 'KeyS' && !item && prefs.hidden.length) {
          showHidden = !showHidden;
          render();
        } else return false;

        return true;
      };

      const onListKey = e => {
        const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
        const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;

        const step = by => {
          if (items.length)
            choose((selected + by + items.length) % items.length);
        };

        if (e.altKey && !e.ctrlKey && !e.metaKey) return onAltKey(e);
        if (e.key === 'ArrowDown' || (ctrl && (e.key === 'n' || e.key === 'j')))
          step(1);
        else if (
          e.key === 'ArrowUp' ||
          (ctrl && (e.key === 'p' || e.key === 'k'))
        )
          step(-1);
        else if (e.key === 'PageDown') choose(selected + 10);
        else if (e.key === 'PageUp') choose(selected - 10);
        else if (e.key === 'Enter') {
          if (!e.repeat) run();
        } else if (e.key === 'Tab') nextScope(e.shiftKey ? -1 : 1);
        else if (
          plain &&
          !input.value &&
          e.key === 'Backspace' &&
          scope !== 'all'
        )
          setScope('all');
        else return false;

        return true;
      };

      const onKey = e => {
        e.stopPropagation();
        if (e.isComposing) return;
        let taken = true;
        if (aliasing) {
          if (e.key === 'Escape') endAlias(false);
          else if (e.key === 'Enter') {
            if (!e.repeat) endAlias(true);
          } else taken = e.key === 'Tab';
        } else if (onMenuKey(e)) taken = true;
        else if (e.key === 'Escape') close(true);
        else taken = onListKey(e);
        if (taken) e.preventDefault();
      };

      function safely(fn) {
        return e => {
          try {
            fn(e);
          } catch (err) {
            broken = true;
            close(true);
            showToast('My palette failed. Press again for Werk’s own.');
            throw err;
          }
        };
      }

      box.addEventListener('keydown', safely(onKey));
      input.addEventListener(
        'input',
        safely(() => {
          if (aliasing) return;
          const sign = SCOPES.find(s => s.sign && s.sign === input.value[0]);
          if (sign && scope === 'all') {
            input.value = input.value.slice(1);
            setScope(sign.id);
          } else search();
        }),
      );

      scrim.addEventListener('mousedown', e => {
        if (e.target !== scrim) return;
        e.preventDefault();
        close(true);
      });

      const onFocus = e => {
        if (e.target instanceof Node && !scrim.contains(e.target)) close(false);
      };

      const watcher = new MutationObserver(records => {
        for (const record of records)
          for (const node of record.addedNodes) {
            if (!(node instanceof Element) || scrim.contains(node)) continue;
            const dialog = node.matches(APP_DIALOG)
              ? node
              : node.querySelector(APP_DIALOG);

            if (dialog && isAppDialog(dialog)) return close(false);
          }
      });

      let onPage = true;

      const teardown = () => {
        if (!onPage) return false;
        onPage = false;
        clearTimeout(filesTimer);
        document.removeEventListener('focusin', onFocus, true);
        watcher.disconnect();
        takeOff(scrim);
        current = null;

        return true;
      };

      const close = restore => {
        if (teardown() && restore) back();
      };

      try {
        searching();
        drawTabs();
        render();
        hideToast();
        werk2.ui.root().append(scrim);
        input.focus({preventScroll: true});
      } catch (err) {
        close(true);
        throw err;
      }

      document.addEventListener('focusin', onFocus, true);
      watcher.observe(document.body, {childList: true, subtree: true});

      return {
        close,
        typed: () => (aliasing ? typed : input.value),
        refresh: redraw,
      };
    }

    return {
      open() {
        if (broken) return false;
        if ([...document.querySelectorAll(APP_DIALOG)].some(isAppDialog))
          return false;
        current = build();
        void update();

        return true;
      },
      isOpen: () => current !== null,
      close: () => current?.close(true),
      toWerk,
      stop() {
        current?.close(true);
        hideToast();
      },
    };
  }

  // src/main.ts
  const palette = createPalette(werk);
  werk.ui.style(STYLE);
  werk.palette.replace(() => {
    if (!palette.isOpen()) return palette.open();
    palette.toWerk();
  });

  werk.keys.on('Cmd+Shift+K', () => {
    if (palette.isOpen()) palette.close();
    else palette.open();
  });

  werk.onStop(() => palette.stop());
})();
