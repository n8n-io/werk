import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test, type TestContext} from 'node:test';

import {readTerminalAppearance} from '../src/main/terminal-appearance.ts';
import {trimTerminalGutter} from '../src/renderer/src/features/terminal/terminal-interaction.ts';
import {TERMINAL_THEMES} from '../src/shared/terminal-themes.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'loop-terminal-'));
  t.after(() => rmSync(home, {recursive: true, force: true}));

  return {
    write(name: string, text: string) {
      const path = join(home, name);
      mkdirSync(dirname(path), {recursive: true});
      writeFileSync(path, text);

      return path;
    },
    read(env: NodeJS.ProcessEnv = {}, platform: NodeJS.Platform = 'linux') {
      return readTerminalAppearance(
        home,
        {LOCALAPPDATA: home, ...env},
        platform,
      );
    },
  };
}

test('prefer the launch terminal and keep the other profiles separate', async t => {
  const {write, read} = fixture(t);
  assert.equal(await read(), null);
  write('.config/ghostty/config', 'font-size = 15');
  write(
    '.config/kitty/kitty.conf',
    [
      'font_family family="Test Mono" style=Medium',
      'font_size 17',
      'cursor_shape beam',
      'include current-theme.conf',
      'color4 #abc123',
      'shell ignored',
    ].join('\n'),
  );

  write(
    '.config/kitty/current-theme.conf',
    'color4 #000000\ncolor9 #ffeeaa\nbackground #123456',
  );

  assert.deepEqual(await read(), {source: 'Ghostty', fontSize: 15});
  assert.deepEqual(await read({TERM: 'xterm-kitty'}), {
    source: 'kitty',
    fontFamily: 'Test Mono',
    fontSize: 17,
    cursorStyle: 'bar',
    colors: {blue: '#abc123', brightRed: '#ffeeaa', background: '#123456'},
  });
});

test('read Alacritty colors and spacing and skip an invalid profile', async t => {
  const {write, read} = fixture(t);
  write('.config/ghostty/config', 'scrollback-limit = 9000');
  write(
    '.config/alacritty/alacritty.toml',
    [
      'font.normal.family = "Fira Code"',
      'font.size = 13.5',
      'colors.primary.background = "#302040"',
      'colors.bright.cyan = "0xaabbcc"',
      'window.padding = { x = 5, y = 8 }',
      'cursor.style.shape = "Underline"',
    ].join('\n'),
  );

  assert.deepEqual(await read(), {
    source: 'Alacritty',
    fontFamily: 'Fira Code',
    fontSize: 13.5,
    paddingX: 5,
    paddingY: 8,
    colors: {background: '#302040', brightCyan: '#aabbcc'},
    cursorStyle: 'underline',
  });

  write('.config/alacritty/alacritty.toml', '[broken');
  assert.deepEqual(await read({TERM_PROGRAM: 'Alacritty'}), {
    source: 'Ghostty',
  });
});

test('use literal WezTerm settings and a known palette', async t => {
  const {write, read} = fixture(t);
  write(
    '.wezterm.lua',
    [
      '-- config.font_size = 8',
      'config.font = wezterm.font("My Font")',
      'config.font_size = 16',
      'config.line_height = 1.25',
      'config.color_scheme = "Catppuccin Mocha"',
      'error("Do not evaluate this file")',
    ].join('\n'),
  );

  assert.deepEqual(await read(), {
    source: 'WezTerm',
    fontFamily: 'My Font',
    fontSize: 16,
    lineHeight: 1.25,
    colors: TERMINAL_THEMES['Catppuccin Mocha'],
  });
});

test('use the selected Windows Terminal profile and inherit the default font face', async t => {
  const {write, read} = fixture(t);
  write(
    'Microsoft/Windows Terminal/settings.json',
    '// user settings\n' +
      JSON.stringify({
        defaultProfile: 'favorite',
        profiles: {
          defaults: {font: {face: 'Cascadia Mono', size: 14}},
          list: [
            {guid: 'other', font: {size: 11}},
            {
              guid: 'favorite',
              font: {size: 18},
              colorScheme: 'Custom',
              cursorShape: 'bar',
              commandline: 'ignored',
            },
          ],
        },
        schemes: [
          {
            name: 'Custom',
            brightGreen: '#00fc00',
            background: '#123456',
            cursorColor: '#eeeeee',
          },
        ],
      }),
  );

  assert.deepEqual(await read({WT_SESSION: '1'}, 'win32'), {
    source: 'Windows Terminal',
    fontFamily: 'Cascadia Mono',
    fontSize: 18,
    cursorStyle: 'bar',
    colors: {brightGreen: '#00fc00', background: '#123456', cursor: '#eeeeee'},
  });
});

test(
  'read the default or active iTerm2 profile from a binary plist',
  {skip: process.platform !== 'darwin'},
  async t => {
    const {write, read} = fixture(t);
    const path = write(
      'Library/Preferences/com.googlecode.iterm2.plist',
      JSON.stringify({
        'Default Bookmark Guid': 'preferred',
        'New Bookmarks': [
          {Guid: 'other', Name: 'Other', 'Normal Font': 'Monaco 12'},
          {
            Guid: 'preferred',
            Name: 'Main',
            'Normal Font': 'Menlo-Regular 16',
            'Cursor Type': 1,
            'Blinking Cursor': false,
            'Ansi 4 Color': {
              'Red Component': 0.5,
              'Green Component': 0.22,
              'Blue Component': 0.41,
            },
            Command: 'ignored',
          },
        ],
      }),
    );

    execFileSync('/usr/bin/plutil', ['-convert', 'binary1', path]);
    assert.deepEqual(await read({}, 'darwin'), {
      source: 'iTerm2',
      fontSize: 16,
      fontFamily: 'Menlo',
      cursorStyle: 'bar',
      cursorBlink: false,
      colors: {blue: '#803869'},
    });

    write('.config/ghostty/config', 'font-size = 15');
    assert.deepEqual(
      await read({TERM_PROGRAM: 'iTerm.app', ITERM_PROFILE: 'Other'}, 'darwin'),
      {
        source: 'iTerm2',
        fontSize: 12,
        fontFamily: 'Monaco',
      },
    );
  },
);

test('all palettes have a full set of terminal colors', () => {
  for (const palette of Object.values(TERMINAL_THEMES)) {
    assert.equal(Object.keys(palette).length, 22);
    for (const color of Object.values(palette))
      assert.match(color, /^#[a-f0-9]{6}$/i);
  }
});

test('trim only common leading spaces on multiline copies', () => {
  assert.equal(trimTerminalGutter('   a\r\n     b\r\n'), 'a\r\n  b\r\n');
  assert.equal(trimTerminalGutter('   a'), '   a');
  assert.equal(trimTerminalGutter('   a\n  b\nc'), '   a\n  b\nc');
});
