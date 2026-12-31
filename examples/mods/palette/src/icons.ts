/** Werk's own icons, from Lucide (ISC licence, https://lucide.dev/license): each is a list of shapes. */
import type {WerkCommand} from '../../../../packages/protocol/src/host-api/window-mods';

type Shape = readonly [
  tag: string,
  attributes: Readonly<Record<string, string>>,
];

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
    ['path', {d: 'M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7'}],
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
} as const satisfies Record<string, readonly Shape[]>;

export type IconName = keyof typeof SHAPES;

/** The icon Werk's own palette gives a command, by its id. */
const OF_COMMAND: Readonly<Record<string, IconName>> = {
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

export function commandIcon({id, mod}: WerkCommand): IconName {
  if (mod) return mod.id === 'themes' ? 'palette' : 'mod';

  return Object.hasOwn(OF_COMMAND, id)
    ? (OF_COMMAND[id] ?? 'command')
    : 'command';
}

const SVG = 'http://www.w3.org/2000/svg';

export function icon(name: IconName): SVGSVGElement {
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
