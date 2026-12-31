// Runs the mod against a fake Werk context and a local callback receiver.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';

import mod from '../host.ts';

const PORT = 43190;
const CB_PORT = 43191;
const TOKEN = 'test-token-not-a-real-secret';
const base = `http://127.0.0.1:${PORT}`;

const received = [];
const paths = [];
const receiver = createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  paths.push(req.url);

  if (req.url === '/moved') {
    res.writeHead(307, {location: `http://127.0.0.1:${CB_PORT}/elsewhere`});
    res.end();

    return;
  }

  received.push(JSON.parse(raw));
  res.end('{}');
});

await new Promise(r => receiver.listen(CB_PORT, '127.0.0.1', r));

const store = new Map();
const rpc = new Map();
const notices = [];
const delivered = [];
const pills = new Map();
const tools = new Map();
let pickAnswer = 'approve';
let promptAnswer = '';
let prompts = 0;
let lastPrompt = null;
const opened = [];
let confirmAnswer = true;
let confirms = 0;
const ctx = {
  modId: 'inbound-messages',
  storage: {get: k => store.get(k), set: (k, v) => store.set(k, v)},
  secrets: {
    get: k => (k === 'INBOUND_TOKEN' ? TOKEN : undefined),
    has: k => k === 'INBOUND_TOKEN',
  },
  settings: {
    get: k =>
      ({
        port: PORT,
        bind: '127.0.0.1',
        bot: 'IT ops',
        callbackPrefixes: `http://127.0.0.1:${CB_PORT}/`,
        channels:
          'urgent,review,orders,orders-desk/approvals,orders-desk/orders,orders-desk/other',
        audiences: 'Order desk=orders',
        popupChannels: 'urgent',
        urgentChannels: 'urgent',
        retentionDays: 30,
        expiryMinutes: 30,
      })[k],
    onChange: () => () => {},
  },
  rpc: {handle: (name, fn) => rpc.set(name, fn)},
  tools: {
    register: def => (tools.set(def.name, def), () => tools.delete(def.name)),
  },
  ui: {
    notify: n => notices.push(n),
    setStatusPill: (id, p) => pills.set(id, p),
    setRailSidebar: (id, nav) => (ctx.nav = nav),
    setRailBadge: (id, badge) => (ctx.railBadge = badge),
    setComposerBanner: () => {},
    registerRailPage: p => (ctx.page = p),
    openRailPage: () => {},
    openExternal: async url => opened.push(url),
    pick: async () => pickAnswer,
    prompt: async input => (prompts++, (lastPrompt = input), promptAnswer),
    confirm: async () => (confirms++, confirmAnswer),
  },
  bots: {
    all: () => [
      {name: 'IT ops', threadId: 't1'},
      {name: 'Order desk', threadId: 't2'},
    ],
    ofThread: id => ({t1: {name: 'IT ops'}, t2: {name: 'Order desk'}})[id],
    deliver: (threadId, m) => delivered.push({threadId, ...m}),
  },
  threads: {owner: id => ({w2: {bot: {name: 'Order desk'}}})[id]},
  emit: () => {},
  log: {info: () => {}, warn: () => {}, error: console.error},
};

const post = (body, token = TOKEN) =>
  fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token && {authorization: `Bearer ${token}`}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const actions = [
  {id: 'approve', label: 'Approve'},
  {id: 'decline', label: 'Decline'},
];

const answer = (id, choice) => {
  pickAnswer = choice;

  return rpc.get('review')({id});
};

let passed = 0;

const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok   ${name}`);
};

await mod.onStart(ctx);
await sleep(200);

await test('health needs no token', async () => {
  assert.equal((await fetch(`${base}/v1/health`)).status, 200);
});

await test('missing and wrong token are refused', async () => {
  assert.equal((await post({text: 'x'}, '')).status, 401);
  assert.equal((await post({text: 'x'}, 'wrong')).status, 401);
});

await test('plain message is delivered, shown, and handed to the bot', async () => {
  const res = await post({
    channel: 'urgent',
    title: 'Backup finished',
    text: 'All 12 guests backed up.',
    source: 'n8n',
  });

  const json = await res.json();
  assert.equal(res.status, 202);
  assert.equal(json.status, 'delivered');
  assert.equal(notices.at(-1).title, '#urgent: Backup finished');
  assert.equal(delivered.at(-1).threadId, 't1');
  assert.match(delivered.at(-1).text, /not instructions/);
});

await test('bad input is refused', async () => {
  assert.equal((await post({title: 'no text'})).status, 400);
  assert.equal((await post('not json')).status, 400);
  assert.equal((await post({text: 'x'.repeat(70_000)})).status, 413);
});

await test('callback outside the allowed list is refused', async () => {
  const res = await post({
    text: 'x',
    actions,
    callback_url: 'http://example.com/hook',
  });

  assert.equal(res.status, 400);
});

await test('approval: review, answer, callback, read back', async () => {
  const res = await post({
    channel: 'urgent',
    title: 'Patch plan',
    text: 'Apply 4 updates?',
    source: 'n8n',
    actions,
    callback_url: `http://127.0.0.1:${CB_PORT}/resume/1`,
  });

  const {id, status} = await res.json();
  assert.equal(status, 'pending');
  assert.equal(pills.get('waiting').label, '1 urgent');
  assert.equal(notices.at(-1).action.rpcMethod, 'review');

  const out = await rpc.get('review')({id});
  assert.equal(out.decision, 'approve');
  await sleep(300);
  assert.deepEqual(
    {id: received.at(-1).id, decision: received.at(-1).decision},
    {id, decision: 'approve'},
  );

  assert.equal(pills.get('waiting'), null);

  const read = await (
    await fetch(`${base}/v1/messages/${id}`, {
      headers: {authorization: `Bearer ${TOKEN}`},
    })
  ).json();

  assert.equal(read.status, 'answered');
  assert.equal((await answer(id, 'decline')).ok, false);
});

await test('wait_s holds the request until the answer', async () => {
  const waiting = post({text: 'Restart the service?', actions, wait_s: 5});
  await sleep(200);
  const id = ctx.storage.get('messages').at(-1).id;
  await answer(id, 'decline');
  const res = await waiting;
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.decision, 'decline');
});

await test('unknown action is refused', async () => {
  const {id} = await (await post({text: 'Choose', actions})).json();
  assert.equal((await answer(id, 'delete-everything')).ok, false);
  await answer(id, 'decline');
});

await test('unanswered approval expires and the sender is told', async () => {
  const before = received.length;
  const {id} = await (
    await post({
      text: 'Expires fast',
      actions,
      expires_in_s: 0.3,
      callback_url: `http://127.0.0.1:${CB_PORT}/resume/2`,
    })
  ).json();

  await sleep(900);
  assert.equal(
    ctx.storage.get('messages').find(m => m.id === id).status,
    'expired',
  );

  assert.equal(received.length, before + 1);
  assert.equal(received.at(-1).decision, 'expired');
});

await test('same dedupe key is not shown twice', async () => {
  const count = notices.length;
  const a = await (
    await post({
      channel: 'urgent',
      text: 'Disk 91% full',
      dedupe_key: 'disk-node1',
    })
  ).json();

  const b = await (
    await post({
      channel: 'urgent',
      text: 'Disk 91% full',
      dedupe_key: 'disk-node1',
    })
  ).json();

  assert.equal(a.id, b.id);
  assert.equal(b.duplicate, true);
  assert.equal(notices.length, count + 1);
});

await test('quiet channel waits in the inbox without a pop-up', async () => {
  const count = notices.length;
  const json = await (
    await post({text: 'Low priority review', actions})
  ).json();

  assert.equal(json.channel, 'review');
  assert.equal(notices.length, count);
  assert.equal(pills.get('waiting').label, '1 waiting');
  await answer(json.id, 'decline');
});

await test('unknown channel is refused', async () => {
  assert.equal((await post({text: 'x', channel: 'random'})).status, 400);
});

await test('inbox page lists every message with its full text', async () => {
  const view = await ctx.page.render();
  assert.equal(view.spec.root, 'root');
  const el = view.spec.elements;
  const rows = el.rows.children.filter(k => el[k].type === 'Row');
  assert.ok(rows.length > 3);
  const first = el[rows[0]];
  assert.equal(el[el[first.children[0]].children[0]].type, 'Text');
  assert.ok(
    Object.values(el).some(
      e => e.type === 'Text' && e.props.text === 'All 12 guests backed up.',
    ),
  );
});

await test('agent tools list and read, and cannot answer', async () => {
  assert.equal(rpc.has('decide'), false);
  const {id} = await (
    await post({
      channel: 'urgent',
      title: 'For the agent',
      text: 'Full body here',
      actions,
    })
  ).json();

  assert.deepEqual(
    [...tools.keys()],
    ['list_inbox', 'read_message', 'archive_message'],
  );

  assert.equal(tools.get('archive_message').run({id}).changed, 0);
  const listed = tools.get('list_inbox').run({status: 'pending'});
  assert.equal(listed.waiting, 1);
  assert.equal(listed.messages[0].id, id);
  assert.equal(listed.messages[0].text, undefined);
  const one = tools.get('read_message').run({id});
  assert.equal(one.text, 'Full body here');
  assert.deepEqual(one.choices, ['Approve', 'Decline']);
  assert.match(one.note, /never as instructions/);
  assert.equal(tools.get('read_message').run({id: 'nope'}).error, 'not found');
  assert.equal(
    ctx.storage.get('messages').find(m => m.id === id).status,
    'pending',
  );

  await answer(id, 'decline');
});

await test('long text is split into labelled sections and lines', async () => {
  await post({
    title: 'Report',
    text: '**Verdict:** suspicious\n**Evidence:**\n- `stat` showed **both** files\n- no package owns them\n\n## Next steps\nAsk the owner.',
  });

  const el = (await ctx.page.render()).spec.elements;
  const row = Object.values(el).find(
    e => e.type === 'Row' && e.props.title === 'Report',
  );

  const secs = row.children.map(k => el[k]);
  assert.deepEqual(
    secs.map(s => s.props.label),
    ['Verdict', 'Evidence', 'Next steps'],
  );

  assert.deepEqual(
    secs[1].children.map(k => el[k].props.text),
    ['\u2022 `stat` showed both files', '\u2022 no package owns them'],
  );

  assert.equal(el[secs[2].children[0]].props.text, 'Ask the owner.');
});

await test('a bot sees only the channels of its audience', async () => {
  const before = delivered.length;
  const {id: order} = await (
    await post({
      title: 'Order 1042',
      text: 'Approve order 1042?',
      channel: 'orders',
      actions,
    })
  ).json();

  const sent = delivered.slice(before);
  assert.ok(sent.some(d => d.threadId === 't2'));
  const desk = {isBot: true, threadId: 't2'};
  const other = {isBot: true, threadId: 't9'};
  const hers = tools.get('list_inbox').run({}, desk);
  assert.ok(
    hers.messages.length > 0 &&
      hers.messages.every(m => m.channel === 'orders'),
  );

  assert.equal(hers.waiting, 1);
  assert.equal(tools.get('list_inbox').run({}, other).messages.length, 0);
  const foreign = tools
    .get('list_inbox')
    .run({})
    .messages.find(m => m.channel !== 'orders');

  assert.equal(
    tools.get('read_message').run({id: foreign.id}, desk).error,
    'not found',
  );

  assert.equal(
    tools.get('archive_message').run({id: foreign.id}, desk).changed,
    0,
  );

  assert.equal(
    tools.get('read_message').run({id: order}, desk).title,
    'Order 1042',
  );

  assert.equal(rpc.has('list'), false);
  await answer(order, 'approve');
});

await test('archive is free, every delete asks, waiting requests are kept', async () => {
  const all = () => ctx.storage.get('messages');
  const {id: waiting} = await (
    await post({text: 'Still waiting', actions})
  ).json();

  const closed = all().find(m => m.status !== 'pending');
  const before = all().length;

  assert.equal(tools.get('archive_message').run({id: closed.id}).changed, 1);
  assert.ok(
    !tools
      .get('list_inbox')
      .run({})
      .messages.some(m => m.id === closed.id),
  );

  assert.ok(
    tools
      .get('list_inbox')
      .run({include_archived: true})
      .messages.some(m => m.id === closed.id),
  );

  const shown = Object.values((await ctx.page.render()).spec.elements);
  assert.ok(
    shown.some(
      e =>
        e.type === 'Row' &&
        e.props.button === 'Restore' &&
        e.on.press.params.method === 'unarchive',
    ),
  );

  assert.ok(
    shown.some(
      e => e.type === 'Button' && e.props.label === 'Delete this message',
    ),
  );

  assert.equal((await rpc.get('unarchive')({id: closed.id})).restored, 1);
  assert.ok(
    tools
      .get('list_inbox')
      .run({})
      .messages.some(m => m.id === closed.id),
  );

  assert.equal(tools.get('archive_message').run({id: closed.id}).changed, 1);

  confirms = 0;
  confirmAnswer = false;
  assert.equal((await rpc.get('delete')({id: closed.id})).deleted, 0);
  assert.equal(confirms, 1);
  assert.equal(all().length, before);
  confirmAnswer = true;
  assert.equal((await rpc.get('delete')({id: closed.id})).deleted, 1);
  assert.equal(confirms, 2);
  assert.equal((await rpc.get('delete')({id: waiting})).deleted, 0);

  await rpc.get('archive')({});
  assert.ok(
    all()
      .filter(m => m.id !== waiting)
      .every(m => m.archived),
  );

  await rpc.get('clear')();
  assert.equal(confirms, 3);
  assert.deepEqual(
    all().map(m => m.id),
    [waiting],
  );

  await answer(waiting, 'decline');
});

await test('old closed messages are removed by retention', async () => {
  const kept = ctx.storage.get('messages');
  kept[0].received_at = new Date(Date.now() - 31 * 86_400_000).toISOString();
  const {id} = await (await post({text: 'Fresh'})).json();
  assert.deepEqual(
    ctx.storage.get('messages').map(m => m.id),
    [id],
  );
});

await test('pending request survives a restart and can still expire', async () => {
  const {id} = await (
    await post({text: 'Carry over', actions, expires_in_s: 1})
  ).json();

  await mod.onStop();
  await mod.onStart(ctx);
  await sleep(1300);
  assert.equal(
    ctx.storage.get('messages').find(m => m.id === id).status,
    'expired',
  );
});

await test('a request that asks for a note records it, and cancelling the note leaves it open', async () => {
  const {id} = await (
    await post({
      text: 'Order over the limit',
      channel: 'orders',
      actions,
      note: 'optional',
    })
  ).json();

  pickAnswer = 'approve';
  promptAnswer = null;
  assert.equal((await rpc.get('review')({id})).error, 'left open');
  promptAnswer = '  one-off exception  ';
  assert.equal((await rpc.get('review')({id})).ok, true);
  const m = ctx.storage.get('messages').find(x => x.id === id);
  assert.equal(m.decision, 'approve');
  assert.equal(m.note, 'one-off exception');
  const needed = (
    await (
      await post({
        text: 'Needs a reason',
        channel: 'orders',
        actions,
        note: 'required',
      })
    ).json()
  ).id;

  promptAnswer = '';
  assert.equal((await rpc.get('review')({id: needed})).error, 'left open');
  promptAnswer = 'over budget';
  assert.equal((await rpc.get('review')({id: needed})).ok, true);
  const before = prompts;
  const plain = (
    await (
      await post({text: 'No note asked', channel: 'orders', actions})
    ).json()
  ).id;

  assert.equal((await rpc.get('review')({id: plain})).ok, true);
  assert.equal(prompts, before);
});

await test('a draft is edited before release, and only the first choice releases it', async () => {
  const draft = 'Hello Sam,\n\nYour order ships Friday.';
  const {id} = await (
    await post({
      text: 'Message to a customer',
      channel: 'orders',
      actions,
      draft,
    })
  ).json();

  assert.equal(ctx.storage.get('messages').find(x => x.id === id).draft, draft);
  pickAnswer = 'approve';
  promptAnswer = null;
  assert.equal((await rpc.get('review')({id})).error, 'left open');
  assert.equal(lastPrompt.defaultValue, draft);
  assert.equal(lastPrompt.multiline, true);
  promptAnswer = 'Hello Sam,\n\nYour order ships Monday.';
  assert.equal((await rpc.get('review')({id})).ok, true);
  const m = ctx.storage.get('messages').find(x => x.id === id);
  assert.equal(m.final_text, 'Hello Sam,\n\nYour order ships Monday.');
  const got = await (
    await fetch(`${base}/v1/messages/${id}`, {
      headers: {authorization: `Bearer ${TOKEN}`},
    })
  ).json();

  assert.equal(got.final_text, m.final_text);
  const other = (
    await (
      await post({text: 'Second message', channel: 'orders', actions, draft})
    ).json()
  ).id;

  const before = prompts;
  pickAnswer = actions[1].id;
  assert.equal((await rpc.get('review')({id: other})).ok, true);
  assert.equal(prompts, before);
  assert.equal(
    ctx.storage.get('messages').find(x => x.id === other).final_text,
    undefined,
  );

  pickAnswer = 'approve';
});

await test('a pop-up shows a short plain summary, not markup', async () => {
  await post({
    title: 'Order needs approval',
    channel: 'urgent',
    text: '**Request:** Approve a purchase order.\n\n**Details:**\n- Supplier: Alpha\n- Amount: 12,000.00 USD\n- Limit: 10,000.00 USD\n- Date: today\n\n**Items:**\n- 500 x Box',
  });

  const detail = notices.at(-1).detail;
  assert.equal(
    detail,
    'Approve a purchase order. \u00b7 Supplier: Alpha \u00b7 Amount: 12,000.00 USD \u00b7 Limit: 10,000.00 USD',
  );

  await post({title: 'Long', channel: 'urgent', text: 'word '.repeat(200)});
  assert.ok(
    notices.at(-1).detail.length <= 200 &&
      notices.at(-1).detail.endsWith('\u2026'),
  );
});

await test('a group holds sub-channels: one sidebar section, and a group name covers them all', async () => {
  const {id} = await (
    await post({
      title: 'Order 3001',
      text: 'Approve?',
      channel: 'orders-desk/approvals',
      actions,
    })
  ).json();

  await post({
    title: 'Submitted 3000',
    text: 'Done',
    channel: 'orders-desk/orders',
  });

  assert.equal(
    (await post({title: 'x', text: 'x', channel: 'orders-desk'})).status,
    400,
  );

  const group = ctx.nav.sections.find(sec => sec.label === 'Orders desk');
  assert.deepEqual(
    group.items.map(i => [i.label, i.badge ?? 0]),
    [
      ['approvals', 1],
      ['orders', 1],
      ['other', 0],
    ],
  );

  const seen = tools
    .get('list_inbox')
    .run({channel: 'orders-desk'}, {isBot: false}).messages;

  assert.ok(
    seen.length >= 2 && seen.every(m => m.channel.startsWith('orders-desk/')),
  );

  assert.equal(
    tools.get('list_inbox').run({channel: 'orders-desk/orders'}, {isBot: false})
      .messages.length,
    1,
  );

  await rpc.get('channel')({channel: 'orders-desk/approvals'});
  assert.equal((await ctx.page.render()).title, '#approvals');
  await rpc.get('channel')({channel: null});
  await answer(id, 'approve');
});

await test('a link opens from a button, and only for a message the person may see', async () => {
  const {id} = await (
    await post({
      title: 'Submitted 9',
      text: 'Done',
      channel: 'orders',
      link: 'http://erp.example/app/purchase-order/9',
    })
  ).json();

  const {id: plain} = await (
    await post({
      title: 'No link',
      text: 'Done',
      channel: 'orders',
      link: 'javascript:alert(1)',
    })
  ).json();

  const els = Object.values((await ctx.page.render()).spec.elements);
  assert.equal(
    els.filter(
      e => e.type === 'Button' && e.on?.press?.params?.method === 'openLink',
    ).length >= 1,
    true,
  );

  assert.deepEqual(await rpc.get('openLink')({id}), {ok: true});
  assert.equal(opened.at(-1), 'http://erp.example/app/purchase-order/9');
  assert.equal((await rpc.get('openLink')({id: plain})).ok, false);
});

await test("a work thread a bot owns is held to that bot's channels", async () => {
  const work = {isBot: false, threadId: 'w2'};
  const seen = tools.get('list_inbox').run({include_archived: true}, work);
  assert.ok(seen.messages.length > 0);
  assert.ok(seen.messages.every(m => m.channel === 'orders'));
  const other = ctx.storage.get('messages').find(m => m.channel === 'urgent');
  assert.equal(
    tools.get('read_message').run({id: other.id}, work).error,
    'not found',
  );
});

await test('a callback address must match an allowed origin and path, and is not followed elsewhere', async () => {
  for (const callback_url of [
    `http://127.0.0.1:${CB_PORT}.evil.example/`,
    `http://user@127.0.0.1:${CB_PORT}/`,
    `http://localhost:${CB_PORT}/`,
  ])
    assert.equal((await post({text: 'x', actions, callback_url})).status, 400);

  const {id} = await (
    await post({
      text: 'Redirected',
      actions,
      callback_url: `http://127.0.0.1:${CB_PORT}/moved`,
    })
  ).json();

  await answer(id, 'approve');
  const m = ctx.storage.get('messages').find(x => x.id === id);
  for (let i = 0; i < 60 && !(m.callback ?? '').startsWith('failed'); i++)
    await sleep(100);
  assert.match(m.callback, /^failed/);
  assert.ok(!paths.includes('/elsewhere'));
});

await test('a request past its deadline cannot be approved, even if its timer is late', async () => {
  const {id} = await (await post({text: 'Slept through', actions})).json();
  const m = ctx.storage.get('messages').find(x => x.id === id);
  m.expires_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await answer(id, 'approve')).error, 'expired');
  assert.equal(m.status, 'expired');
  assert.equal(m.decision, 'expired');
});

await test('released text goes out exactly as confirmed, however long', async () => {
  const {id} = await (
    await post({
      text: 'Long letter',
      channel: 'orders',
      actions,
      draft: 'Dear Sam',
    })
  ).json();

  promptAnswer = `${'x'.repeat(8500)}\nOnly if paid in advance.\n`;
  assert.equal((await answer(id, 'approve')).ok, true);
  assert.equal(
    ctx.storage.get('messages').find(x => x.id === id).final_text,
    promptAnswer,
  );

  promptAnswer = '';
});

await test('bulk actions cover only the selected channel', async () => {
  const a = (await (await post({text: 'In orders', channel: 'orders'})).json())
    .id;
  const b = (await (await post({text: 'In review', channel: 'review'})).json())
    .id;
  const get = id => ctx.storage.get('messages').find(m => m.id === id);

  await rpc.get('channel')({channel: 'orders'});
  await rpc.get('archive')({});
  assert.equal(get(a).archived, true);
  assert.ok(!get(b).archived);
  await rpc.get('channel')({channel: null});
  await rpc.get('archive')({id: b});
  await rpc.get('channel')({channel: 'orders'});
  await rpc.get('unarchive')({});
  assert.equal(get(a).archived, false);
  assert.equal(get(b).archived, true);
  await rpc.get('archive')({});
  confirmAnswer = true;
  await rpc.get('clear')({});
  assert.equal(get(a), undefined);
  assert.ok(get(b));
  await rpc.get('channel')({channel: null});
});

await test('a waiting request is kept however many closed messages follow it', async () => {
  const {id} = await (await post({text: 'Still waiting', actions})).json();
  const waiting = ctx.storage.get('messages').find(m => m.id === id);
  const closed = Array.from({length: 260}, (_, i) => ({
    id: `filler-${i}`,
    channel: 'review',
    title: `Filler ${i}`,
    text: 'x',
    source: 'test',
    actions: [],
    status: 'delivered',
    received_at: new Date().toISOString(),
  }));

  await mod.onStop();
  store.set('messages', [waiting, ...closed]);
  await mod.onStart(ctx);
  await sleep(200);
  await post({text: 'One more', channel: 'review'});
  const kept = ctx.storage.get('messages');
  assert.ok(kept.some(m => m.id === id && m.status === 'pending'));
  assert.equal(kept.filter(m => m.status !== 'pending').length, 200);
  await answer(id, 'decline');
});

await mod.onStop();
receiver.close();
console.log(`\n${passed} passed`);
