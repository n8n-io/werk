import assert from 'node:assert/strict';
import {appendFileSync, mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {FeedReader} from '../src/feed.ts';
import {Live} from '../src/live.ts';

const line = (e: object) => JSON.stringify(e) + '\n';
const temp = () => mkdtempSync(join(tmpdir(), 'feed-'));

test('a tool call is one entry that grows, and messages split around it', async () => {
  const file = join(temp(), 'stream.jsonl');
  const reader = new FeedReader(file);
  assert.deepEqual((await reader.read()).items, []);

  writeFileSync(
    file,
    line({type: 'assistant.delta', text: 'Look'}) +
      line({type: 'assistant.delta', text: 'ing.'}) +
      line({type: 'tool.started', callId: 'a', tool: 'run_script', at: 1}) +
      line({
        type: 'tool.started',
        callId: 'a',
        tool: 'run_script',
        at: 2,
        input: {title: 'Read the code'},
      }),
  );

  const first = (await reader.read()).items;
  assert.deepEqual(
    first.map(i => [i.kind, i.text, i.state]),
    [
      ['message', 'Looking.', undefined],
      ['tool', 'Read the code', 'running'],
    ],
  );

  const output = line({type: 'tool.output', callId: 'a', chunk: 'héllo'});
  appendFileSync(file, output.slice(0, 30));
  assert.deepEqual((await reader.read()).items, []);
  appendFileSync(
    file,
    output.slice(30) +
      line({
        type: 'tool.finished',
        callId: 'a',
        ok: false,
        scriptSteps: [{tool: 'read_file', subject: 'x.ts', status: 'error'}],
      }) +
      line({type: 'assistant.delta', text: 'Done.'}),
  );

  const [tool, said, ...none] = (await reader.read()).items;
  assert.equal(none.length, 0);
  assert.equal(tool!.state, 'failed');
  assert.equal(tool!.output, 'héllo');
  assert.deepEqual(tool!.steps, ['read_file x.ts (error)']);
  assert.equal(said!.text, 'Done.');

  // A run that reuses the label starts the file over.
  writeFileSync(file, line({type: 'assistant.delta', text: 'New'}));
  const again = await reader.read();
  assert.equal(again.reset, true);
  assert.deepEqual(
    again.items.map(i => i.text),
    ['New'],
  );
});

test('an open page is sent runs and feed entries as they change', async () => {
  const root = temp();
  const dir = join(root, 'r', 'attempts', 'x.1');
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'stream.jsonl'),
    line({type: 'assistant.delta', text: 'One'}),
  );

  let runs = [{label: 'r', done: 0}];
  const live = new Live(root, () => runs);
  const server = createServer((req, res) =>
    live.connect(req, res, {run: 'r', name: 'x.1'}),
  );

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address() as AddressInfo;
  const page = new AbortController();

  try {
    const res = await fetch('http://127.0.0.1:' + port, {signal: page.signal});
    const body = res.body!.getReader();
    let got = '';

    const until = async (text: string) => {
      while (!got.includes(text)) {
        const {value, done} = await body.read();
        assert.equal(done, false, 'ended before ' + text);
        got += Buffer.from(value!).toString('utf8');
      }
    };

    await until('event: runs\ndata: [{"label":"r","done":0}]');
    await until('event: feed\n');
    await until('"text":"One"');
    runs = [{label: 'r', done: 1}];
    appendFileSync(
      join(dir, 'stream.jsonl'),
      line({type: 'assistant.delta', text: ' two'}),
    );

    await until('event: run\ndata: {"label":"r","done":1}');
    await until('"text":"One two"');
  } finally {
    page.abort();
    live.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
