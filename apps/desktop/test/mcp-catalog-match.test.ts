import assert from 'node:assert/strict';
import test from 'node:test';

import type {McpCatalogEntry, McpServerConfig} from '@n8n-werk/protocol';

import {catalogMatcher} from '../src/renderer/src/features/mcp/catalog-match.ts';

const catalogEntry = (
  server: string,
  name: string,
  config: McpServerConfig,
): McpCatalogEntry => ({
  id: server,
  server,
  name,
  config,
  description: '',
  source: 'curated',
  auth: 'none',
  secrets: [],
});

const n8n = catalogEntry('n8n', 'n8n', {
  url: '${N8N_INSTANCE_URL}/mcp-server/http',
});

const github = catalogEntry('github', 'GitHub', {
  url: 'https://github.example/mcp',
});

const playwright = catalogEntry('playwright', 'Playwright', {
  command: 'npx',
  args: ['playwright-mcp'],
});

const match = catalogMatcher([n8n, github, playwright]);

test('a server with its default name shows the catalog title', () => {
  assert.deepEqual(match({name: 'github', config: github.config}), {
    entry: github,
    title: 'GitHub',
  });
});

test('a renamed server shows its new name and keeps its catalog entry', () => {
  assert.deepEqual(match({name: 'n8n-work', config: n8n.config}), {
    entry: n8n,
    title: 'n8n-work',
  });
});

test("a server renamed to another entry's name is still matched by its URL", () => {
  assert.deepEqual(match({name: 'github', config: n8n.config}), {
    entry: n8n,
    title: 'github',
  });
});

test('a server without a catalog URL is matched by its name', () => {
  assert.deepEqual(match({name: 'playwright', config: playwright.config}), {
    entry: playwright,
    title: 'Playwright',
  });

  const selfHosted = {url: 'https://n8n.example/mcp-server/http'};
  assert.deepEqual(match({name: 'n8n', config: selfHosted}), {
    entry: n8n,
    title: 'n8n',
  });
});

test('a server the catalog does not know shows its own name', () => {
  assert.deepEqual(
    match({name: 'mine', config: {url: 'https://mine.example/mcp'}}),
    {entry: undefined, title: 'mine'},
  );
});
