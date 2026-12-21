// The fake model server over real HTTP: scripted text and tool turns, expect mismatch, running out, errors,
// background JSON from fake-small, and the control endpoints.
import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';

import {createFakeModel} from '../fake-model/server.mjs';

let server;
let base;

before(async () => {
  server = createFakeModel();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const post = (path, body) =>
  fetch(base + path, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify(body),
  });

async function load(turns) {
  await post('/__fake/reset', {});
  const res = await post('/__fake/script', {script: {turns}});
  assert.equal(res.status, 200);
}

const ask = (text, extra = {}) =>
  post('/v1/chat/completions', {
    model: 'fake-main',
    stream: false,
    messages: [{role: 'user', content: text}],
    ...extra,
  });

test('plays a text turn, then says it ran out', async () => {
  await load([{say: 'Hello from the fake model.'}]);

  const first = await (await ask('hi')).json();
  assert.equal(first.choices[0].message.content, 'Hello from the fake model.');

  const second = await (await ask('again')).json();
  assert.match(second.choices[0].message.content, /no scripted turn left/);
});

test('plays a tool-call turn', async () => {
  await load([
    {tools: [{name: 'write_file', args: {path: 'a.txt', content: 'x'}}]},
  ]);

  const body = await (
    await ask('write it', {
      tools: [{type: 'function', function: {name: 'write_file'}}],
    })
  ).json();

  const choice = body.choices[0];

  assert.equal(choice.finish_reason, 'tool_calls');
  assert.equal(choice.message.tool_calls[0].function.name, 'write_file');
  assert.deepEqual(
    JSON.parse(choice.message.tool_calls[0].function.arguments),
    {
      path: 'a.txt',
      content: 'x',
    },
  );
});

test('flags an expect mismatch instead of playing the turn', async () => {
  await load([{expect: 'hello', say: 'should not be said'}]);

  const body = await (await ask('goodbye')).json();
  assert.doesNotMatch(body.choices[0].message.content, /should not be said/);
});

test('advertises extra models on /models when configured', async () => {
  const extra = createFakeModel({models: ['vertex/claude-opus-5-5']});
  await new Promise(r => extra.listen(0, '127.0.0.1', r));

  try {
    const res = await fetch(
      `http://127.0.0.1:${extra.address().port}/openai/v1/models`,
    );

    const body = await res.json();
    const ids = body.data.map(m => m.id);
    assert.ok(ids.includes('fake-main'));
    assert.ok(ids.includes('fake-small'));
    assert.ok(ids.includes('vertex/claude-opus-5-5'));
  } finally {
    extra.close();
  }
});

test('returns scripted HTTP errors', async () => {
  await load([{error: {status: 500, message: 'fake upstream failure'}}]);

  const res = await ask('hi');
  assert.equal(res.status, 500);
});

test('streams text as SSE chunks ending in [DONE]', async () => {
  await load([{say: 'A streamed answer of some length.'}]);

  const res = await ask('hi', {stream: true});
  const text = await res.text();

  assert.match(text, /^data: /m);
  assert.match(text, /data: \[DONE\]/);
});

test('fake-small answers JSON requests with the background object without using a turn', async () => {
  await load([{say: 'main turn'}]);

  const res = await post('/v1/chat/completions', {
    model: 'fake-small',
    stream: false,
    response_format: {type: 'json_object'},
    messages: [{role: 'user', content: 'title this'}],
  });

  const parsed = JSON.parse((await res.json()).choices[0].message.content);

  assert.equal(parsed.title, 'Fake title');

  const state = await (await fetch(`${base}/__fake/state`)).json();
  assert.equal(state.remaining, 1);
});

test('rejects an invalid script', async () => {
  const res = await post('/__fake/script', {script: {turns: [{nope: true}]}});
  assert.equal(res.status, 400);
});
