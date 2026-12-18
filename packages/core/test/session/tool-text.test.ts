import assert from 'node:assert/strict';
import test from 'node:test';

import {ToolTextGuard} from '../../src/control/loop/tool-text.ts';

// Every two-chunk partition (including inside surrogate pairs), plus a stream
// of individual UTF-16 units, must make the same decision as a single delta.
function checkChunks(text: string, expected = text) {
  function check(chunks: string[]) {
    const guard = new ToolTextGuard();
    const visible =
      chunks.map(chunk => guard.push(chunk)).join('') + guard.finish();

    assert.equal(visible, expected, JSON.stringify(chunks));
    assert.equal(guard.leaked, expected !== text);
  }

  for (let i = 0; i <= text.length; i++)
    check([text.slice(0, i), text.slice(i)]);
  check(text.split(''));
}

test('chunking cannot expose a leaked header, stray token or trailing payload', () => {
  const prefix = 'Here is the comparison:\n\n';

  for (const leak of [
    '까ണ്ട to=functions.show_view commentary  เว็บพนันjson spec?',
    'Qqqfunction to=functions.show_view:commentary éasáin   simplejson {}',
    'to=functions.run_script commentary',
    'to=functions.echo commentary ' + 'x'.repeat(200) + 'commentary',
    '   ' +
      '𐐀'.repeat(32) +
      '    to=functions.' +
      'x'.repeat(64) +
      '    commentary',
    '  to=functions.some-tool:commentary {}',
    '𐐀 to=functions.echo commentary {}',
    'to=functions.echo commentary\r\n{}',
  ]) {
    checkChunks(prefix + leak, prefix);
    checkChunks(leak, '');
  }
});

test('chunking leaves prose, near misses and code examples untouched', () => {
  const header = 'to=functions.echo commentary';
  for (const ordinary of [
    '안녕하세요 👋\nമലയാളം ไทย\nQqqfunction',
    'The model printed ' + header + ' here.',
    '`' + header + '`',
    '```text\n' + header + ' {}\n```\nDone.',
    '~~~\n' + header + '\n~~~',
    'to=functions.echo',
    header + '2',
    'word '.repeat(60) + header,
  ])
    checkChunks(ordinary);
});
