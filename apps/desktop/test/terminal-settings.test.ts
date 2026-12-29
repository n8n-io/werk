import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  createFileLinkProvider,
  findFileLinks,
} from '../src/renderer/src/features/terminal/terminal-links.ts';
import {
  formatCwdHint,
  parseOsc52,
  parseOsc7Cwd,
} from '../src/renderer/src/features/terminal/terminal-osc.ts';
import {
  NERD_FONT_FALLBACK,
  normalizeTerminalSettings,
  resolveTerminalFontFamily,
} from '../src/renderer/src/lib/terminal-settings.ts';

test('resolveTerminalFontFamily inserts bundled Nerd Font fallback before monospace', () => {
  const fallback = 'ui-monospace, monospace';

  assert.equal(
    resolveTerminalFontFamily('', fallback),
    `ui-monospace, ${NERD_FONT_FALLBACK}, monospace`,
  );

  assert.equal(
    resolveTerminalFontFamily('   ', fallback),
    `ui-monospace, ${NERD_FONT_FALLBACK}, monospace`,
  );

  assert.equal(
    resolveTerminalFontFamily('Menlo', fallback),
    `"Menlo", ui-monospace, ${NERD_FONT_FALLBACK}, monospace`,
  );

  assert.equal(
    resolveTerminalFontFamily("O'Reilly Mono", fallback),
    `"O'Reilly Mono", ui-monospace, ${NERD_FONT_FALLBACK}, monospace`,
  );

  assert.equal(
    resolveTerminalFontFamily('Back\\Slash "Pro"', fallback),
    `"Back\\\\Slash \\"Pro\\"", ui-monospace, ${NERD_FONT_FALLBACK}, monospace`,
  );
});

test('resolveTerminalFontFamily passes through quoted values, lists, and avoids duplicating Nerd Font fallback', () => {
  const fallback = 'ui-monospace, monospace';

  assert.equal(
    resolveTerminalFontFamily('"JetBrains Mono"', fallback),
    `"JetBrains Mono", ui-monospace, ${NERD_FONT_FALLBACK}, monospace`,
  );

  assert.equal(
    resolveTerminalFontFamily("'Fira Code'", fallback),
    `'Fira Code', ui-monospace, ${NERD_FONT_FALLBACK}, monospace`,
  );

  assert.equal(
    resolveTerminalFontFamily('MesloLGS NF, Menlo', fallback),
    `MesloLGS NF, Menlo, ui-monospace, ${NERD_FONT_FALLBACK}, monospace`,
  );

  assert.equal(
    resolveTerminalFontFamily('Symbols Nerd Font Mono', fallback),
    '"Symbols Nerd Font Mono", ui-monospace, monospace',
  );

  assert.equal(
    resolveTerminalFontFamily('Menlo', 'ui-monospace'),
    `"Menlo", ui-monospace, ${NERD_FONT_FALLBACK}`,
  );
});

test('normalizeTerminalSettings trims fontFamily and handles ligatures', () => {
  assert.equal(
    normalizeTerminalSettings({fontFamily: '  Menlo  '}).fontFamily,
    'Menlo',
  );

  assert.equal(normalizeTerminalSettings({fontFamily: '   '}).fontFamily, '');
  assert.equal(normalizeTerminalSettings({}).ligatures, true);
  assert.equal(normalizeTerminalSettings({ligatures: false}).ligatures, false);
});

test('findFileLinks extracts file paths with optional line/col and skips URLs', () => {
  assert.deepEqual(
    findFileLinks(
      'Error at apps/desktop/src/app.tsx:42:10 and ./foo/bar.ts(12,4).',
    ),
    [
      {
        start: 9,
        end: 39,
        text: 'apps/desktop/src/app.tsx:42:10',
        path: 'apps/desktop/src/app.tsx',
        line: 42,
        column: 10,
      },
      {
        start: 44,
        end: 62,
        text: './foo/bar.ts(12,4)',
        path: './foo/bar.ts',
        line: 12,
        column: 4,
      },
    ],
  );

  assert.deepEqual(
    findFileLinks('See https://example.com/foo/bar.ts and node/v22.1.0'),
    [],
  );

  assert.deepEqual(findFileLinks('  /Users/me/project/index.mjs:7,'), [
    {
      start: 2,
      end: 31,
      text: '/Users/me/project/index.mjs:7',
      path: '/Users/me/project/index.mjs',
      line: 7,
    },
  ]);
});

test('createFileLinkProvider passes both path and parsed line number on Cmd/Ctrl+click', () => {
  const opened: Array<{path: string; line: number | undefined}> = [];
  const fakeTerminal = {
    buffer: {
      active: {
        getLine: () => ({
          translateToString: () => '  src/long-module.ts:150:4',
        }),
      },
    },
  } as unknown as Parameters<typeof createFileLinkProvider>[0];

  const provider = createFileLinkProvider(fakeTerminal, true, (path, line) => {
    opened.push({path, line});
  });

  provider.provideLinks(1, links => {
    assert.equal(links?.length, 1);
    links![0]!.activate(
      {metaKey: true, ctrlKey: false} as MouseEvent,
      links![0]!.text,
    );
  });

  assert.deepEqual(opened, [{path: 'src/long-module.ts', line: 150}]);
});

test('parseOsc52 decodes UTF-8 writes and rejects queries', () => {
  assert.equal(parseOsc52('c;aGVsbG8gd29ybGQ='), 'hello world');
  assert.equal(parseOsc52('c;?'), null);
  assert.equal(parseOsc52('invalid'), null);
});

test('parseOsc7Cwd and formatCwdHint parse file URIs cleanly', () => {
  assert.equal(
    parseOsc7Cwd('file://localhost/Users/riqwan/Projects/rokura/'),
    '/Users/riqwan/Projects/rokura',
  );

  assert.equal(
    parseOsc7Cwd('file://host/Users/me/My%20Project'),
    '/Users/me/My Project',
  );

  assert.equal(parseOsc7Cwd('https://example.com/foo'), null);
  assert.equal(formatCwdHint('/Users/riqwan/Projects/rokura'), 'rokura');
  assert.equal(formatCwdHint('/'), '/');
});
