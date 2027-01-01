// Vim in the whole window, for n8n Werk. A port of pi-vim (MIT, github.com/sudoish/pi-vim).
// Built from src/ by build.mjs. Your own keys are in Settings → Mods → Vim.
(() => {
  // src/keymap.ts
  const ACTIONS = {
    'mode.normal': 'Normal mode',
    'mode.insert': 'Write',
    'list.down': 'Next',
    'list.up': 'Previous',
    'list.in': 'Open the folder',
    'list.out': 'Close the folder',
    'list.open': 'Open',
    'list.first': 'First',
    'list.last': 'Last',
    'control.next': 'Next choice',
    'control.previous': 'Previous choice',
    'control.left': 'Choice to the left',
    'control.right': 'Choice to the right',
    'control.first': 'First choice',
    'control.last': 'Last choice',
    'control.pick': 'Pick it',
    'control.press': 'Press it, or send what is picked',
    'control.write': 'Write in the field',
    'palette.open': 'Command palette',
    'search.open': 'Search',
    'search.next': 'Next match',
    'search.previous': 'Previous match',
    'pane.left': 'Pane to the left',
    'pane.down': 'Pane below',
    'pane.up': 'Pane above',
    'pane.right': 'Pane to the right',
    'session.previous': 'Previous session',
    'session.next': 'Next session',
    'rail.focus': 'Go to the sidebar',
    'rail.down': 'Next row',
    'rail.up': 'Previous row',
    'rail.first': 'First row',
    'rail.last': 'Last row',
    'rail.open': 'Open',
    'cursor.left': 'Left',
    'cursor.down': 'Down',
    'cursor.up': 'Up',
    'cursor.right': 'Right',
    'cursor.wordNext': 'Next word',
    'cursor.wordBack': 'Back a word',
    'cursor.wordEnd': 'End of the word',
    'cursor.lineStart': 'Start of the line',
    'cursor.lineEnd': 'End of the line',
    'cursor.blockNext': 'Next paragraph',
    'cursor.blockBack': 'Previous paragraph',
    'cursor.messageNext': 'Next message',
    'cursor.messageBack': 'Previous message',
    'cursor.top': 'Top',
    'cursor.bottom': 'Bottom',
    'cursor.press': 'Open what is under the cursor',
    'scroll.down': 'Scroll down',
    'scroll.up': 'Scroll up',
    'scroll.halfDown': 'Half a page down',
    'scroll.halfUp': 'Half a page up',
    'scroll.pageDown': 'A page down',
    'scroll.pageUp': 'A page up',
    'visual.chars': 'Select characters',
    'visual.lines': 'Select lines',
    'visual.swap': 'Other end',
    'visual.cancel': 'Stop selecting',
    'visual.copy': 'Copy',
    'visual.quote': 'Quote in your message',
    'copy.line': 'Copy the paragraph',
    'hints.show': 'Press by hint',
    'help.show': 'All keys here',
  };

  const GROUPS = {
    Leader: 'leader',
    g: 'go to',
    y: 'copy',
    'Leader w': 'window',
  };

  const CONTROLS = [
    ['j', 'control.next', 'Next choice'],
    ['k', 'control.previous', 'Previous choice'],
    ['h', 'control.left', 'Choice to the left'],
    ['l', 'control.right', 'Choice to the right'],
    ['g g', 'control.first', 'First choice'],
    ['G', 'control.last', 'Last choice'],
    ['Space', 'control.pick', 'Pick it'],
    ['Enter', 'control.press', 'Press it, or send what is picked'],
    ['i', 'control.write', 'Write in the field'],
    ['a', 'control.write', 'Write in the field'],
  ];

  const DEFAULTS = {
    // Empty: a list you type in keeps every key. Add `C-j`/`C-k` here (`list.down`, `list.up`) if you want them.
    overlay: [],
    menu: [
      ['j', 'list.down', 'Next'],
      ['k', 'list.up', 'Previous'],
      ['l', 'list.in', 'Open the submenu'],
      ['h', 'list.out', 'Close the submenu'],
      ['g g', 'list.first', 'First'],
      ['G', 'list.last', 'Last'],
    ],
    sheet: [
      ...CONTROLS,
      ['f', 'hints.show', 'Press by hint'],
      ['?', 'help.show', 'All keys here'],
      ['C-e', 'scroll.down', 'Scroll down'],
      ['C-y', 'scroll.up', 'Scroll up'],
      ['C-d', 'scroll.halfDown', 'Half a page down'],
      ['C-u', 'scroll.halfUp', 'Half a page up'],
    ],
    field: [
      ['Esc', 'mode.normal', 'Stop writing'],
      ['C-[', 'mode.normal', 'Stop writing'],
      ['C-j', 'control.next', 'Next choice'],
      ['C-n', 'control.next', 'Next choice'],
      ['C-k', 'control.previous', 'Previous choice'],
      ['C-p', 'control.previous', 'Previous choice'],
    ],
    insert: [
      ['Esc', 'mode.normal', 'Normal mode'],
      ['C-[', 'mode.normal', 'Normal mode'],
    ],
    approval: [
      ['Esc', 'mode.normal', 'Back to the conversation'],
      ['C-[', 'mode.normal', 'Back to the conversation'],
    ],
    editor: [['C-[', 'mode.normal', 'Leave the editor']],
    rail: [
      ['j', 'rail.down', 'Next row'],
      ['k', 'rail.up', 'Previous row'],
      ['g g', 'rail.first', 'First row'],
      ['G', 'rail.last', 'Last row'],
      ['Enter', 'rail.open', 'Open'],
      ['l', 'rail.open', 'Open'],
      ['o', 'rail.open', 'Open'],
    ],
    tree: [
      ['j', 'list.down', 'Next'],
      ['k', 'list.up', 'Previous'],
      ['l', 'list.in', 'Open the folder'],
      ['h', 'list.out', 'Close the folder'],
      ['Enter', 'list.open', 'Open'],
      ['o', 'list.open', 'Open'],
    ],
    visual: [
      ['Esc', 'visual.cancel', 'Stop selecting'],
      ['C-[', 'visual.cancel', 'Stop selecting'],
      // As in Vim; stopping the agent takes a second one.
      ['C-c', 'visual.cancel', 'Stop selecting'],
      ['v', 'visual.chars', 'Select characters'],
      ['V', 'visual.lines', 'Select lines'],
      ['o', 'visual.swap', 'Other end'],
      ['y', 'visual.copy', 'Copy'],
      ['q', 'visual.quote', 'Quote in your message'],
      ['c', 'visual.quote', 'Comment on it'],
    ],
    text: [
      ['h', 'cursor.left', 'Left'],
      ['j', 'cursor.down', 'Down'],
      ['k', 'cursor.up', 'Up'],
      ['l', 'cursor.right', 'Right'],
      ['w', 'cursor.wordNext', 'Next word'],
      ['b', 'cursor.wordBack', 'Back a word'],
      ['e', 'cursor.wordEnd', 'End of the word'],
      ['0', 'cursor.lineStart', 'Start of the line'],
      ['^', 'cursor.lineStart', 'Start of the line'],
      ['$', 'cursor.lineEnd', 'End of the line'],
      [')', 'cursor.blockNext', 'Next paragraph'],
      ['(', 'cursor.blockBack', 'Previous paragraph'],
      ['}', 'cursor.messageNext', 'Next message'],
      ['{', 'cursor.messageBack', 'Previous message'],
      ['g g', 'cursor.top', 'Top'],
      ['G', 'cursor.bottom', 'Bottom'],
      ['Enter', 'cursor.press', 'Open what is under the cursor'],
      ['v', 'visual.chars', 'Select characters'],
      ['V', 'visual.lines', 'Select lines'],
      ['y y', 'copy.line', 'Copy the paragraph'],
    ],
    normal: [
      ['i', 'mode.insert', 'Write'],
      ['a', 'mode.insert', 'Write'],
      ['A', 'mode.insert', 'Write'],
      ['f', 'hints.show', 'Press by hint'],
      ['?', 'help.show', 'All keys here'],
      [':', 'palette.open', 'Command palette'],
      ['/', 'search.open', 'Search'],
      ['n', 'search.next', 'Next match'],
      ['N', 'search.previous', 'Previous match'],
      ['C-h', 'pane.left', 'Pane to the left'],
      ['C-j', 'pane.down', 'Pane below'],
      ['C-k', 'pane.up', 'Pane above'],
      ['C-l', 'pane.right', 'Pane to the right'],
      // A pane without a text scrolls.
      ['j', 'scroll.down', 'Scroll down'],
      ['k', 'scroll.up', 'Scroll up'],
      ['C-e', 'scroll.down', 'Scroll down'],
      ['C-y', 'scroll.up', 'Scroll up'],
      ['C-d', 'scroll.halfDown', 'Half a page down'],
      ['C-u', 'scroll.halfUp', 'Half a page up'],
      ['C-f', 'scroll.pageDown', 'A page down'],
      ['C-b', 'scroll.pageUp', 'A page up'],
      ['g t', 'werk:next-tab', 'Next tab'],
      ['g T', 'werk:prev-tab', 'Previous tab'],
      ['g s', 'rail.focus', 'Sidebar'],
      ['H', 'session.previous', 'Previous thread'],
      ['L', 'session.next', 'Next thread'],
      ['Leader Leader', 'palette.open', 'Command palette'],
      ['Leader n', 'werk:new-thread', 'New thread'],
      ['Leader j', 'werk:threads', 'Go to a thread\u2026'],
      ['Leader u', 'werk:next-needy', 'Next unread thread'],
      ['Leader f', 'werk:explorer:files', 'Find a file'],
      ['Leader /', 'werk:explorer:search', 'Search in files'],
      ['Leader e', 'werk:toggle-panel', 'Side panel'],
      ['Leader b', 'werk:sidebar', 'Sidebar'],
      ['Leader t', 'werk:toggle-terminal', 'Terminal'],
      ['Leader m', 'werk:model', 'Model\u2026'],
      ['Leader ,', 'werk:settings', 'Settings'],
      ['Leader w v', 'werk:split-right', 'Split right'],
      ['Leader w s', 'werk:split-down', 'Split down'],
      ['Leader w t', 'werk:new-tab', 'New tab'],
      ['Leader w n', 'werk:new-worktree', 'New worktree\u2026'],
    ],
  };

  const OFF_MAC = {
    'C-h': 'A-h',
    'C-j': 'A-j',
    'C-k': 'A-k',
    'C-l': 'A-l',
    'C-n': 'A-n',
    'C-p': 'A-p',
    'C-f': 'A-f',
    'C-b': 'A-b',
  };

  function defaultsOn(apple) {
    if (apple) return DEFAULTS;

    return Object.fromEntries(
      Object.entries(DEFAULTS).map(([when, bindings]) => [
        when,
        bindings.map(([keys, ...rest]) => [OFF_MAC[keys] ?? keys, ...rest]),
      ]),
    );
  }

  // src/config.ts
  const CONTEXTS = Object.keys(DEFAULTS);
  const TYPED = /* @__PURE__ */ new Set([
    'editor',
    'overlay',
    'field',
    'insert',
  ]);

  const SETTINGS = [
    'leader',
    'insertEscape',
    'defaults',
    'groups',
    'map',
    'unmap',
  ];

  const NAMED = Object.fromEntries(
    [
      ['Space', 'SPC'],
      ['SPC', 'SPC'],
      ['Esc', 'Esc'],
      ['Escape', 'Esc'],
      ['Enter', 'Enter'],
      ['Return', 'Enter'],
      ['CR', 'Enter'],
      ['Tab', 'Tab'],
      ['Backspace', 'Backspace'],
      ['BS', 'Backspace'],
      ['Delete', 'Delete'],
      ['Home', 'Home'],
      ['End', 'End'],
      ['PageUp', 'PageUp'],
      ['PageDown', 'PageDown'],
      ['Up', 'ArrowUp'],
      ['Down', 'ArrowDown'],
      ['Left', 'ArrowLeft'],
      ['Right', 'ArrowRight'],
      ...Array.from({length: 12}, (_, at) => [`F${at + 1}`, `F${at + 1}`]),
    ].map(([written2, token]) => [
      String(written2).toLowerCase(),
      String(token),
    ]),
  );

  function settingsOf(get) {
    const problems = [];
    const text = key => String(get(key) ?? '').trim();
    const lines = (key, name, read) =>
      text(key)
        .split('\n')
        .forEach((line, at) => {
          const why = line.trim() === '' ? void 0 : read(line.trim());
          if (why !== void 0)
            problems.push(`${name}, line ${at + 1}: "${line.trim()}" ${why}`);
        });

    const bare = () => /* @__PURE__ */ Object.create(null);
    const map = bare();
    const unmap2 = bare();
    const groups = bare();
    lines('map', 'Your own keys', line => {
      const [, when, keys, runs, label] =
        /^(\w+)\s+(.+?)\s+=\s+([^()]+?)(?:\s+\((.+)\))?$/.exec(line) ?? [];

      if (!when || !keys || !runs) return "isn't one";
      const own = (map[when] ??= bare());
      if (keys in own) return 'is mapped already, further up';
      const run = runs.split(/\s*\|\s*/);
      own[keys] = {
        run: run.length > 1 ? run : runs,
        ...(label ? {label} : {}),
      };

      return void 0;
    });

    lines('unmap', 'Keys to leave out', line => {
      const [, when, keys] = /^(\w+)\s+(.+)$/.exec(line) ?? [];
      if (!when || !keys) return "isn't one";
      (unmap2[when] ??= []).push(keys);

      return void 0;
    });

    lines('groups', 'Menu names', line => {
      const [, keys, name] = /^(.+?)\s+=\s+(.+)$/.exec(line) ?? [];
      if (!keys || !name) return "isn't one";
      groups[keys] = name;

      return void 0;
    });

    const raw = {
      leader: text('leader') || void 0,
      insertEscape: text('insertEscape') || void 0,
      defaults: get('defaults'),
      map,
      unmap: unmap2,
      groups,
    };

    return {raw, problems};
  }

  function plug(plugins2, leader, base, say2) {
    const from = /* @__PURE__ */ new Map();

    for (const {id, keys: lines} of plugins2)
      for (const line of lines.split('\n').map(each => each.trim())) {
        if (line === '') continue;
        const [, when, keys, command, label] =
          /^(\w+)\s+(.+?)\s+=\s+([\w.-]+)(?:\s+\((.+)\))?$/.exec(line) ?? [];

        const known = CONTEXTS.find(each => each === when);
        const where = `${id} "${keys ?? line}"`;

        if (known === void 0 || !keys || !command) {
          say2(where, "isn't a key and one of its commands");
          continue;
        }

        const read = keysOf(keys, leader);
        const first = 'value' in read ? (read.value.split(' ')[0] ?? '') : '';

        if ('why' in read) say2(where, read.why);
        else if (/^[1-9]$/.test(first)) say2(where, 'a digit begins a count');
        else if (
          TYPED.has(known) &&
          ([...first].length === 1 || first === 'SPC')
        )
          say2(where, 'would keep you from typing it');
        else {
          const {value} = read;
          const other = base[known].find(
            ([own]) =>
              own === value ||
              own.startsWith(`${value} `) ||
              value.startsWith(`${own} `),
          );

          if (other)
            say2(
              where,
              `is taken by ${from.get(other) ?? 'Vim'} ("${other[0]}")`,
            );
          else {
            const binding = [value, `werk:mod:${id}/${command}`, label ?? ''];

            from.set(binding, id);
            base[known].push(binding);
          }
        }
      }
  }

  function keyOf(written2, leader) {
    if (written2.toLowerCase() === 'leader') return {value: leader};
    const held = /^(C|A|Ctrl|Alt)[-+](.+)$/i.exec(written2);
    const key = held?.[2] ?? written2;
    const name = key.toLowerCase();
    const token =
      [...key].length === 1
        ? key
        : Object.hasOwn(NAMED, name)
          ? NAMED[name]
          : void 0;

    if (token === void 0) {
      if (/^(M|D|Cmd|Meta|Super)[-+]./i.test(written2))
        return {why: `"${written2}": Cmd keys stay the app's`};
      if (/^[a-z]{2,3}$/i.test(written2))
        return {
          why: `"${written2}" isn't a key; for one after the other write "${[...written2].join(' ')}"`,
        };

      return {
        why: `"${written2}" isn't a key${closest(written2, Object.values(NAMED))}`,
      };
    }

    if (held === null) return {value: token};

    return /^c/i.test(held[1] ?? '')
      ? {value: `C-${token.length === 1 ? token.toLowerCase() : token}`}
      : {value: `A-${token}`};
  }

  function keysOf(written2, leader) {
    const tokens = [];

    for (const each of written2.trim().split(/\s+/)) {
      const token = keyOf(each, leader);
      if ('why' in token) return token;
      tokens.push(token.value);
    }

    return tokens.join(' ') === ''
      ? {why: 'a binding without keys'}
      : {value: tokens.join(' ')};
  }

  function configOf(raw, apple = true, plugins2 = []) {
    const problems = [];
    const say2 = (where, why) => void problems.push(`${where}: ${why}`);
    const file = objectOf(raw) ?? {};
    if (raw !== void 0 && raw !== null && objectOf(raw) === void 0)
      say2('the file', 'must be an object, { \u2026 }');
    for (const name of Object.keys(file))
      if (!SETTINGS.includes(name) && name !== '$schema')
        say2(`"${name}"`, `isn't a setting${closest(name, SETTINGS)}`);

    const flag = name => {
      const value = file[name];
      if (value === void 0 || typeof value === 'boolean') return value;
      say2(name, 'must be true or false');

      return void 0;
    };

    const defaults = flag('defaults') ?? true;
    let leader = 'SPC';

    if (file.leader !== void 0) {
      const read =
        typeof file.leader === 'string'
          ? keyOf(file.leader, '')
          : {why: 'must be one key, like "Space"'};

      if ('why' in read) say2('leader', read.why);
      else if (read.value === '' || /^\d$/.test(read.value))
        say2('leader', 'must be one key, like "Space" or ","');
      else leader = read.value;
    }

    let insertEscape = null;

    if (file.insertEscape !== void 0 && file.insertEscape !== null) {
      const [first, second, ...more] =
        typeof file.insertEscape === 'string' ? [...file.insertEscape] : [];

      if (first === void 0 || second === void 0 || more.length > 0)
        say2('insertEscape', 'must be two characters, like "jk", or null');
      else insertEscape = [first, second];
    }

    const groups = {};

    const nameGroups = (named, where) => {
      for (const [written2, name] of Object.entries(named)) {
        const keys = keysOf(written2, leader);
        if ('why' in keys) say2(where, keys.why);
        else if (typeof name !== 'string')
          say2(`${where} "${written2}"`, 'must be its name, a text');
        else groups[keys.value] = name;
      }
    };

    nameGroups(GROUPS, 'groups');

    if (file.groups !== void 0) {
      const named = objectOf(file.groups);
      if (named === void 0)
        say2('groups', 'must be an object, like { "Leader w": "windows" }');
      else nameGroups(named, 'groups');
    }

    const own = mapOf(file.map, leader, say2);
    const base = Object.fromEntries(
      CONTEXTS.map(when => [
        when,
        defaults
          ? defaultsOn(apple)[when].map(([keys, ...rest]) => [
              written(keys, leader),
              ...rest,
            ])
          : [],
      ]),
    );

    const early = unmap(file.unmap, leader, base);
    plug(plugins2, leader, base, say2);
    unmap(file.unmap, leader, base, say2, early);

    return {keymaps: [own, base], groups, insertEscape, problems};
  }

  function written(keys, leader) {
    const read = keysOf(keys, leader);

    return 'value' in read ? read.value : keys;
  }

  function mapOf(raw, leader, say2) {
    const own = Object.fromEntries(CONTEXTS.map(when => [when, []]));

    for (const [when, entries] of contextsOf(raw, 'map', say2))
      for (const [keys, entry] of Object.entries(entries)) {
        const where = `map ${when} "${keys}"`;
        const read = keysOf(keys, leader);

        if ('why' in read) {
          say2(`map ${when}`, read.why);
          continue;
        }

        const first = read.value.split(' ')[0] ?? '';

        if (TYPED.has(when) && ([...first].length === 1 || first === 'SPC')) {
          say2(
            where,
            `would keep you from typing it; begin with a Ctrl key, or map it in "normal"`,
          );

          continue;
        }

        if (/^[1-9]$/.test(first)) {
          say2(where, 'a digit begins a count, as in 5j');
          continue;
        }

        const binding = bindingOf(read.value, entry);
        if ('why' in binding) say2(where, binding.why);
        else if (own[when].some(([other]) => other === read.value))
          say2(where, 'is mapped twice');
        else own[when].push(binding.value);
      }

    for (const when of CONTEXTS)
      for (const [keys] of own[when]) {
        const hidden = own[when].filter(([other]) =>
          other.startsWith(`${keys} `),
        );

        if (hidden.length > 0)
          say2(
            `map ${when} "${keys}"`,
            `runs before ${hidden.map(([other]) => `"${other}"`).join(', ')} can be typed`,
          );
      }

    return own;
  }

  function bindingOf(keys, entry) {
    const object = objectOf(entry);

    if (object !== void 0) {
      const other = Object.keys(object).find(
        name => name !== 'run' && name !== 'label',
      );

      if (other !== void 0)
        return {why: `"${other}" is neither "run" nor "label"`};
      if (object.label !== void 0 && typeof object.label !== 'string')
        return {why: `"label" must be a text`};
    }

    const run = object === void 0 ? entry : object.run;
    const actions =
      typeof run === 'string' ? [run] : Array.isArray(run) ? run : [];

    if (actions.length === 0)
      return {why: 'needs an action, like "session.next" or "werk:new-thread"'};

    for (const action of actions) {
      const why =
        typeof action === 'string' ? notAction(action) : 'an action is a text';

      if (why !== void 0) return {why};
    }

    const [first] = actions;
    if (
      actions.length > 1 &&
      !actions.every(action => String(action).startsWith('werk:'))
    )
      return {why: 'only commands (werk:\u2026) can be tried in turn'};
    const label =
      object?.label ??
      (first !== void 0 && first in ACTIONS ? ACTIONS[first] : '');

    return {value: [keys, actions.join('|'), String(label)]};
  }

  function notAction(action) {
    if (/^werk:[\w.:/-]+$/.test(action) || Object.hasOwn(ACTIONS, action))
      return void 0;
    if (action.startsWith('werk:'))
      return `"${action}" isn't a command; one looks like "werk:new-thread"`;

    return `"${action}" isn't an action${closest(action, Object.keys(ACTIONS))}`;
  }

  function unmap(
    raw,
    leader,
    base,
    say2 = () => {},
    before = /* @__PURE__ */ new Set(),
  ) {
    const done = new Set(before);

    for (const [when, entries] of contextsOf(raw, 'unmap', say2)) {
      if (!Array.isArray(entries)) {
        say2(`unmap ${when}`, 'must be a list of keys, like ["C-c", "g t"]');
        continue;
      }

      for (const each of entries) {
        const keys =
          typeof each === 'string'
            ? keysOf(each, leader)
            : {why: 'a key is a text'};

        if ('why' in keys) {
          say2(`unmap ${when}`, keys.why);
          continue;
        }

        const name = `${when} ${keys.value}`;
        if (before.has(name)) continue;
        const left = base[when].filter(([other]) => other !== keys.value);
        if (left.length < base[when].length) done.add(name);
        base[when] = left;
        if (
          !done.has(name) &&
          ![true, false].some(mac =>
            defaultsOn(mac)[when].some(
              ([own]) => written(own, leader) === keys.value,
            ),
          )
        )
          say2(`unmap ${when} "${each}"`, 'nothing has that key there');
      }
    }

    return done;
  }

  function contextsOf(raw, name, say2) {
    if (raw === void 0) return [];
    const object = objectOf(raw);

    if (object === void 0) {
      say2(name, 'must be an object by context, like { "normal": \u2026 }');

      return [];
    }

    const found = [];

    for (const [when, entries] of Object.entries(object)) {
      const known = CONTEXTS.find(each => each === when);
      if (known === void 0)
        say2(name, `"${when}" isn't a context${closest(when, CONTEXTS)}`);
      else if (Array.isArray(entries) && name === 'unmap')
        found.push([known, entries]);
      else if (objectOf(entries) !== void 0) found.push([known, entries]);
      else
        say2(
          `${name} ${when}`,
          'must be an object, like { "H": "session.previous" }',
        );
    }

    return found;
  }

  function objectOf(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? value
      : void 0;
  }

  function closest(word, known) {
    const near = known
      .map(each => ({
        each,
        off: distance(word.toLowerCase(), each.toLowerCase()),
      }))
      .sort((a, b) => a.off - b.off)[0];

    return near !== void 0 &&
      near.off <= Math.max(2, Math.floor(word.length / 4))
      ? `; did you mean "${near.each}"?`
      : '';
  }

  function distance(a, b) {
    let row = Array.from({length: b.length + 1}, (_, at) => at);

    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++)
        next[j] = Math.min(
          (row[j] ?? 0) + 1,
          (next[j - 1] ?? 0) + 1,
          (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
      row = next;
    }

    return row[b.length] ?? 0;
  }

  // src/block.ts
  const STILL_MS = 400;
  let block;
  let stop;
  let positioned;

  function drawBlock(range, scroller, lost) {
    stop?.abort();
    stop = new AbortController();
    const {signal} = stop;
    const element2 = block ?? document.createElement('div');

    if (block === void 0) {
      element2.className = 'vim-mod-block';
      element2.dataset.werkMod = 'vim';
      element2.setAttribute('aria-hidden', 'true');
      block = element2;
    }

    if (positioned !== void 0 && positioned !== scroller) restore();

    if (getComputedStyle(scroller).position === 'static') {
      scroller.style.position = 'relative';
      positioned = scroller;
    }

    if (element2.parentElement !== scroller) scroller.append(element2);
    let left = Number.parseFloat(element2.style.left) || 0;
    let top = Number.parseFloat(element2.style.top) || 0;
    let sized = '';

    const place = () => {
      const box = [...range.getClientRects()].find(each => each.width > 0.5);
      element2.hidden = box === void 0;
      if (box === void 0) return false;
      const at = element2.getBoundingClientRect();
      const [startLeft, startTop] = [at.left - left, at.top - top];
      const snap = length =>
        Math.round(length * devicePixelRatio) / devicePixelRatio;

      const [toLeft, toTop] = [
        snap(box.left) - startLeft,
        snap(box.top) - startTop,
      ];

      const size = `${snap(box.right) - snap(box.left)}px ${snap(box.bottom) - snap(box.top)}px`;
      if (
        Math.abs(toLeft - left) < 0.1 &&
        Math.abs(toTop - top) < 0.1 &&
        size === sized
      )
        return false;
      [left, top, sized] = [toLeft, toTop, size];
      element2.style.left = `${left}px`;
      element2.style.top = `${top}px`;
      [element2.style.width = '', element2.style.height = ''] = size.split(' ');

      return true;
    };

    let following = false;
    let movedAt = 0;

    const follow = () => {
      movedAt = performance.now();
      if (following) return;
      following = true;

      const frame2 = () => {
        if (signal.aborted) return;
        if (place()) movedAt = performance.now();
        following = performance.now() - movedAt < STILL_MS;
        if (following) requestAnimationFrame(frame2);
      };

      requestAnimationFrame(frame2);
    };

    const moved = () => {
      place();
      follow();
    };

    moved();
    const on = {capture: true, passive: true, signal};
    window.addEventListener('scroll', follow, on);
    window.addEventListener('resize', moved, on);
    for (const event of [
      'animationstart',
      'animationend',
      'transitionrun',
      'transitionend',
    ])
      window.addEventListener(event, follow, on);
    const sizes = new ResizeObserver(moved);
    for (const child of scroller.children)
      if (child !== element2) sizes.observe(child);
    sizes.observe(scroller);
    const rows = new MutationObserver(() =>
      range.collapsed ? lost() : follow(),
    );

    rows.observe(scroller, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    signal.addEventListener('abort', () => {
      sizes.disconnect();
      rows.disconnect();
    });
  }

  function restore() {
    if (positioned !== void 0) positioned.style.position = '';
    positioned = void 0;
  }

  function hideBlock() {
    restore();
    stop?.abort();
    stop = void 0;
    block?.remove();
    block = void 0;
  }

  // src/clipboard.ts
  function toClipboard(text) {
    if (text === '') return false;
    let put = false;

    const fill = event => {
      event.clipboardData?.setData('text/plain', text);
      event.preventDefault();
      event.stopImmediatePropagation();
      put = true;
    };

    window.addEventListener('copy', fill, {capture: true});
    document.execCommand('copy');
    window.removeEventListener('copy', fill, {capture: true});

    return put;
  }

  // src/page.ts
  const AT = {
    pane: '[data-pane-content], [data-nav-region=panel]',
    focusedPane: '[data-pane-content]:not([inert])',
    /** A text the cursor reads in: the conversation, or a document open as a file. */
    text: '[data-nav-region=transcript], .ProseMirror:not([data-composer-input])',
    composer: '[data-composer-input]',
    terminal: '.xterm',
    /** An editor keeps every key while the keyboard is in it. */
    editor:
      '.monaco-editor, .cm-editor, [contenteditable]:not([contenteditable="false"]):not([data-composer-input])',
    code: '.monaco-editor',
    rail: '[data-chrome=sidebar]',
    railRow: '[data-nav-row]',
    sessionRow: '[data-archive-row] [data-nav-row]',
    activeRow: '[data-active]',
    panel: '[data-nav-region=panel]',
    tree: '[role=tree]',
    /** A file or folder in the side panel's explorer: plain buttons, not a tree to the page. */
    fileRow: '[data-file-row]',
    treeItem: '[role=tree] [role=treeitem]',
    /** One that is closing stays in the page for a moment, and is no longer in the way. */
    overlay:
      ':is([role="dialog"], [role="alertdialog"], [role="menu"]):not([data-closed])',
    combobox: '[role="combobox"]',
    menu: '[role="menu"], [role="listbox"]',
    /** What waits for an answer in the conversation: approvals and proposals. */
    card: '[data-nav-card]',
    /** A button that allows or rejects what the agent wants to run: the mod never goes near one. */
    approval: '[data-card-answer]',
    unusable:
      ':disabled, [data-disabled], [aria-disabled=true], [aria-hidden=true]',
    picked:
      '[role="radio"], [role="checkbox"], [role="switch"], [type="radio"], [type="checkbox"]',
    /** What `{` and `}` go between. */
    message: '[data-turn]',
    block: 'p, li, pre, h1, h2, h3, h4, h5, h6, tr, blockquote',
    typing:
      'input:not([type="button"], [type="checkbox"], [type="radio"], [type="submit"], [type="range"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], .monaco-editor, .xterm',
    pressable:
      'a[href], button, [role="button"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="radio"], [role="option"], [role="combobox"], [contenteditable="true"], input, textarea, select, summary, [role="treeitem"]',
  };

  const MESSAGE = AT.message;
  const BLOCK = AT.block;

  function focused() {
    return document.activeElement;
  }

  function shown(element2) {
    if (
      !(element2 instanceof HTMLElement) ||
      element2.closest('[inert]') !== null
    )
      return false;
    const box = element2.getBoundingClientRect();

    return (
      box.width > 0 &&
      box.height > 0 &&
      box.right > 0 &&
      getComputedStyle(element2).visibility !== 'hidden'
    );
  }

  const all = (root2, selector) => [...root2.querySelectorAll(selector)];
  const isTyping = element2 => element2?.closest(AT.typing) != null;
  const isTerminal = element2 => element2?.closest(AT.terminal) != null;
  const isEditor = element2 => element2?.closest(AT.editor) != null;
  const isComposer = element2 => element2?.closest(AT.composer) != null;
  const inRail = element2 => element2?.closest(AT.rail) != null;
  const inApproval = element2 =>
    element2?.closest(AT.approval) != null ||
    element2?.closest(AT.card)?.querySelector(AT.approval) != null;

  const isPicked = element2 => element2?.matches(AT.picked) === true;
  const isControl = element2 =>
    element2?.matches(AT.pressable) === true &&
    !element2.matches(`${AT.railRow}, ${AT.treeItem}`) &&
    !isTyping(element2);

  const overlay = () => all(document, AT.overlay).filter(shown).at(-1);

  function suggesting(element2) {
    if (!isComposer(element2)) return false;
    const open = overlay();

    return open !== void 0 && !open.contains(element2);
  }

  function modeAt(element2, selecting) {
    if (isTyping(element2)) return 'insert';

    return selecting ? 'visual' : 'normal';
  }

  function contextsAt(element2, selecting) {
    if (isTerminal(element2)) return [];
    if (isEditor(element2)) return ['editor'];
    const open = overlay();

    if (isTyping(element2)) {
      if (open !== void 0 && !suggesting(element2))
        return element2?.closest(AT.combobox) != null
          ? ['overlay']
          : ['field', 'overlay'];

      return ['insert'];
    }

    if (element2?.closest(AT.menu) != null || open?.matches(AT.menu))
      return ['menu', 'overlay'];
    if (open !== void 0) return ['sheet'];
    if (inRail(element2)) return ['rail', 'normal'];
    if (element2?.closest(`${AT.tree}, ${AT.fileRow}`) != null)
      return ['tree', 'normal'];
    const own = inApproval(element2) ? ['approval'] : [];
    if (textRegion() === null && codeRegion() === null)
      return [...own, 'normal'];
    const text = selecting ? ['visual', 'text'] : ['text'];

    return [...own, ...text, 'normal'];
  }

  function pane() {
    const around = focused()?.closest(AT.pane);

    return (
      around ??
      all(document, AT.focusedPane).find(shown) ??
      document.querySelector('[data-chrome=main]')
    );
  }

  function textRegion() {
    const root2 = pane();

    return root2 === null ? null : (all(root2, AT.text).find(shown) ?? null);
  }

  function codeRegion() {
    if (textRegion() !== null) return null;
    const root2 = pane();

    return root2 === null ? null : (all(root2, AT.code).find(shown) ?? null);
  }

  function scrollerOf(from) {
    for (let at = from; at !== null; at = at.parentElement)
      if (scrolls(at)) return at;

    return null;
  }

  function scrollerIn(root2) {
    if (scrolls(root2)) return root2;
    const area = element2 => element2.clientWidth * element2.clientHeight;

    return (
      all(root2, '*')
        .filter(scrolls)
        .sort((a, b) => area(b) - area(a))[0] ?? null
    );
  }

  const scrolls = element2 =>
    element2.scrollHeight > element2.clientHeight + 1 &&
    /auto|scroll/.test(getComputedStyle(element2).overflowY);

  function focusOn(element2) {
    if (element2.tabIndex < 0 && !element2.hasAttribute('tabindex')) {
      element2.tabIndex = -1;
      marked.add(element2);
    }

    element2.focus({preventScroll: true});
  }

  const marked = /* @__PURE__ */ new Set();

  function unmark() {
    for (const element2 of marked) element2.removeAttribute('tabindex');
    marked.clear();
  }

  function focusPane() {
    const at = focused();
    const region = textRegion() ?? codeRegion();
    const root2 = pane();
    const item =
      root2 === null
        ? void 0
        : all(root2, AT.treeItem).find(each => each.tabIndex >= 0);

    const target =
      (region === null
        ? null
        : scrollerOf(
            region.isContentEditable ? region.parentElement : region,
          )) ??
      item ??
      root2;

    if (target !== null) focusOn(target);
    const now = document.activeElement;
    if (
      now instanceof HTMLElement &&
      ((now === at && now !== target) || isTyping(now))
    )
      now.blur();
  }

  function areas() {
    const panes = all(document, '[data-pane-content]').filter(shown);
    const sidebar = all(document, AT.rail).find(
      each => shown(each) && each.closest('[data-pane-content]') === null,
    );

    const panel = all(document, AT.panel).find(shown);

    return [
      ...(sidebar ? [{kind: 'sidebar', element: sidebar}] : []),
      ...panes.map(element2 => ({kind: 'pane', element: element2})),
      ...(panel ? [{kind: 'panel', element: panel}] : []),
    ];
  }

  function neighbour(direction) {
    const list = areas();
    const at = focused();
    const from =
      list.find(each => at !== null && each.element.contains(at)) ??
      list.find(each => each.kind === 'pane' && each.element === pane());

    if (from === void 0) return list.find(each => each.kind === 'pane');
    const box = from.element.getBoundingClientRect();
    const mid = r => [r.left + r.width / 2, r.top + r.height / 2];
    const [x = 0, y = 0] = mid(box);
    const across = direction === 'left' || direction === 'right';
    const sign = direction === 'left' || direction === 'up' ? -1 : 1;

    return list
      .filter(each => each !== from)
      .map(each => {
        const [ox = 0, oy = 0] = mid(each.element.getBoundingClientRect());
        const ahead = (across ? ox - x : oy - y) * sign;
        const aside = Math.abs(across ? oy - y : ox - x);

        return {each, ahead, off: ahead + aside};
      })
      .filter(({ahead}) => ahead > 20)
      .sort((a, b) => a.off - b.off)[0]?.each;
  }

  function enterArea(area) {
    if (area.kind === 'sidebar') {
      const rows = railRows();
      (rows.find(isActiveRow) ?? rows[0])?.focus();

      return;
    }

    const init = {
      bubbles: true,
      composed: true,
      button: 0,
      isPrimary: true,
      pointerId: 1,
      pointerType: 'mouse',
    };

    area.element.dispatchEvent(
      new PointerEvent('pointerdown', {...init, buttons: 1}),
    );

    area.element.dispatchEvent(new PointerEvent('pointerup', init));

    if (area.kind === 'panel') {
      const first = [
        AT.fileRow,
        '[role="treeitem"][tabindex="0"]',
        '[role="treeitem"]',
        '[role="tab"][aria-selected="true"]',
        'button[aria-pressed="true"]',
        'button:not([disabled])',
      ]
        .map(selector => all(area.element, selector).find(shown))
        .find(each => each !== void 0);

      if (first) first.focus();
      else focusOn(area.element);

      return;
    }

    const region = all(area.element, AT.text).find(shown);
    const code = all(area.element, AT.code).find(shown);
    const target = region
      ? scrollerOf(region.isContentEditable ? region.parentElement : region)
      : null;

    focusOn(target ?? (code ? code.parentElement : area.element));
  }

  function field() {
    const root2 = pane();
    if (root2 === null) return null;
    const found = [
      root2.querySelector(AT.composer),
      root2.querySelector(
        '.monaco-editor textarea, .monaco-editor .native-edit-context',
      ),
      ...all(root2, AT.typing),
    ];

    return (
      found.find(each => each != null && shown(each.parentElement)) ?? null
    );
  }

  function fileRows() {
    const panel = focused()?.closest(AT.panel);

    return panel ? all(panel, AT.fileRow).filter(shown) : [];
  }

  const composer = () => all(document, AT.composer).find(shown) ?? null;
  const tabCount = () => document.querySelectorAll('[role=tab]').length;
  const railRows = () =>
    all(document, `${AT.rail} :is(${AT.railRow})`).filter(shown);

  const sessionRows = () =>
    all(document, `${AT.rail} ${AT.sessionRow}`).filter(shown);

  const isActiveRow = row => row.closest(AT.activeRow) !== null;
  const choices = () => overlay() ?? null;
  const controlsIn = root2 =>
    all(root2, AT.pressable).filter(
      each =>
        shown(each) && each.closest(AT.unusable) === null && !inApproval(each),
    );

  const isOn = element2 =>
    element2 instanceof HTMLInputElement
      ? element2.checked
      : element2.getAttribute('aria-checked') === 'true';

  function pressables() {
    const root2 = overlay() ?? document;

    return all(root2, AT.pressable).filter(element2 => {
      if (!shown(element2) || element2.closest(AT.unusable) !== null)
        return false;
      if (inApproval(element2)) return false;
      const box = element2.getBoundingClientRect();
      const x = box.left + Math.min(box.width / 2, 12);
      const y = box.top + box.height / 2;
      if (y < 0 || y > innerHeight || x < 0 || x > innerWidth) return false;
      const top = document.elementFromPoint(x, y);

      return top !== null && (element2.contains(top) || top.contains(element2));
    });
  }

  // src/cursor.ts
  const MARGIN = 56;
  const BESIDE = 240;
  const VISUAL = 'werk-vim-visual';
  const TextCursor = class {
    #region;
    #head;
    /** Where the cursor was drawn, in characters from its turn's start: an answer streaming in replaces its text. */
    #kept;
    #anchor;
    #selecting;
    /** The column `j` and `k` keep to over shorter lines, in px from the window's left. */
    #column;
    /** Whether the page's selection is a pointer's, to be left as it was drawn until a key moves it. */
    #drawn = false;
    /** The page's selection as the keyboard last moved. */
    #given;
    constructor(region) {
      this.#region = region;
    }
    get selecting() {
      return this.#selecting;
    }
    /** Draws the cursor, placing it on the last text in view the first time, or where its text was drawn anew. */
    show() {
      const region = this.#region();
      const head = this.#at();

      if (region === null || head === void 0) {
        this.hide();

        return;
      }

      this.#select();
      this.#keep(head);
      drawBlock(charRange(head), this.#scroller(region), () => this.show());
    }
    #keep(head) {
      const turn = head.node.parentElement?.closest(MESSAGE);
      if (turn == null) return void (this.#kept = void 0);
      const before = document.createRange();
      before.setStart(turn, 0);
      before.setEnd(head.node, head.offset);
      this.#kept = {turn, index: before.toString().length};
    }
    /** The character the cursor stood on, in the text drawn in place of the one it knew. */
    #again(region) {
      const kept = this.#kept;
      if (kept === void 0 || !region.contains(kept.turn)) return void 0;
      const walker = document.createTreeWalker(kept.turn, NodeFilter.SHOW_TEXT);
      let left = kept.index;

      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const {length} = node;
        if (left < length) return {node, offset: left};
        left -= length;
      }

      return void 0;
    }
    /** What scrolls the text: never inside a document's own element, which its editor keeps to itself. */
    #scroller(region) {
      const from = region.isContentEditable
        ? (region.parentElement ?? region)
        : region;

      return scrollerOf(from) ?? from;
    }
    hide() {
      hideBlock();
      CSS.highlights.delete(VISUAL);
    }
    /** Stands on `node` at `offset`, and brings it into view. */
    goTo(node, offset) {
      this.#drawn = false;
      this.#column = void 0;
      this.#head = {node, offset};
      this.#reveal();
    }
    get point() {
      return this.#at();
    }
    /**
     * Shows another mod where the cursor is, in the one place every mod can read and write: the page's selection. It is
     * collapsed on the cursor, or in visual mode what is selected. Returns what takes the cursor to where it was put
     * since; `false`: nowhere else. A document can't be written in meanwhile, or each selection would give it the
     * keyboard.
     */
    lend() {
      const region = this.#region();
      const head = this.#at();
      const selection = getSelection();
      if (region === null || head === void 0 || selection === null)
        return () => false;
      const written2 = region.isContentEditable;
      if (written2) region.contentEditable = 'false';
      if (this.#selecting === void 0)
        selection.collapse(head.node, head.offset);
      else this.#select();
      const lent = placeOf(selection);

      return () => {
        const now = placeOf(selection);
        const moved = now.some((part, i) => part !== lent[i]);
        const went = moved && this.#follow(region, selection);
        if (written2) region.contentEditable = 'true';
        if (written2) this.#clear(selection);

        return went;
      };
    }
    /**
     * Goes where another mod put the page's selection by itself, after its command. In a document that gave it the
     * keyboard, and the editor then moved the selection: `focusing` saw where it had been put.
     */
    follow() {
      const region = this.#region();
      const selection = getSelection();
      if (region === null || selection === null) return false;
      if (!region.isContentEditable) return this.#follow(region, selection);
      const at = this.#given;
      if (at?.anchorNode && at.focusNode && region.contains(at.focusNode))
        selection.setBaseAndExtent(
          at.anchorNode,
          at.anchorOffset,
          at.focusNode,
          at.focusOffset,
        );
      const went = this.#follow(region, selection);
      if (region.contains(document.activeElement)) focusPane();
      this.#clear(selection);

      return went;
    }
    /** The keyboard goes somewhere, and what is there hasn't heard of it yet. */
    focusing() {
      const selection = getSelection();
      if (selection === null) return;
      const {anchorNode, anchorOffset, focusNode, focusOffset} = selection;
      this.#given = {anchorNode, anchorOffset, focusNode, focusOffset};
    }
    /** A collapsed selection moves the cursor (and the end of a selection), another selects. */
    #follow(region, selection) {
      if (!selection.isCollapsed) {
        if (!this.adopt()) return false;
        this.#reveal();

        return true;
      }

      const {focusNode, focusOffset} = selection;
      if (focusNode === null || !region.contains(focusNode)) return false;
      const to = drawnNear(region, focusNode, focusOffset);
      if (to === void 0) return false;
      this.goTo(to.node, to.offset);

      return true;
    }
    /** In a document Vim paints what is selected itself, so none of the page's selection stays. */
    #clear(selection) {
      this.#drawn = false;
      this.#given = void 0;
      selection.removeAllRanges();
    }
    /** Takes the place a pointer chose: a press moves the cursor, a drag is a visual selection. */
    adopt() {
      const selection = getSelection();
      const region = this.#region();
      if (
        region === null ||
        selection?.focusNode == null ||
        !region.contains(selection.focusNode)
      )
        return false;
      const {focusNode, focusOffset, anchorNode, anchorOffset} = selection;
      this.#column = void 0;
      this.cancel();

      if (selection.isCollapsed || anchorNode === null) {
        this.#head = drawnNear(region, focusNode, focusOffset) ?? this.#head;

        return this.#head !== void 0;
      }

      const {startContainer, startOffset} = selection.getRangeAt(0);
      const forward =
        anchorNode === startContainer && anchorOffset === startOffset;

      const [first, last2] = forward
        ? [
            drawnNear(region, anchorNode, anchorOffset),
            drawnBefore(region, focusNode, focusOffset),
          ]
        : [
            drawnNear(region, focusNode, focusOffset),
            drawnBefore(region, anchorNode, anchorOffset),
          ];

      if (first === void 0 || last2 === void 0) return false;
      [this.#anchor, this.#head] = forward ? [first, last2] : [last2, first];
      this.#selecting = 'chars';
      this.#drawn = true;

      return true;
    }
    select(kind) {
      this.#drawn = false;

      if (this.#selecting === kind) {
        this.cancel();

        return;
      }

      this.#anchor ??= this.#at();
      this.#selecting = kind;
    }
    cancel() {
      this.#drawn = false;
      this.#anchor = void 0;
      this.#selecting = void 0;
    }
    swap() {
      [this.#head, this.#anchor] = [this.#anchor, this.#head];
    }
    /** `h` and `l`: within the paragraph, as Vim's stay in their line. */
    chars(way) {
      this.#move((from, region) => {
        const next = nextChar(region, from, way);

        return next === void 0 || next.breaks ? void 0 : next.point;
      });
    }
    /** `j` and `k`: to the nearest line drawn below or above, at the column the run of them began in. */
    line(way) {
      this.#drawn = false;
      const region = this.#region();
      const from = this.#at();
      const box = from === void 0 ? void 0 : boxOf(from);
      if (region === null || from === void 0 || box === void 0) return;
      this.#column ??= box.left;
      const to = lineBeyond(region, from, box, way, this.#column);
      if (to !== void 0) this.#head = to;
      this.#reveal();
    }
    /** `0` and `$`: the ends of the line as drawn. */
    lineEdge(way) {
      this.#move((from, region) => {
        const box = boxOf(from);
        let at = from;

        while (box !== void 0) {
          const next = nextChar(region, at, way);
          const there =
            next === void 0 || next.breaks ? void 0 : boxOf(next.point);

          if (next === void 0 || there === void 0 || !sameLine(box, there))
            break;
          at = next.point;
        }

        return at;
      });
    }
    wordNext() {
      this.#move((from, region) => {
        const kind = kindOf(from);
        let apart = kind === 'space';
        let at = from;

        for (
          let next = nextChar(region, at, 'forward');
          next !== void 0;
          next = nextChar(region, at, 'forward')
        ) {
          at = next.point;
          apart ||= next.breaks;
          const now = kindOf(at);
          if (now === 'space') apart = true;
          else if (apart || now !== kind) return at;
        }

        return at;
      });
    }
    wordEnd() {
      this.#move((from, region) => wordEdge(region, from, 'forward'));
    }
    wordBack() {
      this.#move((from, region) => wordEdge(region, from, 'backward'));
    }
    /** To the start of the next or previous paragraph (`BLOCK`) or message; back, first to the start of this one. */
    part(way, what) {
      this.#move((from, region) => {
        const parts = [
          ...region.querySelectorAll(what === 'block' ? BLOCK : MESSAGE),
        ];

        const ordered = way === 'forward' ? parts : parts.reverse();

        for (const part of ordered) {
          if (
            part.contains(from.node) &&
            way === 'forward' &&
            what === 'message'
          )
            continue;
          const start2 = edgeChar(part, 'forward');
          if (start2 === void 0) continue;
          if (
            way === 'forward' ? isBefore(from, start2) : isBefore(start2, from)
          )
            return start2;
        }

        return edgeChar(region, way === 'forward' ? 'backward' : 'forward');
      });
    }
    edge(which) {
      const region = this.#region();
      if (region === null) return;
      const end =
        which === 'last'
          ? [...region.querySelectorAll(MESSAGE)].at(-1)
          : void 0;

      this.#move(
        () =>
          (end && edgeChar(end, 'backward')) ??
          edgeChar(region, which === 'first' ? 'forward' : 'backward'),
      );

      const scroller = this.#scroller(region);
      scroller.scrollTo({top: which === 'first' ? 0 : scroller.scrollHeight});
    }
    /** Scrolls, the cursor going as far down the text as the text went up, as Vim's Ctrl+D does. */
    scroll(by) {
      this.#drawn = false;
      const region = this.#region();
      const scroller = region === null ? null : this.#scroller(region);
      const from = this.#at();
      const box = from === void 0 ? void 0 : boxOf(from);
      if (
        region === null ||
        scroller === null ||
        from === void 0 ||
        box === void 0
      )
        return;
      this.#column ??= box.left;
      const way = by(scroller.clientHeight) > 0 ? 'forward' : 'backward';
      const before = scroller.scrollTop;
      scroller.scrollBy({top: by(scroller.clientHeight), behavior: 'instant'});
      const went = scroller.scrollTop - before;

      if (went === 0) {
        this.#head =
          edgeChar(region, way === 'forward' ? 'backward' : 'forward') ?? from;

        return;
      }

      let at = from;

      for (let now = boxOf(at); now !== void 0; now = boxOf(at)) {
        if (way === 'forward' ? now.top >= box.top : now.top <= box.top) break;
        const next = lineBeyond(region, at, now, way, this.#column);
        if (next === void 0) break;
        at = next;
      }

      this.#head = at;
    }
    /** The element under the cursor that a press would act on. */
    pressable() {
      return (
        this.#at()?.node.parentElement?.closest(
          'a[href], button, [role=button], summary',
        ) ?? void 0
      );
    }
    /** The element whose text the cursor is on. */
    element() {
      return this.#at()?.node.parentElement ?? null;
    }
    /** Stands on the first text of `element`, unless it is on some of it already. */
    placeIn(element2) {
      if (element2.contains(this.element())) return;
      this.#column = void 0;
      this.#head = edgeChar(element2, 'forward') ?? this.#head;
    }
    /** Stands on the first text of `element`, wherever in it the cursor was. */
    placeAt(element2) {
      this.#drawn = false;
      this.#column = void 0;
      this.#head = edgeChar(element2, 'forward') ?? this.#head;
    }
    /** Steps past `element`, to the text right after or before it; `false`: there is none. */
    passBy(element2, way) {
      const region = this.#region();
      const edge = edgeChar(
        element2,
        way === 'forward' ? 'backward' : 'forward',
      );

      const next =
        region === null || edge === void 0
          ? void 0
          : nextChar(region, edge, way);

      if (next === void 0) return false;
      this.#column = void 0;
      this.#head = next.point;
      this.#reveal();

      return true;
    }
    /** Copies the selection as the page's own Copy does (a transcript writes its file chips as paths). */
    copy() {
      this.#select();
      if (this.#region()?.isContentEditable !== true)
        return document.execCommand('copy');

      return toClipboard(this.#range()?.toString() ?? '');
    }
    copyLine() {
      this.#drawn = false;
      this.#anchor = this.#at();
      this.#selecting = 'lines';
      const copied = this.copy();
      this.cancel();

      return copied;
    }
    text() {
      this.#select();

      return this.#region()?.isContentEditable === true
        ? (this.#range()?.toString() ?? '')
        : (getSelection()?.toString() ?? '');
    }
    /**
     * Whether some of what is selected isn't on the page: the app empties the turns far from view, all but the last. It
     * may be where the selection began that is gone.
     */
    hasHoles() {
      if (this.#selecting === void 0) return false;
      const range = this.#range();

      return (
        range === void 0 ||
        [...(this.#region()?.querySelectorAll('[data-turn]:empty') ?? [])].some(
          turn => range.intersectsNode(turn),
        )
      );
    }
    /** From the anchor to the cursor, both inside; `undefined` in normal mode. */
    #range() {
      const region = this.#region();
      const head = this.#head;
      const anchor = this.#anchor;
      if (
        region === null ||
        head === void 0 ||
        this.#selecting === void 0 ||
        anchor?.node.isConnected !== true
      )
        return void 0;
      let [start2, end] = !isBefore(head, anchor)
        ? [anchor, head]
        : [head, anchor];

      if (this.#selecting === 'lines') {
        start2 = writtenEdge(region, start2, 'backward');
        end = writtenEdge(region, end, 'forward');
      }

      const range = document.createRange();
      range.setStart(start2.node, start2.offset);
      range.setEnd(end.node, charEnd(end.node, end.offset));

      return range;
    }
    /** The cursor's character now, placed anew where its text is gone. */
    #at() {
      const region = this.#region();
      if (region === null) return void 0;
      const head = this.#head;
      if (
        head?.node.isConnected &&
        region.contains(head.node) &&
        head.offset < head.node.length
      )
        return head;
      this.cancel();
      this.#column = void 0;
      this.#head = this.#again(region) ?? lastInView(region);

      return this.#head;
    }
    #move(motion) {
      const region = this.#region();
      const from = this.#at();
      if (region === null || from === void 0) return;
      this.#drawn = false;
      this.#column = void 0;
      this.#head = motion(from, region) ?? from;
      this.#reveal();
    }
    /** Puts the page's selection from the anchor to the cursor, both inside; none in normal mode. */
    #select() {
      const selection = getSelection();
      const region = this.#region();
      const head = this.#head;
      const anchor = this.#anchor;
      CSS.highlights.delete(VISUAL);

      if (region?.isContentEditable === true) {
        const range = this.#range();
        if (range !== void 0) CSS.highlights.set(VISUAL, new Highlight(range));

        return;
      }

      if (
        selection === null ||
        region === null ||
        head === void 0 ||
        this.#drawn
      )
        return;

      if (this.#selecting === void 0 || anchor?.node.isConnected !== true) {
        if (!selection.isCollapsed && region.contains(selection.anchorNode))
          selection.removeAllRanges();

        return;
      }

      const forward = !isBefore(head, anchor);
      let [start2, end] = forward ? [anchor, head] : [head, anchor];

      if (this.#selecting === 'lines') {
        start2 = writtenEdge(region, start2, 'backward');
        end = writtenEdge(region, end, 'forward');
      }

      const after = charEnd(end.node, end.offset);
      if (forward)
        selection.setBaseAndExtent(start2.node, start2.offset, end.node, after);
      else
        selection.setBaseAndExtent(end.node, after, start2.node, start2.offset);
    }
    #reveal() {
      const region = this.#region();
      if (region === null || this.#head === void 0) return;

      for (
        let at = this.#head.node.parentElement;
        at !== null && at !== region;
        at = at.parentElement
      ) {
        if (
          at.scrollWidth <= at.clientWidth + 1 ||
          !/auto|scroll/.test(getComputedStyle(at).overflowX)
        )
          continue;
        const box2 = boxOf(this.#head);
        const view2 = at.getBoundingClientRect();
        if (box2 !== void 0 && box2.left < view2.left + 8)
          at.scrollLeft += box2.left - view2.left - 40;
        else if (box2 !== void 0 && box2.right > view2.right - 8)
          at.scrollLeft += box2.right - view2.right + 40;
        break;
      }

      const scroller = this.#scroller(region);
      const box = boxOf(this.#head);
      if (box === void 0) return;
      const view = scroller.getBoundingClientRect();
      const above = box.top - (view.top + MARGIN);
      const below = box.bottom - (view.bottom - MARGIN);
      if (above < 0) scroller.scrollBy({top: above, behavior: 'instant'});
      else if (below > 0) scroller.scrollBy({top: below, behavior: 'instant'});
    }
  };

  const placeOf = selection => [
    selection.anchorNode,
    selection.anchorOffset,
    selection.focusNode,
    selection.focusOffset,
  ];

  function readable(text) {
    const parent = text.parentElement;
    if (
      parent === null ||
      !/\S/.test(text.data) ||
      parent.closest('time, [aria-hidden=true]') !== null
    )
      return false;
    if (!parent.checkVisibility({opacityProperty: true})) return false;
    if (unseen(parent)) return false;
    if (parent.closest('button') !== null) return shown(parent);

    return (
      shown(parent) && getComputedStyle(parent).webkitUserSelect !== 'none'
    );
  }

  function unseen(element2) {
    const {clipPath, overflowX} = getComputedStyle(element2);
    const box = element2.getBoundingClientRect();

    return (
      clipPath.startsWith('inset(50%') ||
      (overflowX !== 'visible' && (box.width <= 1.5 || box.height <= 1.5))
    );
  }

  function blankInLine(text) {
    return (
      !/\S/.test(text.data) &&
      text.data !== '' &&
      text.parentElement?.closest('pre') != null
    );
  }

  function* textsFrom(region, node, way) {
    const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
    walker.currentNode = node;
    const step = () =>
      way === 'forward' ? walker.nextNode() : walker.previousNode();

    for (let next = step(); next !== null; next = step())
      if (next instanceof Text && (readable(next) || blankInLine(next)))
        yield next;
  }

  function textsOf(region, way) {
    if (way === 'forward') return textsFrom(region, region, way);
    const end = document.createTreeWalker(region, NodeFilter.SHOW_ALL);
    while (end.lastChild() !== null);
    const last2 = end.currentNode;

    return (function* () {
      if (last2 instanceof Text && readable(last2)) yield last2;
      yield* textsFrom(region, last2, way);
    })();
  }

  function blockOf(node) {
    const inner = node.parentElement;
    const chip = inner?.closest('button') ?? null;
    let at =
      chip !== null && getComputedStyle(chip).display.startsWith('inline')
        ? chip
        : inner;

    while (at !== null && getComputedStyle(at).display.startsWith('inline'))
      at = at.parentElement;

    return at;
  }

  function nextChar(region, from, way) {
    const sign = way === 'forward' ? 1 : -1;
    let breaks = from.node.data[from.offset] === '\n';

    const inText = (node, start2) => {
      for (
        let offset = start2;
        offset >= 0 && offset < node.length;
        offset += sign
      ) {
        if (node.data[offset] === '\n')
          breaks ||=
            node.parentElement?.closest('pre') != null || preserves(node);
        else if (startsChar(node, offset) && boxOf({node, offset}) !== void 0)
          return {node, offset};
      }

      return void 0;
    };

    const here = inText(from.node, from.offset + sign);
    if (here !== void 0) return {point: here, breaks};
    const block2 = blockOf(from.node);

    for (const node of textsFrom(region, from.node, way)) {
      const point = inText(node, way === 'forward' ? 0 : node.length - 1);
      if (point !== void 0)
        return {point, breaks: breaks || blockOf(node) !== block2};
    }

    return void 0;
  }

  const preserves = node =>
    node.parentElement !== null &&
    getComputedStyle(node.parentElement).whiteSpace.startsWith('pre');

  function edgeChar(root2, way) {
    for (const node of textsOf(root2, way)) {
      if (!/\S/.test(node.data)) continue;
      const from =
        way === 'forward'
          ? node.data.search(/\S/)
          : node.data.trimEnd().length - 1;

      if (boxOf({node, offset: from}) !== void 0) return {node, offset: from};
    }

    return void 0;
  }

  function wordEdge(region, from, way) {
    let next = nextChar(region, from, way);
    while (next !== void 0 && kindOf(next.point) === 'space')
      next = nextChar(region, next.point, way);
    if (next === void 0) return from;
    let at = next.point;
    const kind = kindOf(at);

    for (
      let on = nextChar(region, at, way);
      on !== void 0;
      on = nextChar(region, at, way)
    ) {
      if (on.breaks || kindOf(on.point) !== kind) break;
      at = on.point;
    }

    return at;
  }

  function writtenEdge(region, from, way) {
    let at = from;
    for (
      let next = nextChar(region, at, way);
      next !== void 0 && !next.breaks;
      next = nextChar(region, at, way)
    )
      at = next.point;

    return at;
  }

  function drawnNear(region, node, offset) {
    if (!(node instanceof Text)) {
      const child = node.childNodes[offset] ?? node;

      return child instanceof HTMLElement ? edgeChar(child, 'forward') : void 0;
    }

    const point = {node, offset: Math.min(offset, node.length - 1)};

    return boxOf(point) !== void 0 && readable(node)
      ? point
      : nextChar(region, point, 'forward')?.point;
  }

  function drawnBefore(region, node, offset) {
    if (!(node instanceof Text)) {
      const child = node.childNodes[offset - 1];
      if (child instanceof HTMLElement) return edgeChar(child, 'backward');
      const after = drawnNear(region, node, offset);

      return after === void 0
        ? void 0
        : nextChar(region, after, 'backward')?.point;
    }

    for (let at = offset - 1; at >= 0; at--)
      if (
        startsChar(node, at) &&
        boxOf({node, offset: at}) !== void 0 &&
        readable(node)
      )
        return {node, offset: at};

    return nextChar(region, {node, offset: 0}, 'backward')?.point;
  }

  function charRange({node, offset}) {
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, charEnd(node, offset));

    return range;
  }

  const CHARACTERS = new Intl.Segmenter(void 0, {granularity: 'grapheme'});
  const LONGEST = 16;

  function charEnd(node, offset) {
    if (
      !joins(node.data.charCodeAt(offset + 1)) &&
      !joins(node.data.charCodeAt(offset))
    )
      return offset + 1;
    const [first] = CHARACTERS.segment(
      node.data.slice(offset, offset + LONGEST),
    );

    return offset + (first?.segment.length ?? 1);
  }

  function startsChar(node, offset) {
    if (!joins(node.data.charCodeAt(offset))) return true;
    const from = Math.max(0, offset - LONGEST);
    for (const {index} of CHARACTERS.segment(
      node.data.slice(from, offset + LONGEST),
    ))
      if (from + index >= offset) return from + index === offset;

    return false;
  }

  const joins = code => code >= 768 && !(code >= 880 && code < 1155);

  function boxOf(point) {
    const boxes = charRange(point).getClientRects();
    for (const box of boxes) if (box.width > 0.5 && box.height > 0) return box;

    return void 0;
  }

  const middle = box => (box.top + box.bottom) / 2;
  const sameLine = (a, b) =>
    (middle(b) > a.top && middle(b) < a.bottom) ||
    (middle(a) > b.top && middle(a) < b.bottom);

  function lineBeyond(region, from, box, way, column) {
    const forward = way === 'forward';
    const beyond = each =>
      forward ? middle(each) > box.bottom : middle(each) < box.top;

    const nearer = (a, b) =>
      forward ? middle(a) < middle(b) : middle(a) > middle(b);

    const found = [];
    let nearest;

    const look = node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      let past = nearest !== void 0;

      for (const each of range.getClientRects()) {
        if (each.width <= 0.5 || each.height === 0) continue;
        if (
          nearest === void 0 ||
          Math.abs(middle(each) - middle(nearest)) < BESIDE
        )
          past = false;
        if (!beyond(each)) continue;
        found.push({node, box: each});
        if (nearest === void 0 || nearer(each, nearest)) nearest = each;
      }

      return past;
    };

    look(from.node);
    for (const node of textsFrom(region, from.node, way)) if (look(node)) break;
    const line = nearest;
    if (line === void 0) return void 0;
    const away = each => Math.max(0, each.left - column, column - each.right);
    const beside = found
      .filter(each => sameLine(line, each.box))
      .sort((a, b) => away(a.box) - away(b.box));

    for (const {node, box: at} of beside) {
      const point = charIn(node, at, column);
      if (point !== void 0) return point;
    }

    return void 0;
  }

  function charIn(node, line, column) {
    let low = 0;
    let high = node.length;

    while (low < high) {
      const half = (low + high) >> 1;
      let at = half;
      let box = boxOf({node, offset: at});
      while (box === void 0 && ++at < high) box = boxOf({node, offset: at});
      if (box === void 0 || middle(box) >= line.top) high = half;
      else low = at + 1;
    }

    let best;

    for (let offset = low; offset < node.length; offset++) {
      const box = startsChar(node, offset) ? boxOf({node, offset}) : void 0;
      if (box === void 0) continue;
      if (middle(box) > line.bottom) break;
      if (best !== void 0 && box.left > column + 1) break;
      best = {node, offset};
    }

    return best;
  }

  function kindOf({node, offset}) {
    const character = node.data[offset] ?? ' ';

    return /\s/.test(character)
      ? 'space'
      : /[\p{L}\p{N}_]/u.test(character)
        ? 'word'
        : 'mark';
  }

  function isBefore(a, b) {
    if (a.node === b.node) return a.offset < b.offset;

    return (
      (a.node.compareDocumentPosition(b.node) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
      0
    );
  }

  function lastInView(region) {
    const view = (scrollerOf(region) ?? region).getBoundingClientRect();

    for (const node of textsOf(region, 'backward')) {
      const offset = node.data.search(/\S/);
      const box = offset === -1 ? void 0 : boxOf({node, offset});
      if (box !== void 0 && box.top >= view.top && box.bottom <= view.bottom)
        return {node, offset};
    }

    return edgeChar(region, 'backward');
  }

  // src/keys.ts
  const NAMES = {' ': 'SPC', Escape: 'Esc'};
  const NOT_KEYS = /* @__PURE__ */ new Set([
    'Shift',
    'Control',
    'Alt',
    'Meta',
    'CapsLock',
    'Dead',
    'Process',
    'Unidentified',
  ]);

  function tokenOf(event) {
    if (event.metaKey || (event.ctrlKey && event.altKey)) return null;

    if (event.altKey) {
      const typed = underOption(event);
      if (typed !== void 0) return `A-${typed}`;
    }

    if (NOT_KEYS.has(event.key)) return null;
    const name = NAMES[event.key] ?? event.key;
    if (event.ctrlKey)
      return `C-${name.length === 1 ? name.toLowerCase() : name}`;

    return event.altKey ? `A-${name}` : name;
  }

  function underOption(event) {
    if (event.key !== 'Dead' && !/^[^\x20-\x7e]$/u.test(event.key))
      return void 0;
    const letter = /^Key([A-Z])$/.exec(event.code)?.[1];
    if (letter !== void 0)
      return event.shiftKey ? letter : letter.toLowerCase();

    return /^Digit(\d)$/.exec(event.code)?.[1];
  }

  const repeats = action =>
    /^(cursor\.(left|right|up|down|word|block|message)|scroll\.|(list|rail)\.(down|up)$|search\.(next|previous)$|control\.(next|previous|left|right)$)/.test(
      action,
    );

  function matchKeys(keymaps, contexts, typed) {
    for (const keymap of keymaps) {
      let longer = false;

      for (const when of contexts) {
        for (const [keys, action, label] of keymap[when]) {
          if (keys === typed) return {kind: 'run', action, label};
          longer ||= keys.startsWith(`${typed} `);
        }

        if (longer) return {kind: 'pending'};
      }
    }

    return {kind: 'none'};
  }

  function hintsAfter(keymaps, groups, contexts, typed) {
    const prefix = typed === '' ? '' : `${typed} `;
    const hints = /* @__PURE__ */ new Map();

    for (const keymap of keymaps)
      for (const when of contexts)
        for (const [keys, action, label] of keymap[when]) {
          if (!keys.startsWith(prefix)) continue;
          const [key, ...rest] = keys.slice(prefix.length).split(' ');
          if (key === void 0 || hints.has(key)) continue;
          hints.set(
            key,
            rest.length > 0
              ? {key, label: groups[prefix + key] ?? '\u2026', action: void 0}
              : {key, label, action},
          );
        }

    return [...hints.values()];
  }

  const MOST = 200;

  function countWith(count, token) {
    if (!/^\d$/.test(token) || (token === '0' && count === void 0))
      return void 0;

    return Math.min(MOST, (count ?? 0) * 10 + Number(token));
  }

  function hintLabels(count) {
    const letters = 'asdfghjklewrio';
    let labels = [''];
    while (labels.length < count)
      labels = labels.flatMap(label =>
        [...letters].map(letter => label + letter),
      );

    return labels.slice(0, count);
  }

  // src/hints.ts
  function linkHints() {
    const elements = pressables();
    const labels = hintLabels(elements.length);

    return elements.map((element2, at) => {
      const box = element2.getBoundingClientRect();

      return {
        label: labels[at] ?? '',
        element: element2,
        left: Math.max(2, box.left - 4),
        top: Math.max(2, box.top - 4),
      };
    });
  }

  function press(element2) {
    element2.focus({preventScroll: true});
    if (isTyping(element2)) return;
    const init = {bubbles: true, cancelable: true, composed: true, button: 0};
    const pointer = {
      ...init,
      isPrimary: true,
      pointerId: 1,
      pointerType: 'mouse',
    };

    element2.dispatchEvent(
      new PointerEvent('pointerdown', {...pointer, buttons: 1}),
    );

    element2.dispatchEvent(new MouseEvent('mousedown', {...init, buttons: 1}));
    element2.dispatchEvent(new PointerEvent('pointerup', pointer));
    element2.dispatchEvent(new MouseEvent('mouseup', init));
    element2.click();
  }

  // src/file.ts
  const TAB = 4;
  const widthOf = (char, col) => (char === '	' ? TAB - (col % TAB) : 1);

  function drawn(text) {
    if (!text.includes('	')) return text;
    let line = '';
    for (const char of text)
      line += char === '	' ? ' '.repeat(widthOf(char, line.length)) : char;

    return line;
  }

  const columnIn = (at, line = '') => ({
    line: at.line,
    col: Math.min(at.col, Math.max(0, line.length - 1)),
  });

  function placesIn(text) {
    const written2 = text.split('\n');
    const starts = [];
    let next = 0;

    for (const line of written2) {
      starts.push(next);
      next += line.length + 1;
    }

    const places = {
      lines: written2.map(drawn),
      rangeOf(from, to) {
        const [first, last2] = [from, to].map(at => {
          const offset = places.offsetOf(
            columnIn(at, places.lines[at.line - 1]),
          );

          const second = (text.codePointAt(offset - 1) ?? 0) > 65535;

          return second ? offset - 1 : offset;
        });

        const wide = (text.codePointAt(last2) ?? 0) > 65535;

        return [first, last2 + (wide ? 2 : 1)];
      },
      placeBefore(offset) {
        const wide = (text.codePointAt(offset - 2) ?? 0) > 65535;

        return places.placeOf(offset - (wide ? 2 : 1));
      },
      offsetOf({line, col}) {
        const at = Math.min(Math.max(line, 1), written2.length) - 1;
        const own = written2[at] ?? '';
        let offset = 0;

        for (let to = 0; offset < own.length; offset++) {
          to += widthOf(own[offset] ?? '', to);
          if (to > col) break;
        }

        return (starts[at] ?? 0) + offset;
      },
      placeOf(offset) {
        const at = Math.max(
          0,
          starts.findLastIndex(start2 => start2 <= offset),
        );

        const before = (written2[at] ?? '').slice(
          0,
          offset - (starts[at] ?? 0),
        );

        return {line: at + 1, col: drawn(before).length};
      },
    };

    return places;
  }

  // src/search.ts
  const MATCHES = 'werk-vim-search';
  const MOST2 = 2e3;

  function folded(text, query) {
    if (query !== query.toLowerCase()) return text;
    const lower = text.toLowerCase();
    if (lower.length === text.length) return lower;

    return Array.from(text, letter => {
      const small = letter.toLowerCase();

      return small.length === letter.length ? small : letter;
    }).join('');
  }

  function matchesIn(region, query) {
    if (query === '') return [];
    let all2 = '';
    const parts = [];
    let block2 = null;

    for (const node of textsOf(region, 'forward')) {
      const now = blockOf(node);
      if (block2 !== null && now !== block2) all2 += '\n';
      block2 = now;
      parts.push({node, from: all2.length});
      all2 += node.data;
    }

    const text = folded(all2, query);
    const found = [];
    let part = 0;

    const at = index => {
      while ((parts[part + 1]?.from ?? Infinity) <= index) part++;
      const {node, from} = parts[part];

      return {node, offset: Math.min(index - from, node.length)};
    };

    for (
      let index = text.indexOf(query);
      index !== -1 && found.length < MOST2;
      index = text.indexOf(query, index + query.length)
    ) {
      const start2 = at(index);
      const end = at(index + query.length - 1);
      const range = document.createRange();
      range.setStart(start2.node, start2.offset);
      range.setEnd(end.node, Math.min(end.offset + 1, end.node.length));
      found.push({...start2, range});
    }

    return found;
  }

  function paintMatches(ranges) {
    if (ranges.length === 0) CSS.highlights.delete(MATCHES);
    else CSS.highlights.set(MATCHES, new Highlight(...ranges));
  }

  // src/monaco.ts
  const VISUAL2 = 'werk-vim-visual';
  const MARGIN2 = 3;
  const READ_AHEAD = 25;
  const TRIES = 400;
  const frame = () =>
    new Promise(resolve => requestAnimationFrame(() => resolve()));

  const selectionOf = field2 =>
    `${field2.selectionStart} ${field2.selectionEnd} ${field2.selectionDirection}`;

  const kindOf2 = char =>
    /\s/.test(char) ? 'space' : /[\p{L}\p{N}_]/u.test(char) ? 'word' : 'mark';

  function wrapped(line, element2, text) {
    const own = text.trimStart();
    const row = {
      element: element2,
      from: line.text.length,
      indent: text.length - own.length,
      length: own.length,
    };

    return {...line, text: line.text + own, rows: [...line.rows, row]};
  }

  const rowAt = ({rows}, col) =>
    rows.find(row => col >= row.from && col < row.from + row.length) ?? // An empty line.
    rows.find(row => row.length === 0);

  const rangeOf = (places, [from, to], whole) =>
    whole
      ? [
          places.offsetOf({line: from.line, col: 0}),
          places.offsetOf({line: to.line, col: Infinity}),
        ]
      : places.rangeOf(from, to);

  const CodeCursor = class {
    #root;
    #head = {line: 1, col: 0};
    #anchor;
    #selecting;
    #column = 0;
    #seen = /* @__PURE__ */ new Map();
    #block;
    #following;
    /** Goes up with each move, so that reading the file for a search or a copy gives way to it. */
    #moves = 0;
    /** A line known to be in the file: the way there needs no looking out for its end. */
    #sure = 0;
    #lent;
    /** The first and the last line drawn when that was last known. */
    #near = [];
    /** Whether the editor shows line numbers, seen once it did. */
    #numbered = false;
    #observer;
    #host;
    /** Set for good once the mod stops: a scroll under way must draw nothing more. */
    #gone = false;
    constructor(host) {
      this.#host = host;
    }
    get selecting() {
      return this.#selecting;
    }
    /** Takes the editor `root` as the one the keys move in. */
    at(root2) {
      if (root2 === this.#root) return this;
      this.hide();
      this.cancel();
      this.#root = root2;
      this.#seen.clear();
      this.#sure = 0;
      this.#near = [];
      this.#numbered = false;
      this.#lent = void 0;
      const first = this.#lines()[0]?.line ?? 1;
      this.#head = {line: first, col: 0};
      this.#column = 0;

      return this;
    }
    /** The drawn lines, top to bottom, with their numbers. */
    #lines() {
      const root2 = this.#root;
      if (root2 === void 0) return [];
      const numbers = /* @__PURE__ */ new Map();

      for (const row of root2.querySelectorAll('.margin-view-overlays > div')) {
        const number = Number.parseInt(row.textContent ?? '', 10);
        if (number > 0) numbers.set(Number.parseFloat(row.style.top), number);
      }

      const rows = [...root2.querySelectorAll('.view-line')]
        .map(element2 => ({
          element: element2,
          top: Number.parseFloat(element2.style.top),
        }))
        .sort((a, b) => a.top - b.top);

      const height = rows[0]?.element.offsetHeight || 20;
      this.#numbered ||= numbers.size > 0;
      const known = rows.find(each => numbers.has(each.top));
      const base = known
        ? (numbers.get(known.top) ?? 1) - Math.round(known.top / height)
        : 1;

      const lines = [];
      let orphans = [];

      for (const {element: element2, top} of rows) {
        const line = numbers.get(top) ?? base + Math.round(top / height);
        const text = (element2.textContent ?? '').replaceAll('\xA0', ' ');
        const last3 = lines.at(-1);

        if (this.#numbered && !numbers.has(top)) {
          if (last3) lines[lines.length - 1] = wrapped(last3, element2, text);
          else orphans.push({element: element2, text});
          continue;
        }

        const above = this.#within([line - 1], orphans);
        if (above) lines.push(above);
        orphans = [];
        const row = {
          element: element2,
          from: 0,
          indent: 0,
          length: text.length,
        };

        lines.push({line, text, element: element2, rows: [row]});
      }

      const alone =
        lines.length > 0 ? void 0 : this.#within(this.#near, orphans);

      if (alone) lines.push(alone);
      const [first, last2] = [lines[0], lines.at(-1)];
      if (first && last2) this.#near = [first.line, last2.line];

      for (const each of lines) {
        const cut =
          each === lines.at(-1) &&
          this.#seen.get(each.line)?.startsWith(each.text) === true;

        if (!cut) this.#seen.set(each.line, each.text);
      }

      return lines;
    }
    /** Rows without the first of their line, as a part of that one of `lines` which has their text. */
    #within(lines, rows) {
      const [first] = rows;
      const text = rows.map(each => each.text.trimStart()).join('');
      if (first === void 0 || text === '') return void 0;

      for (const line of lines) {
        const whole = this.#seen.get(line) ?? '';
        const from = whole.lastIndexOf(text);
        if (from === -1) continue;
        const before = whole.slice(0, from);
        const none = {line, text: before, element: first.element, rows: []};

        return rows.reduce(
          (to, each) => wrapped(to, each.element, each.text),
          none,
        );
      }

      return void 0;
    }
    #box() {
      return this.#root
        ?.querySelector('.monaco-scrollable-element')
        ?.getBoundingClientRect();
    }
    /** What is drawn of a line from `from` up to `to`, a range for each row. */
    #ranges({rows}, from, to) {
      return rows.flatMap(row => {
        const start2 = Math.max(from - row.from, 0);
        const end = Math.min(to - row.from, row.length);

        return start2 < end
          ? (this.#range(row.element, row.indent + start2, row.indent + end) ??
              [])
          : [];
      });
    }
    #range(element2, col, to) {
      const walker = document.createTreeWalker(element2, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let seen = 0;
      let started = false;

      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const length = node.length;

        if (!started && col < seen + length) {
          range.setStart(node, col - seen);
          started = true;
        }

        if (started && to <= seen + length) {
          range.setEnd(node, to - seen);

          return range;
        }

        if (started) range.setEnd(node, length);
        seen += length;
      }

      return started ? range : void 0;
    }
    show() {
      if (this.#gone || this.#root?.isConnected !== true) return this.hide();

      if (this.#observer === void 0) {
        this.#observer = new MutationObserver(() => this.#draw());
        this.#observer.observe(
          this.#root.querySelector('.monaco-scrollable-element') ?? this.#root,
          {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['style'],
          },
        );
      }

      this.#draw();
    }
    hide() {
      this.#observer?.disconnect();
      this.#observer = void 0;
      this.#block?.remove();
      this.#block = void 0;
      CSS.highlights.delete(VISUAL2);
    }
    /** Presses the editor where the cursor is, which puts its caret there. False when the cursor is out of view. */
    press() {
      const block2 = this.#block;
      if (block2 === void 0 || block2.hidden) return false;
      const box = block2.getBoundingClientRect();
      const init = {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: box.left + 1,
        clientY: box.top + box.height / 2,
        detail: 1,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
      };

      const target = document.elementFromPoint(init.clientX, init.clientY);
      if (target === null || !this.#root?.contains(target)) return false;
      target.dispatchEvent(
        new PointerEvent('pointerdown', {...init, buttons: 1}),
      );

      target.dispatchEvent(new MouseEvent('mousedown', {...init, buttons: 1}));
      target.dispatchEvent(new PointerEvent('pointerup', init));
      target.dispatchEvent(new MouseEvent('mouseup', init));

      return this.#root.contains(document.activeElement);
    }
    dispose() {
      this.#gone = true;
      this.cancel();
      this.hide();
    }
    #draw() {
      if (this.#gone) return;
      const lines = this.#lines();
      const view = this.#box();
      const at = lines.find(each => each.line === this.#head.line);
      let block2 = this.#block;

      if (block2 === void 0) {
        block2 = this.#block = document.createElement('div');
        block2.className = 'vim-mod-block vim-mod-code';
      }

      if (!block2.isConnected) this.#host().append(block2);
      block2.hidden = true;

      if (at !== void 0 && view !== void 0) {
        const text = this.#seen.get(at.line) ?? at.text;
        const col = Math.min(this.#head.col, Math.max(0, text.length - 1));
        const row = rowAt(at, col);
        const [range] = this.#ranges(at, col, col + 1);
        const box = range?.getBoundingClientRect();
        const line = (row ?? at).element.getBoundingClientRect();
        const [left, width] = box?.width
          ? [box.left, box.width]
          : [line.left, 8];

        if (row && line.top >= view.top - 1 && line.bottom <= view.bottom + 1) {
          block2.hidden = false;
          Object.assign(block2.style, {
            left: `${left}px`,
            top: `${line.top}px`,
            width: `${width}px`,
            height: `${line.height}px`,
          });
        }
      }

      this.#paint(lines);
    }
    #ends() {
      const anchor = this.#anchor;
      if (anchor === void 0 || this.#selecting === void 0) return void 0;
      const head = this.#head;
      const forward =
        head.line > anchor.line ||
        (head.line === anchor.line && head.col >= anchor.col);

      return forward ? [anchor, head] : [head, anchor];
    }
    #drawnAt(at) {
      return this.#seen.has(at.line)
        ? columnIn(at, this.#seen.get(at.line))
        : at;
    }
    #paint(lines) {
      const ends = this.#ends();
      if (ends === void 0) return void CSS.highlights.delete(VISUAL2);
      const [from, to] = ends.map(at => this.#drawnAt(at));
      const whole = this.#selecting === 'lines';
      const ranges = lines.flatMap(each => {
        if (each.line < from.line || each.line > to.line) return [];
        const start2 = !whole && each.line === from.line ? from.col : 0;
        const end =
          !whole && each.line === to.line ? to.col + 1 : each.text.length;

        return this.#ranges(each, start2, end);
      });

      CSS.highlights.set(VISUAL2, new Highlight(...ranges));
    }
    /** Scrolls the editor `pixels` down, as a wheel does: Monaco reads the legacy `wheelDeltaY`. */
    #wheel(pixels) {
      const init = {
        deltaY: pixels,
        wheelDeltaY: -pixels * 2.4,
        bubbles: true,
        cancelable: true,
      };

      this.#root
        ?.querySelector('.monaco-scrollable-element')
        ?.dispatchEvent(new WheelEvent('wheel', init));
    }
    /** Scrolls until the line `target` gives is drawn well inside the view, or the file has no more. */
    async #reveal(target) {
      let stuck = 0;
      let before;
      let way = 0;

      for (let tries = 0; tries < TRIES; tries++) {
        const view = this.#box();
        if (view === void 0 || this.#gone || !this.#root?.isConnected) return;
        const line = target();
        if (line < 1) return;
        const sure = line <= this.#sure;
        const inside = this.#lines().flatMap(each => {
          const box = each.rows
            .map(({element: element2}) => element2.getBoundingClientRect())
            .find(
              ({top: top2, bottom}) =>
                top2 >= view.top - 1 && bottom <= view.bottom + 1,
            );

          return box ? [{line: each.line, element: each.element, box}] : [];
        });

        const [first, last2] = [inside[0]?.line ?? 1, inside.at(-1)?.line ?? 1];
        const height = inside[0]?.element.offsetHeight || 20;
        const at = inside.find(each => each.line === line);
        let by = 0;

        if (inside.length === 0)
          by = way || (line > (this.#near[0] ?? Infinity) ? 1 : -1);
        else if (line < first) by = line - first - MARGIN2;
        else if (line > last2) by = line - last2 + MARGIN2;
        else if (at) {
          const above = Math.floor((at.box.top - view.top) / height);
          const below = Math.floor((view.bottom - at.box.bottom) / height);
          if (above < MARGIN2 && first > 1) by = above - MARGIN2;
          else if (below < MARGIN2) by = MARGIN2 - below;
        }

        const tail = this.#lines()
          .at(-1)
          ?.rows.at(-1)
          ?.element.getBoundingClientRect();

        if (by > 0 && tail !== void 0 && tail.bottom < view.bottom - height)
          return;
        if (!sure) by = Math.min(Math.max(1, inside.length - MARGIN2), by);
        if (by * way < 0 && at) return;
        way = Math.sign(by);
        if (inside.length === 0)
          by *= Math.floor(view.height / height) - MARGIN2;
        const top = this.#top();
        stuck = top === before ? stuck + 1 : 0;
        if (by === 0 || stuck > 2) return;
        before = top;
        this.#wheel(by * height);
        await frame();
        if (this.#top() === top) await frame();
      }
    }
    /** Of a line that wraps, brings the row the cursor is on into view. */
    async #revealRow() {
      for (let tries = 0; tries < 20; tries++) {
        const by = this.#beyond();
        if (!by || this.#gone) return;
        const top = this.#top();
        this.#wheel(by);
        await frame();
        if (this.#top() === top) await frame();
        if (this.#top() === top) return;
      }
    }
    /** How far out of view the cursor's row is, in px; `undefined` when none of its line is drawn. */
    #beyond() {
      const view = this.#box();
      const line = this.#lines().find(each => each.line === this.#head.line);
      if (view === void 0 || line === void 0) return void 0;
      const col = this.#col();
      const row = rowAt(line, col);
      const [first, last2] = [line.rows[0], line.rows.at(-1)];

      if (row) {
        const {
          top: top2,
          bottom: bottom2,
          height: height2,
        } = row.element.getBoundingClientRect();

        if (top2 < view.top - 1) return top2 - view.top - height2;

        return bottom2 > view.bottom + 1 ? bottom2 - view.bottom + height2 : 0;
      }

      if (first === void 0 || last2 === void 0) return void 0;
      const up = col < first.from;
      const away = up ? first.from - col : col + 1 - last2.from - last2.length;
      const {top, bottom, height} = (
        up ? first : last2
      ).element.getBoundingClientRect();

      const rows = Math.ceil(
        away / Math.max(1, ...line.rows.map(each => each.length)),
      );

      return up
        ? top - view.top - rows * height
        : bottom - view.bottom + rows * height;
    }
    /** Where the file's beginning is, in px: it changes as the editor has scrolled. */
    #top() {
      return this.#root
        ?.querySelector('.lines-content')
        ?.getBoundingClientRect().top;
    }
    async #go(line, col) {
      this.#moves++;
      if (line > this.#head.line && !this.#seen.has(line))
        line = Math.min(line, this.#readLines()?.lines.length ?? line);
      this.#head = {line: Math.max(1, line), col: Math.max(0, col)};
      this.#draw();
      await (this.#following ??= this.#follow());
    }
    /** One scroll at a time, after the cursor wherever it goes meanwhile: `40j` is 40 moves in one press. */
    async #follow() {
      await Promise.resolve();
      let to;

      do {
        to = this.#head;
        const long =
          (this.#lines().find(each => each.line === to.line)?.rows.length ??
            1) > 1;

        if (!long || this.#beyond() !== 0)
          await this.#reveal(() => this.#head.line);
        await this.#revealRow();
      } while (to !== this.#head && !this.#gone);

      this.#following = void 0;
      this.#sure = 0;
      const lines = this.#lines();
      const last2 = lines.at(-1)?.line;
      if (last2 !== void 0 && this.#head.line > last2)
        this.#head = {...this.#head, line: last2};
      this.#draw();
    }
    /**
     * The file as it is in the editor, edits included; `undefined` when the editor doesn't say. Its own keys select all
     * of it and put the selection back, and its own Copy writes into data made here: the clipboard isn't touched, and
     * nothing of this is drawn, as it's over before the page is. With all of it selected already there is nothing to put
     * back: the editor's undo would take back what the user selected before.
     */
    #read() {
      const input2 = this.#root?.querySelector(
        'textarea, .native-edit-context',
      );

      const back = document.activeElement;
      if (input2 == null || this.#gone) return void 0;
      const mac = /Mac/.test(navigator.platform);
      const event = {bubbles: true, cancelable: true, composed: true};
      const press2 = key =>
        !input2.dispatchEvent(
          new KeyboardEvent('keydown', {
            ...event,
            key,
            code: `Key${key.toUpperCase()}`,
            keyCode: key.toUpperCase().charCodeAt(0),
            metaKey: mac,
            ctrlKey: !mac,
          }),
        );

      const copy = () => {
        const clipboardData = new DataTransfer();
        input2.dispatchEvent(
          new ClipboardEvent('copy', {...event, clipboardData}),
        );

        return {
          text: clipboardData.getData('text/plain'),
          // With nothing selected the editor copies the caret's line, and says so.
          line: /"isFromEmptySelection":(true|false)/.exec(
            clipboardData.getData('vscode-editor-data'),
          )?.[1],
        };
      };

      input2.focus({preventScroll: true});

      try {
        const before = copy();
        if (!press2('a')) return void 0;
        const all2 = copy();
        const had =
          all2.line !== void 0 &&
          all2.line === before.line &&
          all2.text === before.text;

        if (!had) press2('u');
        const text = all2.text.replace(/\r\n?/g, '\n');

        return this.#shows(text) ? text : void 0;
      } finally {
        if (back !== input2) {
          input2.blur();
          if (back instanceof HTMLElement) back.focus({preventScroll: true});
        }
      }
    }
    /** Whether `text` is this file, and not a part of it: the lines drawn, or their beginnings, are where they are in it. */
    #shows(text) {
      const bare = (line = '') => line.replaceAll(/\s/g, '');
      const lines = text.split('\n');
      const seen = this.#lines().filter(({text: own}) => bare(own) !== '');

      return (
        seen.length === 0 ||
        seen.some(each =>
          bare(lines[each.line - 1]).startsWith(bare(each.text)),
        )
      );
    }
    /** `#read`, with every line known from it. */
    #readLines() {
      const text = this.#read();
      if (text === void 0) return void 0;
      const places = placesIn(text);
      this.#seen = new Map(places.lines.map((line, at) => [at + 1, line]));

      return {...places, text};
    }
    /**
     * Shows another mod the file and where the cursor is, in a text field: the page's selection can't be in lines that
     * aren't drawn. Returns what takes the field back and goes where its selection was put; `undefined`: no file to show.
     */
    lend() {
      const places = this.#readLines();
      if (places === void 0) return void 0;
      const field2 = document.createElement('textarea');
      field2.hidden = true;
      field2.dataset.vimFile =
        this.#root?.closest('[data-mode-id]')?.dataset.modeId ?? '';

      field2.value = places.text;
      const ends = this.#ends();
      if (ends === void 0) {
        const at = places.offsetOf({line: this.#head.line, col: this.#col()});
        field2.setSelectionRange(at, at);
      } else
        field2.setSelectionRange(
          ...rangeOf(places, ends, this.#selecting === 'lines'),
          ends[0] === this.#head ? 'backward' : 'forward',
        );
      this.#host().append(field2);
      this.#lent = {field: field2, places, known: selectionOf(field2)};

      return () => {
        field2.remove();
        this.follow();
      };
    }
    /** Goes where the selection of the field lent last was put since. */
    follow() {
      const lent = this.#lent;
      if (lent === void 0 || selectionOf(lent.field) === lent.known) return;
      const {field: field2, places} = lent;
      const {selectionStart, selectionEnd, selectionDirection} = field2;
      lent.known = selectionOf(field2);
      let to = places.placeOf(selectionStart);

      if (selectionStart !== selectionEnd) {
        const last2 = places.placeBefore(selectionEnd);
        const back = selectionDirection === 'backward';
        this.#anchor = back ? last2 : to;
        this.#selecting = 'chars';
        if (!back) to = last2;
      }

      this.#column = to.col;
      this.#sure = places.lines.length;
      void this.#go(to.line, to.col);
    }
    #text(line) {
      const last2 = this.#lines().at(-1);
      const end =
        last2?.rows.at(-1)?.element.getBoundingClientRect().bottom ?? 0;

      if (last2?.line === line && end > (this.#box()?.bottom ?? 0) - 1)
        this.#readLines();

      return this.#seen.get(line) ?? '';
    }
    #col() {
      return Math.min(
        this.#head.col,
        Math.max(0, this.#text(this.#head.line).length - 1),
      );
    }
    chars(way) {
      this.#column = Math.max(0, this.#col() + (way === 'forward' ? 1 : -1));
      const most = Math.max(0, this.#text(this.#head.line).length - 1);
      this.#column = Math.min(this.#column, most);
      void this.#go(this.#head.line, this.#column);
    }
    line(way) {
      void this.#go(
        this.#head.line + (way === 'forward' ? 1 : -1),
        this.#column,
      );
    }
    lineEdge(way) {
      const end = Math.max(0, this.#text(this.#head.line).length - 1);
      this.#column = way === 'forward' ? Number.MAX_SAFE_INTEGER : 0;
      void this.#go(this.#head.line, way === 'forward' ? end : 0);
    }
    /** `w`, `b`, `e`: over the drawn lines, a line's end being a space. */
    #word(motion) {
      this.#lines();
      const step = motion === 'b' ? -1 : 1;
      let {line} = this.#head;
      let col = this.#col();

      const next = () => {
        const text = this.#seen.get(line) ?? '';

        if (step > 0 && col < text.length - 1) col++;
        else if (step < 0 && col > 0) col--;
        else {
          const other = this.#seen.get(line + step);
          if (other === void 0) return false;
          line += step;
          col = step > 0 ? 0 : Math.max(0, other.length - 1);
        }

        return true;
      };

      const kind = () => kindOf2((this.#seen.get(line) ?? '')[col] ?? ' ');

      if (motion === 'w') {
        const from = kind();
        const start2 = line;

        while (next())
          if (kind() !== 'space' && (kind() !== from || line !== start2)) break;
          else if (kind() === 'space') {
            while (next() && kind() === 'space');
            break;
          }
      } else {
        while (next() && kind() === 'space');
        const word = kind();

        for (;;) {
          const [atLine, atCol] = [line, col];
          if (!next()) break;

          if (kind() !== word || line !== atLine) {
            [line, col] = [atLine, atCol];
            break;
          }
        }
      }

      this.#column = col;
      void this.#go(line, col);
    }
    wordNext() {
      this.#word('w');
    }
    wordBack() {
      this.#word('b');
    }
    wordEnd() {
      this.#word('e');
    }
    /** `( )` and `{ }`: to the next or previous empty line. */
    part(way) {
      const step = way === 'forward' ? 1 : -1;
      this.#lines();
      let line = this.#head.line;

      for (let next = line + step; this.#seen.has(next); next += step) {
        line = next;
        if (this.#seen.get(next)?.trim() === '') break;
      }

      void this.#go(line, 0);
    }
    /** Goes there at once; where the editor doesn't say how long the file is, once it was scrolled to its end. */
    edge(which) {
      this.#column = 0;
      if (which === 'first') return void this.#go(1, 0);
      const end = this.#readLines()?.lines.length;

      if (end !== void 0) {
        this.#sure = end;

        return void this.#go(end, 0);
      }

      return (async () => {
        this.#wheel(1e7);
        await frame();
        await frame();
        const lines = this.#lines();
        const height = lines[0]?.element.offsetHeight || 20;
        this.#wheel(-((this.#box()?.height ?? 0) - height * (MARGIN2 + 1)));
        await frame();
        await frame();
        await this.#go(this.#lines().at(-1)?.line ?? 1, 0);
      })();
    }
    scroll(by) {
      const view = this.#box();
      if (view === void 0) return;
      const height = this.#lines()[0]?.element.offsetHeight || 20;
      const lines = Math.round(by(view.height) / height);
      void this.#go(this.#head.line + lines, this.#column);
    }
    select(kind) {
      if (this.#selecting === kind) return this.cancel();
      this.#anchor ??= {line: this.#head.line, col: this.#col()};
      this.#selecting = kind;
      this.#draw();
    }
    cancel() {
      this.#anchor = void 0;
      this.#selecting = void 0;
      CSS.highlights.delete(VISUAL2);
    }
    swap() {
      const anchor = this.#anchor;
      if (anchor === void 0) return;
      this.#anchor = this.#head;
      void this.#go(anchor.line, anchor.col);
    }
    /** Reads the lines from `from` to `to` into `#seen`, scrolling through them. False when a move came between. */
    async #gather(from, to) {
      const moves = this.#moves;

      for (let line = from; line <= to; line++) {
        for (const ahead of [READ_AHEAD, 0]) {
          if (this.#seen.has(line)) break;
          const next = Math.min(line + ahead, to);
          await this.#reveal(() => (moves === this.#moves ? next : 0));
          if (moves !== this.#moves) return false;
          this.#lines();
        }
      }

      return true;
    }
    /** The selection, empty in normal mode and when a move came between: never a part of it. */
    async #selected() {
      const ends = this.#ends();
      if (ends === void 0) return '';
      const [from, to] = ends;
      const whole = this.#selecting === 'lines';
      const back = this.#head.line;
      const file = this.#read();

      if (file !== void 0) {
        const text = file.slice(...rangeOf(placesIn(file), ends, whole));

        return whole
          ? `${text}
`
          : text;
      }

      await this.#following;
      if (!(await this.#gather(from.line, to.line))) return '';
      await this.#reveal(() => back);
      const lines = [];
      const [first, last2] = [this.#drawnAt(from), this.#drawnAt(to)];

      for (let line = from.line; line <= to.line; line++) {
        const text = this.#seen.get(line);
        if (text === void 0) return '';
        const start2 = !whole && line === from.line ? first.col : 0;
        const end = !whole && line === to.line ? last2.col + 1 : text.length;
        lines.push(text.slice(start2, end));
      }

      return lines.join('\n') + (whole ? '\n' : '');
    }
    async copy() {
      const text = await this.#selected();

      return text !== '' && toClipboard(text);
    }
    async copyLine() {
      const line = this.#read()?.split('\n')[this.#head.line - 1];

      return toClipboard(`${line ?? this.#text(this.#head.line)}
`);
    }
    text() {
      return this.#selected();
    }
    /** Moves to the next place `query` is, reading the whole file the first time. A move meanwhile ends it. */
    async search(query, way, fromHere) {
      await this.#following;
      const moves = this.#moves;
      const read = this.#readLines();
      let end = read?.lines.length ?? 0;
      if (!read)
        for (const line of this.#seen.keys()) end = Math.max(end, line);

      for (let tries = 0; !read && tries < TRIES; tries++) {
        await this.#reveal(() => (moves === this.#moves ? Infinity : 0));
        if (moves !== this.#moves) return true;
        this.#lines();
        let now = end;
        while (this.#seen.has(now + 1)) now++;
        if (now === end) break;
        end = now;
      }

      if (!(await this.#gather(1, end))) return true;
      const found = [];

      for (let line = 1; line <= end; line++) {
        const text = folded(this.#seen.get(line) ?? '', query);
        for (
          let col = text.indexOf(query);
          col !== -1;
          col = text.indexOf(query, col + query.length)
        )
          found.push({line, col});
      }

      const head = this.#head;
      const after = each =>
        each.line > head.line ||
        (each.line === head.line &&
          (fromHere ? each.col >= head.col : each.col > head.col));

      const before = each =>
        each.line < head.line ||
        (each.line === head.line && each.col < head.col);

      const next =
        way === 'forward'
          ? (found.find(after) ?? found[0])
          : (found.findLast(before) ?? found.at(-1));

      if (next === void 0) {
        await this.#go(head.line, head.col);

        return false;
      }

      this.#column = next.col;
      if (read) this.#sure = end;
      await this.#go(next.line, next.col);

      return true;
    }
  };

  // src/engine.ts
  const IDLE = {
    mode: 'normal',
    pending: '',
    hints: [],
    links: [],
    searching: false,
    note: '',
  };

  const STAY_NORMAL_MS = 1500;
  const NOTE_MS = 1600;
  const SENT_MS = 500;
  const WAITS =
    /^(cursor|visual|copy|scroll|search\.(next|previous)$|werk:mod:)/;

  const LEAVES = /^werk:(next-tab|prev-tab|next-needy)$/;
  const COPIES = /^(copy|visual\.copy$|werk:mod:)/;
  const ESCAPE_MS = 200;
  const LINE_PX = 60;
  const SETTLE_MS = [100, 300, 1e3];
  const EARLIER_MS = 700;
  const TRIES2 = 4;
  const isOwn = action => Object.hasOwn(ACTIONS, action);

  function startVim(host) {
    const textCursor = new TextCursor(textRegion);
    const codeCursor = new CodeCursor(() => host.root());
    const stop3 = new AbortController();
    const timers = /* @__PURE__ */ new Set();
    let state = IDLE;
    let typed = '';
    let count;
    let stayNormalUntil = 0;
    let resting = true;
    let wasIn = 'page';
    let spaced = false;
    let pointing = false;
    let tabbedAt = -1e3;
    let escapedAt = -1e3;
    let escapeFrom = -1e3;
    let noteTimer;
    let looking = null;
    let query = '';
    let walking = 0;
    let held;
    let stopped = false;

    const setState = next => {
      if (stopped) return;
      const differs = Object.keys(next).some(key => state[key] !== next[key]);

      if (!differs) return;
      state = {...state, ...next};
      host.changed(state);
    };

    const later = (run2, ms) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        run2();
      }, ms);

      timers.add(timer);
    };

    const wait = ms => new Promise(done => later(done, ms));

    const frames = async n => {
      for (let i = 0; i < n; i++)
        await new Promise(done => requestAnimationFrame(() => done()));
    };

    const note = text => {
      if (noteTimer !== void 0) clearTimeout(noteTimer);
      setState({note: text});
      noteTimer = setTimeout(() => setState({note: ''}), NOTE_MS);
    };

    const code = () => {
      const root2 = codeRegion();

      return root2 === null ? null : codeCursor.at(root2);
    };

    const cursor = () => code() ?? textCursor;
    const selecting = () =>
      textCursor.selecting !== void 0 || codeCursor.selecting !== void 0;

    const contextsNow = at => contextsAt(at, selecting());

    const endRun = () => {
      typed = '';
      count = void 0;
      setState({pending: '', hints: IDLE.hints});
    };

    const hintsAt = (contexts, keys) =>
      hintsAfter(host.config().keymaps, host.config().groups, contexts, keys);

    const sync = () => {
      if (stopped) return;
      const at = focused();
      if (state.searching) return;
      const mode = modeAt(at, selecting());
      setState({mode});
      if (pointing) return;

      if (mode !== 'insert' && !inRail(at) && choices() === null) {
        const inCode = code();

        if (inCode) {
          textCursor.hide();
          inCode.show();
        } else {
          codeCursor.hide();
          textCursor.show();
        }
      } else {
        textCursor.hide();
        codeCursor.hide();
      }
    };

    const settle = () => {
      for (const ms of SETTLE_MS) later(sync, ms);
    };

    const toNormal = () => {
      textCursor.cancel();
      codeCursor.cancel();
      const at = focused();
      const open = overlay();
      if (open !== void 0 && isTyping(at) && open.contains(at)) focusOn(open);
      else focusPane();
      sync();
    };

    const writeAt = editor => {
      if (code()?.press()) return;
      const point = textCursor.point;
      editor.focus();
      if (point && editor.contains(point.node))
        getSelection()?.collapse(point.node, point.offset);
    };

    const toInsert = () => {
      stayNormalUntil = 0;
      const here = inRail(focused()) ? null : field();
      if (isEditor(here)) writeAt(here);
      else if (!host.focusComposer()) field()?.focus();
      else if (!isTyping(focused())) composer()?.focus();

      return isTyping(focused());
    };

    const openSession = row => {
      stayNormalUntil = performance.now() + STAY_NORMAL_MS;
      row.click();
      later(toNormal, 0);
      settle();
    };

    const stepSession = step => {
      const rows = sessionRows();
      const at = rows.findIndex(isActiveRow);
      const row = at === -1 ? rows.at(step === 1 ? 0 : -1) : rows[at + step];
      if (row === void 0) return false;
      openSession(row);

      return true;
    };

    const toRail = () => {
      const land = () => {
        const rows = railRows();
        textCursor.hide();
        codeCursor.hide();
        (rows.find(isActiveRow) ?? rows[0])?.focus();
        sync();

        return rows.length > 0;
      };

      if (land()) return true;
      if (!host.run('sidebar').ok) return false;
      later(land, 250);

      return true;
    };

    const toArea = direction => {
      const area = neighbour(direction);
      if (area === void 0) return false;
      textCursor.cancel();
      codeCursor.cancel();
      enterArea(area);

      return true;
    };

    const moveRow = to => {
      const rows = railRows();
      const at = rows.findIndex(row => row.contains(focused()));
      const next =
        to === 'first'
          ? 0
          : to === 'last'
            ? rows.length - 1
            : Math.max(0, Math.min(rows.length - 1, at + to));

      rows[next]?.focus();
      rows[next]?.scrollIntoView({block: 'nearest'});

      return rows.length > 0;
    };

    const scroll = by => {
      if (overlay() === void 0 && (code() || textRegion())) {
        cursor().scroll(by);

        return true;
      }

      const root2 = choices() ?? pane();
      const scroller = root2 === null ? null : scrollerIn(root2);
      scroller?.scrollBy({top: by(scroller.clientHeight)});

      return scroller !== null;
    };

    const firstTurn = region =>
      Number(region.querySelector('[data-turn]')?.dataset.turn ?? 0);

    const drawEarlier = async region => {
      const scroller = scrollerOf(region);
      if (scroller === null) return;
      const run2 = walking;
      let tries = 0;

      while (
        !stopped &&
        run2 === walking &&
        region.isConnected &&
        firstTurn(region) > 0 &&
        tries < TRIES2
      ) {
        const before = firstTurn(region);
        note(`Loading earlier turns\u2026 ${before} to go`);
        scroller.scrollTop = scroller.clientHeight * 2;
        await frames(2);
        scroller.scrollTop = 0;
        const until = performance.now() + EARLIER_MS;
        while (firstTurn(region) === before && performance.now() < until)
          await wait(16);
        tries = firstTurn(region) === before ? tries + 1 : 0;
      }

      setState({note: ''});
    };

    const toEdge = which => () => {
      const going = code() ? code()?.edge(which) : toEnd(which);
      if (going) void holdKeys(going);

      return true;
    };

    const toComposer = async () => {
      for (let left = tabCount(); composer() === null && left > 0; left--) {
        if (!host.run('next-tab').ok) return false;
        await frames(2);
      }

      return composer() !== null;
    };

    const tooFar = () => {
      if (code() || !textCursor.hasHoles()) return false;
      note('Too far apart: the app hasn\u2019t drawn all of it. Select less');

      return true;
    };

    const quote = async () => {
      if (tooFar()) return;
      const text = (await cursor().text()).replace(/^(\s*\n)+/, '').trimEnd();
      if (text === '') return note('Nothing selected');
      textCursor.cancel();
      codeCursor.cancel();
      if (!(await toComposer())) return note('No message box here');
      stayNormalUntil = 0;
      const lines = text.split('\n').map(line => `> ${line}`.trimEnd());
      const written2 = composer()?.textContent?.trim() ?? '';
      host.focusComposer();
      composer()?.focus();
      if (
        !host.insert(`${written2 ? '\n\n' : ''}${lines.join('\n')}

`)
      )
        note("Couldn't quote into the message box");
      sync();
    };

    const copy = async line => {
      if (!line && tooFar()) return;
      const at = cursor();
      const done = await (line ? at.copyLine() : at.copy());
      at.cancel();
      note(done ? 'Copied' : "Couldn't copy");
      sync();
    };

    const searchPreview = typedSoFar => {
      const region = looking?.text;
      paintMatches(
        region ? matchesIn(region, typedSoFar).map(each => each.range) : [],
      );
    };

    const find = async (way, fromHere = false) => {
      if (query === '') return note('Search with / first');
      const inCode = code();

      if (inCode) {
        note(`Searching\u2026 /${query}`);
        if (!(await inCode.search(query, way, fromHere)))
          note(`Not found: ${query}`);
        else note(`/${query}`);

        return sync();
      }

      const region = textRegion();
      if (region === null) return note('Nothing to search here');
      const run2 = ++walking;
      const scroller = scrollerOf(region);
      const before = scroller?.scrollTop ?? 0;
      const head = textCursor.point;
      const at = document.createRange();
      if (head) at.setStart(head.node, head.offset);
      const side = range =>
        range.compareBoundaryPoints(Range.START_TO_START, at);

      const onSide = range => {
        if (!head) return true;
        if (way === 'backward') return side(range) < 0;

        return side(range) > (fromHere ? -1 : 0);
      };

      const pick = found => (way === 'forward' ? found[0] : found.at(-1));

      const land = next => {
        paintMatches(matchesIn(region, query).map(each => each.range));
        textCursor.goTo(next.node, next.offset);
        sync();
        note(`/${query}`);
      };

      const turns = () => [...region.querySelectorAll(':scope [data-turn]')];

      if (turns().length === 0) {
        const found = matchesIn(region, query);
        const next =
          pick(found.filter(each => onSide(each.range))) ?? pick(found);

        return next ? land(next) : note(`Not found: ${query}`);
      }

      const step = way === 'forward' ? 1 : -1;
      const from = turns().findIndex(each => head && each.contains(head.node));
      let index =
        from === -1 ? (way === 'forward' ? 0 : turns().length - 1) : from;

      let wrapped2 = false;
      let first = from !== -1;

      while (run2 === walking && !stopped) {
        let turn = turns()[index];

        if (turn === void 0) {
          if (way === 'backward' && firstTurn(region) > 0) {
            const left = turns().length;
            await drawEarlier(region);
            index = turns().length - left - 1;
            continue;
          }

          if (wrapped2) break;
          wrapped2 = true;
          if (way === 'forward') await drawEarlier(region);
          index = way === 'forward' ? 0 : turns().length - 1;
          continue;
        }

        if (!turn.textContent) {
          note(`Searching\u2026 /${query}`);
          turn.scrollIntoView({block: 'center'});
          const until = performance.now() + 200;

          while (!turn.textContent && performance.now() < until) {
            await wait(16);
            turn = turns()[index] ?? turn;
          }
        }

        const found = matchesIn(turn, query);
        const next = pick(
          first ? found.filter(each => onSide(each.range)) : found,
        );

        first = false;
        if (next !== void 0) return land(next);
        index += step;
      }

      if (run2 !== walking || stopped) return;
      if (scroller) scroller.scrollTop = before;
      note(`Not found: ${query}`);
      sync();
    };

    const toEnd = which => {
      const region = textRegion();
      if (region === null) return void 0;
      const run2 = walking;
      const over = () => stopped || run2 !== walking || textRegion() !== region;
      const turns = [...region.querySelectorAll('[data-turn]')];
      const turn = which === 'first' ? turns[0] : turns.at(-1);
      const isDrawn =
        turn === void 0 ||
        (Boolean(turn.textContent) &&
          (which === 'last' || firstTurn(region) === 0));

      if (isDrawn) textCursor.edge(which);

      const settled = async () => {
        if (which === 'first' && !isDrawn) await drawEarlier(region);
        const scroller = scrollerOf(region);

        for (let i = 0; i < 2 && scroller && !over(); i++) {
          scroller.scrollTop = which === 'first' ? 0 : scroller.scrollHeight;
          await wait(50);
        }

        if (over()) return;
        if (!isDrawn) textCursor.edge(which);
        sync();
      };

      const going = settled();

      return isDrawn ? void 0 : going;
    };

    const holdKeys = async going => {
      if (held) return;
      const keys = [];
      held = keys;
      await going;
      if (held !== keys) return;
      held = void 0;

      while (keys.length > 0 && !stopped) {
        if (held) return void held.push(...keys);
        const event = keys.shift();
        if (isTyping(focused()) && event.key.length === 1 && !event.ctrlKey)
          document.execCommand('insertText', false, event.key);
        else pressed(event);
      }
    };

    const cannotWait = (waiting, token) => {
      const {keymaps} = host.config();
      const contexts = contextsNow(focused());
      let before = '';
      let copies = false;
      const tokens = [...waiting.map(tokenOf), token];

      for (const [index, each] of tokens.entries()) {
        const keys = before === '' ? (each ?? '') : `${before} ${each}`;
        const match = matchKeys(keymaps, contexts, keys);
        const last2 = index === tokens.length - 1;

        if (match.kind === 'pending') before = keys;
        else if (
          last2 &&
          match.kind === 'run' &&
          !WAITS.test(match.action) &&
          !(copies && LEAVES.test(match.action))
        ) {
          typed = before;
          const own2 = before === '' ? 0 : before.split(' ').length;
          if (waiting.length > own2)
            later(() => note('Not all done: the text was still loading'), 0);

          return true;
        } else {
          before = '';
          if (match.kind === 'run' && COPIES.test(match.action)) copies = true;
        }
      }

      return false;
    };

    const openSearch = () => {
      looking = {text: textRegion(), code: codeRegion(), back: focused()};
      if (looking.text === null && looking.code === null) return false;
      setState({searching: true});

      return true;
    };

    const searchDone = typedQuery => {
      const back = looking?.back;
      setState({searching: false});
      if (back instanceof HTMLElement && back.isConnected) focusOn(back);

      if (typedQuery === null || typedQuery === '') {
        paintMatches([]);
        sync();
      } else {
        query = typedQuery;
        void find('forward', true);
      }

      looking = null;
    };

    const arrow = key => {
      const rows = fileRows();
      const at = rows.indexOf(focused());

      if (at !== -1) {
        const row = rows[at];
        const open = row.getAttribute('aria-expanded');
        const to = {
          ArrowDown: at + 1,
          ArrowUp: at - 1,
          Home: 0,
          End: rows.length - 1,
          ArrowLeft: at,
          ArrowRight: at,
        }[key];

        if (key === 'ArrowRight' && open === 'false') row.click();
        else if (key === 'ArrowLeft' && open === 'true') row.click();
        else rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus();

        return true;
      }

      focused()?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          code: key,
          bubbles: true,
          cancelable: true,
        }),
      );

      return true;
    };

    const stepControl = by => {
      const root2 = choices();
      if (root2 === null) return false;
      const all2 = controlsIn(root2);
      const at = all2.indexOf(focused());
      const to =
        by === 'first'
          ? 0
          : by === 'last'
            ? all2.length - 1
            : at === -1
              ? 0
              : Math.max(0, Math.min(all2.length - 1, at + by));

      all2[to]?.focus();
      all2[to]?.scrollIntoView({block: 'nearest'});

      return all2.length > 0;
    };

    const did = run2 => () => {
      void run2();

      return true;
    };

    const times = run2 => n => {
      for (let i = 0; i < n; i++) run2();

      return true;
    };

    const own = {
      'mode.normal': did(toNormal),
      'mode.insert': toInsert,
      'list.down': times(() => arrow('ArrowDown')),
      'list.up': times(() => arrow('ArrowUp')),
      'list.in': () => arrow('ArrowRight'),
      'list.out': () => arrow('ArrowLeft'),
      'list.open': did(() => focused()?.click()),
      'list.first': () => arrow('Home'),
      'list.last': () => arrow('End'),
      'control.next': n => stepControl(n),
      'control.previous': n => stepControl(-n),
      'control.left': () => stepControl(-1),
      'control.right': () => stepControl(1),
      'control.first': () => stepControl('first'),
      'control.last': () => stepControl('last'),
      'control.pick': () => {
        const at = focused();
        if (at === null || inApproval(at)) return false;
        press(at);

        return true;
      },
      'control.press': () => {
        const at = focused();
        if (at === null || inApproval(at) || (isPicked(at) && isOn(at)))
          return false;
        press(at);
        later(sync, SENT_MS);

        return true;
      },
      'control.write': () => {
        const root2 = choices();
        const input2 =
          root2 === null ? void 0 : controlsIn(root2).find(isTyping);

        input2?.focus();

        return input2 !== void 0;
      },
      'pane.left': () => toArea('left') || (!inRail(focused()) && toRail()),
      'pane.right': () => toArea('right'),
      'pane.up': () => toArea('up'),
      'pane.down': () =>
        toArea('down') ||
        (!inRail(focused()) && composer() !== null && toInsert()),
      'session.previous': () => stepSession(-1),
      'session.next': () => stepSession(1),
      'rail.focus': toRail,
      'rail.down': n => moveRow(n),
      'rail.up': n => moveRow(-n),
      'rail.first': () => moveRow('first'),
      'rail.last': () => moveRow('last'),
      'rail.open': () => {
        const row = focused();
        if (row instanceof HTMLElement) openSession(row);

        return true;
      },
      'cursor.left': times(() => cursor().chars('backward')),
      'cursor.right': times(() => cursor().chars('forward')),
      'cursor.down': times(() => cursor().line('forward')),
      'cursor.up': times(() => cursor().line('backward')),
      'cursor.wordNext': times(() => cursor().wordNext()),
      'cursor.wordBack': times(() => cursor().wordBack()),
      'cursor.wordEnd': times(() => cursor().wordEnd()),
      'cursor.lineStart': did(() => cursor().lineEdge('backward')),
      'cursor.lineEnd': did(() => cursor().lineEdge('forward')),
      'cursor.blockNext': times(() => {
        const at = code();
        if (at) at.part('forward');
        else textCursor.part('forward', 'block');
      }),
      'cursor.blockBack': times(() => {
        const at = code();
        if (at) at.part('backward');
        else textCursor.part('backward', 'block');
      }),
      'cursor.messageNext': times(() => {
        const at = code();
        if (at) at.part('forward');
        else textCursor.part('forward', 'message');
      }),
      'cursor.messageBack': times(() => {
        const at = code();
        if (at) at.part('backward');
        else textCursor.part('backward', 'message');
      }),
      'cursor.top': toEdge('first'),
      'cursor.bottom': toEdge('last'),
      'cursor.press': () => {
        const target = code() ? void 0 : textCursor.pressable();
        if (target === void 0) return false;
        if (inApproval(target)) note('Approvals are yours to press');
        else press(target);

        return true;
      },
      'scroll.down': n => scroll(() => LINE_PX * n),
      'scroll.up': n => scroll(() => -LINE_PX * n),
      'scroll.halfDown': () => scroll(height => height / 2),
      'scroll.halfUp': () => scroll(height => -height / 2),
      'scroll.pageDown': () => scroll(height => height - LINE_PX),
      'scroll.pageUp': () => scroll(height => LINE_PX - height),
      'visual.chars': did(() => cursor().select('chars')),
      'visual.lines': did(() => cursor().select('lines')),
      'visual.swap': did(() => cursor().swap()),
      'visual.cancel': did(() => cursor().cancel()),
      'visual.copy': did(() => copy(false)),
      'visual.quote': did(quote),
      'copy.line': did(() => copy(true)),
      'hints.show': () => {
        const links = linkHints();
        typed = '';
        setState({links});

        return links.length > 0;
      },
      'help.show': did(() =>
        setState({hints: hintsAt(contextsNow(focused()), '')}),
      ),
      'search.open': openSearch,
      'search.next': times(() => void find('forward')),
      'search.previous': times(() => void find('backward')),
      'palette.open': () => {
        const mac = /Mac/.test(navigator.platform);
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'k',
            code: 'KeyK',
            metaKey: mac,
            ctrlKey: !mac,
            bubbles: true,
            cancelable: true,
          }),
        );

        return true;
      },
    };

    const leaveControl = () => {
      if (choices() === null && isControl(focused())) focusPane();
    };

    const runMods = (id, n) => {
      const {dataset} = document.documentElement;
      const back = contextsNow(focused()).includes('text')
        ? cursor().lend()
        : void 0;

      const at = focused();
      dataset.vimCount = String(n);

      try {
        return host.run(id);
      } finally {
        delete dataset.vimCount;
        if (back?.() && focused() === at) leaveControl();
      }
    };

    const run = (action, label, n) => {
      if (isOwn(action)) {
        if (!own[action](n)) note(`Not here: ${label || action}`);
      } else {
        let reason = '';

        for (const part of action.split('|')) {
          const id = part.slice('werk:'.length);
          if (/^(next-tab|prev-tab|next-needy)$/.test(id))
            stayNormalUntil = performance.now() + STAY_NORMAL_MS;
          const result = id.startsWith('mod:') ? runMods(id, n) : host.run(id);

          if (result.ok) {
            reason = '';
            break;
          }

          reason = result.reason;
        }

        if (reason) note(reason);
        settle();
      }

      if (/^(cursor|visual|search)\.(?!press|open)/.test(action))
        leaveControl();
      sync();
    };

    const take = event => event.preventDefault();

    const readLink = (event, token) => {
      take(event);
      typed += token.toLowerCase();
      const links = state.links.filter(({label}) => label.startsWith(typed));
      const only =
        links.length === 1 && links[0]?.label === typed ? links[0] : void 0;

      if (only === void 0 && links.length > 0 && token.length === 1) {
        setState({links, pending: typed});

        return;
      }

      setState({links: IDLE.links});
      endRun();
      if (only === void 0) return;
      if (only.element.isConnected && !inApproval(only.element))
        press(only.element);
      settle();
    };

    const escapes = (event, token) => {
      const {insertEscape} = host.config();
      if (insertEscape === null) return false;
      const [first, second] = insertEscape;
      const quick = performance.now() - escapeFrom <= ESCAPE_MS;
      escapeFrom = 0;

      if (token === second && quick) {
        take(event);
        document.execCommand('delete');
        toNormal();

        return true;
      }

      if (token === first && !event.repeat) escapeFrom = performance.now();

      return false;
    };

    const pressed = event => {
      if (!event.isTrusted || state.searching) return;
      pointing = false;
      const at = focused();
      if (!isTyping(at) && overlay() === void 0) resting = true;
      const token = tokenOf(event);

      if (held && token !== null && contextsNow(at).includes('text')) {
        if (token === 'Esc') {
          take(event);
          held.length = 0;
        } else if (cannotWait(held, token)) {
          held = void 0;
        } else {
          take(event);

          return void held.push(event);
        }
      }

      if (token === null) {
        if (event.metaKey && event.key !== 'Meta') {
          walking++;
          if (held) held.length = 0;
          stayNormalUntil = 0;
          setState({links: IDLE.links});
          endRun();
          settle();
        }

        return;
      }

      walking++;
      if (event.key === 'Tab') tabbedAt = performance.now();
      if (event.key === 'Escape') escapedAt = performance.now();
      if (contextsNow(at).length === 0) return;
      if (state.links.length > 0) return readLink(event, token);
      const contexts = contextsNow(at);
      const typing = isTyping(at);
      if (isComposer(at) && typed === '' && escapes(event, token)) return;

      if (token === 'Esc') {
        if (typed !== '' || count !== void 0 || state.hints.length > 0) {
          take(event);
          endRun();

          return;
        }

        if (!typing) paintMatches([]);

        if (
          typing &&
          contexts[0] === 'insert' &&
          (!isComposer(at) || suggesting(at))
        ) {
          later(() => {
            if (!event.defaultPrevented && focused() === at) toNormal();
          }, 0);

          return;
        }
      }

      if (token === 'Enter' && typed === '' && isControl(at) && !isPicked(at)) {
        later(sync, SENT_MS);

        return;
      }

      if (event.repeat && typed !== '') return take(event);

      if (contexts.includes('normal') && typed === '') {
        const next = countWith(count, token);

        if (next !== void 0) {
          take(event);
          count = next;
          setState({pending: String(next), hints: IDLE.hints});

          return;
        }
      }

      const keys = typed === '' ? token : `${typed} ${token}`;
      const match = matchKeys(host.config().keymaps, contexts, keys);

      if (match.kind === 'pending') {
        take(event);
        spaced ||= token === 'SPC';
        typed = keys;
        setState({
          pending: `${count ?? ''}${keys}`,
          hints: hintsAt(contexts, keys),
        });

        return;
      }

      const under = typed !== '' || count !== void 0;
      const n = count ?? 1;
      endRun();

      if (match.kind === 'none') {
        if (under) take(event);

        return;
      }

      take(event);
      if (event.repeat && !repeats(match.action)) return;
      spaced ||= token === 'SPC';
      run(match.action, match.label, n);
    };

    const on = {capture: true, signal: stop3.signal};
    const release = host.capture(event => {
      pressed(event);

      return event.defaultPrevented;
    });

    window.addEventListener(
      'keyup',
      event => {
        if (event.key !== ' ' || !spaced) return;
        spaced = false;
        take(event);
        event.stopImmediatePropagation();
      },
      on,
    );

    window.addEventListener(
      'focusin',
      () => {
        if (state.searching) return;
        endRun();
        const at = focused();
        const inOverlay = overlay()?.contains(at) === true;
        const cameOut = wasIn === 'overlay' && !inOverlay;
        wasIn = inOverlay ? 'overlay' : 'page';

        if (
          !pointing &&
          inApproval(at) &&
          isControl(at) &&
          performance.now() - tabbedAt > 500
        )
          later(() => {
            if (focused() === at) toNormal();
          }, 0);
        else if (
          !pointing &&
          ((isComposer(at) && performance.now() < stayNormalUntil) ||
            (cameOut &&
              resting &&
              isTyping(at) &&
              (isComposer(at) || performance.now() - escapedAt < SENT_MS)))
        )
          later(toNormal, 0);
        else {
          if (!inOverlay) resting = !isTyping(at);
          sync();
        }
      },
      on,
    );

    window.addEventListener('focus', () => textCursor.focusing(), on);
    window.addEventListener('focusout', () => later(sync, 0), on);
    document.addEventListener(
      'vim-follow',
      () => {
        const inCode = code();
        const at = focused();
        if (inCode) inCode.follow();
        else if (!isTyping(at) || textRegion()?.contains(at))
          textCursor.follow();
        leaveControl();
        sync();
      },
      on,
    );

    document.addEventListener(
      'vim-note',
      event => {
        const {detail} = event;
        if (typeof detail === 'string' && detail !== '') note(detail);
      },
      on,
    );

    window.addEventListener(
      'pointerdown',
      event => {
        if (!event.isTrusted) return;
        pointing = true;
        walking++;
        if (held) held.length = 0;
        stayNormalUntil = 0;
        wasIn = 'page';
        setState({links: IDLE.links});
        endRun();
      },
      on,
    );

    window.addEventListener(
      'pointerup',
      event => {
        if (!event.isTrusted) return;
        pointing = false;
        later(() => {
          if (!isTyping(focused()) && !isEditor(focused())) textCursor.adopt();
          sync();
        }, 0);

        settle();
      },
      on,
    );

    window.addEventListener(
      'pointercancel',
      () => {
        pointing = false;
      },
      on,
    );

    host.changed(state);
    sync();

    return {
      sync,
      searchPreview,
      searchDone,
      stop() {
        stopped = true;
        release();
        stop3.abort();
        for (const timer of timers) clearTimeout(timer);
        if (noteTimer !== void 0) clearTimeout(noteTimer);
        textCursor.cancel();
        textCursor.hide();
        codeCursor.dispose();
        paintMatches([]);
        unmark();
      },
    };
  }

  // src/style.ts
  const CSS_TEXT = `
.vim-mod-block{position:absolute;top:0;left:0;z-index:1;pointer-events:none;background:color-mix(in srgb, var(--color-ink) 45%, transparent);border-radius:1px}
.vim-mod-block[hidden]{display:none}
.vim-mod-code{position:fixed;top:auto;left:auto}
[data-nav-region=transcript] ::selection{background-color:color-mix(in srgb, var(--color-info-ink) 35%, transparent)}
::highlight(werk-vim-visual){background-color:color-mix(in srgb, var(--color-info-ink) 35%, transparent)}
::highlight(werk-vim-search){background-color:color-mix(in srgb, var(--color-warning-ink) 35%, transparent)}
.vim-mod-ui{font:11px/16px var(--font-sans);color:var(--color-ink)}
.vim-mod-bar{position:fixed;right:10px;bottom:6px;display:flex;gap:6px;align-items:center;max-width:70vw;white-space:nowrap}
.vim-mod-bar span{padding:1px 7px;border-radius:var(--radius-xs);border:1px solid var(--color-hairline);background:var(--color-surface);overflow:hidden;text-overflow:ellipsis}
.vim-mod-bar .vim-mod-mode{font:600 10px/16px var(--font-mono);letter-spacing:.06em;text-transform:uppercase}
.vim-mod-bar .vim-mod-insert{background:var(--color-success-soft);color:var(--color-success-ink)}
.vim-mod-bar .vim-mod-visual{background:var(--color-warning-soft);color:var(--color-warning-ink)}
.vim-mod-bar .vim-mod-pending{font-family:var(--font-mono)}
.vim-mod-bar .vim-mod-problem{color:var(--color-error-ink)}
.vim-mod-menu{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);display:grid;grid-template-columns:repeat(3,minmax(150px,auto));gap:4px 28px;margin:0;padding:12px 18px;max-height:60vh;overflow:hidden;list-style:none;font-size:13px;line-height:20px;background:var(--color-surface);border:1px solid var(--color-hairline-strong);border-radius:var(--radius-card);box-shadow:var(--shadow-sm);white-space:nowrap}
.vim-mod-menu kbd{display:inline-block;min-width:44px;margin-right:8px;font-family:var(--font-mono);color:var(--color-info-ink)}
.vim-mod-link{position:fixed;padding:0 4px;font:700 11px/15px var(--font-mono);text-transform:uppercase;color:var(--color-surface);background:var(--color-ink);border-radius:var(--radius-xs);box-shadow:var(--shadow-sm)}
.vim-mod-search{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);width:min(420px,70vw);padding:7px 12px;pointer-events:auto;font:13px/20px var(--font-mono);color:var(--color-ink);background:var(--color-surface);border:1px solid var(--color-hairline-strong);border-radius:var(--radius-control);box-shadow:var(--shadow-sm);outline:none}
`;

  // src/main.ts
  const BUILT_IN = 'data-vim-navigation';
  const BUILT_IN_SAYS =
    'Vim mod is off: Werk\u2019s own Vim-style navigation is on (Settings \u2192 Editor).';

  const element = (tag, className, text = '') =>
    Object.assign(document.createElement(tag), {className, textContent: text});

  const plugins = () =>
    [...document.querySelectorAll('body > [data-werk-mod][data-vim-keys]')]
      .map(({dataset}) => ({
        id: dataset.werkMod ?? '',
        keys: dataset.vimKeys ?? '',
      }))
      .sort((a, b) => a.id.localeCompare(b.id));

  let plugged = plugins();

  function readConfig() {
    const {raw, problems} = settingsOf(key => werk.settings.get(key));
    const read = configOf(raw, /Mac/.test(navigator.platform), plugged);

    return {...read, problems: [...problems, ...read.problems]};
  }

  let config = readConfig();
  let last;
  werk.ui.style(CSS_TEXT);
  const ui = element('div', 'vim-mod-ui');
  const bar = element('div', 'vim-mod-bar');
  const layer = element('div', 'vim-mod-layer');
  let engine;
  let notice;
  let input;

  const root = () => {
    const at = werk.ui.root();
    if (ui.parentElement !== at) at.append(ui);

    return at;
  };

  function say(text) {
    root();
    const label = element('span', 'vim-mod-note', text);
    layer.replaceChildren();
    bar.replaceChildren(label);
    clearTimeout(notice);
    notice = setTimeout(() => label.remove(), 6e3);
  }

  function searchField() {
    const field2 = element('input', 'vim-mod-search');
    field2.type = 'text';
    field2.placeholder = 'Search';
    field2.setAttribute('aria-label', 'Vim search');
    field2.spellcheck = false;
    field2.addEventListener('input', () => engine?.searchPreview(field2.value));
    field2.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      event.preventDefault();
      const typed = event.key === 'Enter' ? field2.value : null;
      input = void 0;
      field2.remove();
      engine?.searchDone(typed);
    });

    field2.addEventListener('blur', () => {
      if (input !== field2) return;
      input = void 0;
      field2.remove();
      engine?.searchDone(null);
    });

    return field2;
  }

  function draw(state) {
    last = state;
    root();
    const {mode, pending, note, hints, links, searching} = state;
    const parts = [];
    if (note) parts.push(element('span', 'vim-mod-note', note));
    if (pending) parts.push(element('span', 'vim-mod-pending', pending));
    const label = element('span', `vim-mod-mode vim-mod-${mode}`, mode);
    label.setAttribute('role', 'status');
    parts.push(label);

    if (config.problems.length > 0) {
      const wrong = element('span', 'vim-mod-problem', config.problems[0]);
      parts.unshift(wrong);
    }

    bar.replaceChildren(...parts);
    const over = [];

    if (hints.length > 0) {
      const list = element('ul', 'vim-mod-menu');

      for (const {key, label: name, action} of hints) {
        const row = element('li', '');
        row.append(
          element('kbd', '', key),
          element('span', '', action === void 0 ? `+${name}` : name || action),
        );

        list.append(row);
      }

      over.push(list);
    }

    for (const {label: keys, left, top} of links) {
      const tag = element('span', 'vim-mod-link', keys);
      tag.style.left = `${left}px`;
      tag.style.top = `${top}px`;
      over.push(tag);
    }

    layer.replaceChildren(...over);

    if (searching && input === void 0) {
      input = searchField();
      ui.append(input);
      input.focus();
    }
  }

  function start() {
    if (engine) return;
    clearTimeout(notice);
    ui.append(layer, bar);
    engine = startVim({
      config: () => config,
      capture: handler => werk.keys.capture(handler),
      run: id => werk.commands.run(id),
      insert: text => werk.composer.insert(text),
      focusComposer: () => werk.focus.set('composer'),
      root,
      changed: draw,
    });
  }

  function stop2() {
    engine?.stop();
    engine = void 0;
    input?.remove();
    input = void 0;
    layer.replaceChildren();
    bar.replaceChildren();
  }

  function apply() {
    root();
    const builtIn = document.documentElement.hasAttribute(BUILT_IN);
    const wanted = werk.storage.get('off') !== true && !builtIn;
    if (wanted) return start();
    stop2();
    ui.append(layer, bar);
    if (builtIn) say(BUILT_IN_SAYS);
  }

  const watcher = new MutationObserver(apply);
  watcher.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [BUILT_IN],
  });

  const reread = () => {
    config = readConfig();
    if (engine && last) draw(last);
  };

  werk.settings.onChange(reread);
  const watching = new MutationObserver(() => {
    const now = plugins();
    if (JSON.stringify(now) === JSON.stringify(plugged)) return;
    plugged = now;
    reread();
  });

  watching.observe(document.body, {childList: true});
  werk.onStop(() => watching.disconnect());
  werk.commands.register({
    id: 'toggle',
    title: 'Vim: turn keys on or off',
    keywords: 'vim mod keyboard normal mode',
    run: () => {
      werk.storage.set('off', werk.storage.get('off') !== true);
      apply();
      if (werk.storage.get('off') === true) say('Vim keys are off');
    },
  });

  werk.onStop(() => {
    watcher.disconnect();
    clearTimeout(notice);
    stop2();
    ui.remove();
  });

  apply();
})();
