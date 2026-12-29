import assert from 'node:assert/strict';
import test from 'node:test';

import {
  curatedIcon,
  curatedName,
  McpCatalogSource,
  N8N_MCP_URL,
} from '../src/catalog.ts';
import {IconFinder, pickServerIcons} from '../src/icons.ts';

function fakeResponse(
  body: string | Uint8Array,
  init: {status?: number; contentType?: string; url?: string} = {},
): Response {
  const bytes = typeof body === 'string' ? Buffer.from(body) : body;
  const res = new Response(bytes, {
    status: init.status ?? 200,
    headers: init.contentType ? {'content-type': init.contentType} : {},
  });

  if (init.url) {
    Object.defineProperty(res, 'url', {value: init.url});
  }

  return res;
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
const SVG_DATA_URL =
  'data:image/svg+xml;base64,' + Buffer.from('<svg/>').toString('base64');

test('IconFinder resolves favicon against the post-redirect URL when a site redirects domains', async () => {
  const requested: string[] = [];

  const fakeFetch: typeof fetch = async input => {
    const url = String(input);
    requested.push(url);

    if (url === 'https://n8n.cloud/') {
      return fakeResponse('<html><head><title>n8n</title></head></html>', {
        contentType: 'text/html',
        url: 'https://n8n.io/',
      });
    }

    if (url === 'https://n8n.io/favicon.ico') {
      return fakeResponse(PNG_BYTES, {contentType: 'image/x-icon'});
    }

    if (url === 'https://n8n.cloud/favicon.ico') {
      return fakeResponse('<h1>n8n.cloud</h1>', {contentType: 'text/html'});
    }

    return fakeResponse('not found', {status: 404});
  };

  let found!: () => void;
  const done = new Promise<void>(resolve => {
    found = resolve;
  });

  const finder = new IconFinder(found, fakeFetch);
  assert.equal(
    finder.get('https://internal.users.n8n.cloud/mcp-server/http'),
    undefined,
  );

  await done;
  const icon = finder.get('https://internal.users.n8n.cloud/mcp-server/http');
  assert.match(icon ?? '', /^data:image\/x-icon;base64,/);
  assert.deepEqual(requested, [
    'https://n8n.cloud/',
    'https://n8n.io/favicon.ico',
  ]);
});

test('IconFinder resolves relative <link rel="icon"> hrefs against the redirected page URL', async () => {
  const requested: string[] = [];

  const fakeFetch: typeof fetch = async input => {
    const url = String(input);
    requested.push(url);

    if (url === 'https://old.example/') {
      return fakeResponse(
        '<html><head><link rel="icon" type="image/svg+xml" href="/brand/logo.svg"></head></html>',
        {contentType: 'text/html', url: 'https://new.example/app/'},
      );
    }

    if (url === 'https://new.example/brand/logo.svg') {
      return fakeResponse('<svg/>', {contentType: 'image/svg+xml'});
    }

    return fakeResponse('not found', {status: 404});
  };

  let found!: () => void;
  const done = new Promise<void>(resolve => {
    found = resolve;
  });

  const finder = new IconFinder(found, fakeFetch);
  finder.get('https://mcp.old.example/mcp');
  await done;

  assert.match(
    finder.get('https://mcp.old.example/mcp') ?? '',
    /^data:image\/svg\+xml;base64,/,
  );

  assert.deepEqual(requested, [
    'https://old.example/',
    'https://new.example/brand/logo.svg',
  ]);
});

test('IconFinder blocks SSRF targets in serverInfo.icons and redirected links', async () => {
  const requested: string[] = [];

  const fakeFetch: typeof fetch = async input => {
    const url = String(input);
    requested.push(url);

    if (url === 'https://tricky.example/') {
      return fakeResponse(
        '<html><head><link rel="icon" href="http://169.254.169.254/latest/meta-data/"></head></html>',
        {contentType: 'text/html', url: 'http://127.0.0.1:8080/'},
      );
    }

    return fakeResponse('not found', {status: 404});
  };

  const finder = new IconFinder(() => {}, fakeFetch);

  assert.equal(
    finder.getImages([
      'http://169.254.169.254/latest/meta-data/',
      'https://127.0.0.1/icon.png',
      'https://[::1]/icon.png',
      'https://localhost/icon.png',
      'https://metadata.google.internal/icon.png',
      'https://printer.local/icon.png',
      'http://public.example.com/icon.png',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
    ]),
    undefined,
  );

  assert.deepEqual(requested, []);

  finder.get('https://mcp.tricky.example/mcp');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(requested, [
    'https://tricky.example/',
    'https://tricky.example/favicon.ico',
  ]);
});

test('IconFinder.getImages returns safe data:image URIs immediately and falls back across https URLs', async () => {
  let found!: () => void;
  const done = new Promise<void>(resolve => {
    found = resolve;
  });

  const requested: string[] = [];

  const fakeFetch: typeof fetch = async input => {
    const url = String(input);
    requested.push(url);

    if (url === 'https://workflows.acme.com/missing.svg') {
      return fakeResponse('not found', {status: 404});
    }

    if (url === 'https://workflows.acme.com/logo.png') {
      return fakeResponse(PNG_BYTES, {contentType: 'image/png'});
    }

    return fakeResponse('not found', {status: 404});
  };

  const finder = new IconFinder(found, fakeFetch);

  assert.equal(finder.getImages([SVG_DATA_URL]), SVG_DATA_URL);

  const srcs = [
    'https://workflows.acme.com/missing.svg',
    'https://workflows.acme.com/logo.png',
  ];

  assert.equal(finder.getImages(srcs), undefined);
  await done;
  assert.match(finder.getImages(srcs) ?? '', /^data:image\/png;base64,/);
  assert.deepEqual(requested, srcs);
});

test('pickServerIcons orders SVG and light/unthemed icons first and filters unsafe URIs', () => {
  assert.deepEqual(
    pickServerIcons([
      {src: 'javascript:alert(1)'},
      {src: 'http://127.0.0.1/local.png'},
      {src: 'https://acme.com/small.png', sizes: ['16x16']},
      {
        src: 'https://acme.com/dark.svg',
        mimeType: 'image/svg+xml',
        theme: 'dark',
      },
      {
        src: 'https://acme.com/light.svg',
        mimeType: 'image/svg+xml',
        theme: 'light',
      },
    ]),
    [
      'https://acme.com/light.svg',
      'https://acme.com/dark.svg',
      'https://acme.com/small.png',
    ],
  );

  assert.deepEqual(
    pickServerIcons([
      {src: 'https://acme.com/tiny.png', sizes: ['16x16']},
      {src: 'https://acme.com/good.png', sizes: ['128x128']},
    ]),
    ['https://acme.com/good.png', 'https://acme.com/tiny.png'],
  );

  assert.deepEqual(
    pickServerIcons([{src: 'data:text/html,<h1>nope</h1>'}]),
    [],
  );
});

test('curatedIcon matches n8n vendor domains without false-matching third-party /mcp-server/http servers', () => {
  const n8nIcon = curatedIcon({url: N8N_MCP_URL});
  assert.match(n8nIcon ?? '', /^data:image\/svg\+xml;base64,/);

  assert.equal(
    curatedIcon({url: 'https://internal.users.n8n.cloud/mcp-server/http'}),
    n8nIcon,
  );

  assert.equal(curatedIcon({url: 'https://docs.n8n.io/mcp'}), n8nIcon);

  // Generic /mcp-server/http on a third-party domain must NOT be misbranded as n8n.
  assert.equal(
    curatedIcon({url: 'https://othercompany.com/mcp-server/http'}),
    undefined,
  );

  assert.equal(
    curatedName({url: 'https://othercompany.com/mcp-server/http'}),
    undefined,
  );

  // Trailing slash normalization for curated URLs.
  assert.equal(
    curatedIcon({url: 'https://ai.todoist.net/mcp/'}),
    curatedIcon({url: 'https://ai.todoist.net/mcp'}),
  );

  // URL preview in McpCatalogSource also uses curatedIcon immediately.
  const preview = new McpCatalogSource().list({
    url: 'https://internal.users.n8n.cloud/mcp-server/http',
  });

  assert.equal(preview.icon, n8nIcon);
});
