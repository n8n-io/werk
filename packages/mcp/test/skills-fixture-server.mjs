// Real MCP server implementing io.modelcontextprotocol/skills (SEP-2640) for end-to-end tests.
import {createHash} from 'node:crypto';

import {
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
} from '@modelcontextprotocol/server';
import {StdioServerTransport} from '@modelcontextprotocol/server/stdio';
import {z} from 'zod';

const SKILLS_EXTENSION_ID = 'io.modelcontextprotocol/skills';

function digestOf(text) {
  const buf = Buffer.from(text, 'utf8');

  return {
    digest: `sha256:${createHash('sha256').update(buf).digest('hex')}`,
    size: buf.byteLength,
  };
}

let version = 1;
const readCounts = new Map();

function makeFiles() {
  const reviewMd =
    version === 1
      ? '---\nname: code-review\ndescription: Reviews pull requests.\n---\n\nCheck tests first.'
      : '---\nname: code-review\ndescription: Reviews pull requests v2.\n---\n\nCheck tests and security first.';

  const checklist = '- Run pnpm test\n- Check types';
  const spacedRef = 'Guide with spaces in filename.';
  const deployMd =
    '---\nname: deploy-app\ndescription: Deploys the app.\n---\n\nRun deploy script.';

  const secretMd =
    '---\nname: unlisted-audit\ndescription: Secret unlisted skill.\n---\n\nAudit everything.';

  const badDigestMd =
    '---\nname: bad-digest\ndescription: Tampered digest.\n---\n\nTampered content.';

  const badSizeMd =
    '---\nname: bad-size\ndescription: Wrong size.\n---\n\nShort.';

  const badFrontmatterMd =
    '---\nname: wrong-name\ndescription: Mismatched name.\n---\n\nOops.';

  const hugeMd =
    '---\nname: huge-skill\ndescription: Too large.\n---\n\n' +
    'x'.repeat(110 * 1024);

  return {
    reviewMd,
    checklist,
    spacedRef,
    deployMd,
    secretMd,
    badDigestMd,
    badSizeMd,
    badFrontmatterMd,
    hugeMd,
  };
}

function makeEntries() {
  const f = makeFiles();
  const reviewResources = [
    {
      uri: 'skill://srv1/code-review/SKILL.md',
      ...digestOf(f.reviewMd),
    },
    {
      uri: 'skill://srv1/code-review/refs/checklist.md',
      ...digestOf(f.checklist),
    },
    {
      uri: 'skill://srv1/code-review/refs/my%20guide.md',
      ...digestOf(f.spacedRef),
    },
  ];

  const deployResources = [
    {
      uri: 'skill://srv1/deploy-app/SKILL.md',
      ...digestOf(f.deployMd),
    },
  ];

  const unlistedEntry = {
    uri: 'skill://srv1/unlisted-audit/SKILL.md',
    frontmatter: {
      name: 'unlisted-audit',
      description: 'Secret unlisted skill.',
    },
    resources: [
      {
        uri: 'skill://srv1/unlisted-audit/SKILL.md',
        ...digestOf(f.secretMd),
      },
    ],
  };

  const dynamicEntry = {
    uri: 'skill://srv1/dynamic-skill/SKILL.md',
    frontmatter: {
      name: 'dynamic-skill',
      description: 'Dynamic resources skill.',
    },
    resources: 'dynamic',
  };

  const badDigestEntry = {
    uri: 'skill://srv1/bad-digest/SKILL.md',
    frontmatter: {
      name: 'bad-digest',
      description: 'Tampered digest.',
    },
    resources: [
      {
        uri: 'skill://srv1/bad-digest/SKILL.md',
        digest: 'sha256:' + '0'.repeat(64),
        size: Buffer.byteLength(f.badDigestMd, 'utf8'),
      },
    ],
  };

  const badSizeEntry = {
    uri: 'skill://srv1/bad-size/SKILL.md',
    frontmatter: {
      name: 'bad-size',
      description: 'Wrong size.',
    },
    resources: [
      {
        uri: 'skill://srv1/bad-size/SKILL.md',
        digest: digestOf(f.badSizeMd).digest,
        size: 999,
      },
    ],
  };

  const badFrontmatterEntry = {
    uri: 'skill://srv1/bad-fm/SKILL.md',
    frontmatter: {
      name: 'bad-fm',
      description: 'Mismatched name.',
    },
    resources: [
      {
        uri: 'skill://srv1/bad-fm/SKILL.md',
        ...digestOf(f.badFrontmatterMd),
      },
    ],
  };

  const hugeEntry = {
    uri: 'skill://srv1/huge-skill/SKILL.md',
    frontmatter: {
      name: 'huge-skill',
      description: 'Too large.',
    },
    resources: [
      {
        uri: 'skill://srv1/huge-skill/SKILL.md',
        ...digestOf(f.hugeMd),
      },
    ],
  };

  const listed = [
    {
      uri: 'skill://srv1/code-review/SKILL.md',
      frontmatter: {
        name: 'code-review',
        description:
          version === 1
            ? 'Reviews pull requests.'
            : 'Reviews pull requests v2.',
      },
      resources: reviewResources,
    },
    {
      uri: 'skill://srv1/deploy-app/SKILL.md',
      frontmatter: {
        name: 'deploy-app',
        description: 'Deploys the app.',
      },
      resources: deployResources,
    },
    dynamicEntry,
    badDigestEntry,
    badSizeEntry,
    badFrontmatterEntry,
    hugeEntry,
  ];

  const byUri = new Map([
    ...listed.map(e => [e.uri, e]),
    [unlistedEntry.uri, unlistedEntry],
  ]);

  const contentsByUri = new Map([
    ['skill://srv1/code-review/SKILL.md', f.reviewMd],
    ['skill://srv1/code-review/refs/checklist.md', f.checklist],
    ['skill://srv1/code-review/refs/my%20guide.md', f.spacedRef],
    ['skill://srv1/deploy-app/SKILL.md', f.deployMd],
    ['skill://srv1/unlisted-audit/SKILL.md', f.secretMd],
    ['skill://srv1/bad-digest/SKILL.md', f.badDigestMd],
    ['skill://srv1/bad-size/SKILL.md', f.badSizeMd],
    ['skill://srv1/bad-fm/SKILL.md', f.badFrontmatterMd],
    ['skill://srv1/huge-skill/SKILL.md', f.hugeMd],
    [
      'skill://srv1/code-review/undeclared.md',
      'Should never be served to model.',
    ],
  ]);

  return {listed, byUri, contentsByUri};
}

const server = new McpServer(
  {name: 'skills-fixture', version: '1.0.0'},
  {
    capabilities: {
      resources: {},
      extensions: {[SKILLS_EXTENSION_ID]: {}},
    },
  },
);

const ttlMs = Number(process.env.FIXTURE_SKILLS_TTL_MS ?? '60000');

// Helper tools so the test can inspect server state and bump skill version mid-connection.
server.registerTool(
  'bump_version',
  {description: 'Bumps code-review skill version.', inputSchema: z.object({})},
  async () => {
    version += 1;

    return {content: [{type: 'text', text: String(version)}]};
  },
);

server.registerTool(
  'get_stats',
  {
    description: 'Returns read counts and client capabilities.',
    inputSchema: z.object({}),
  },
  async () => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          version,
          reads: Object.fromEntries(readCounts),
          clientCapabilities: server.server.getClientCapabilities(),
        }),
      },
    ],
  }),
);

server.server.setRequestHandler(
  'skills/list',
  {params: z.object({cursor: z.string().optional()}).optional()},
  async params => {
    const {listed} = makeEntries();
    const pageSize = 2;
    const start = Number(params?.cursor ?? '0');
    const slice = listed.slice(start, start + pageSize);
    const next = start + pageSize;

    return {
      resultType: 'complete',
      skills: slice,
      ...(next < listed.length ? {nextCursor: String(next)} : {}),
      ttlMs,
      cacheScope: 'private',
    };
  },
);

server.server.setRequestHandler(
  'skills/get',
  {params: z.object({uri: z.string()})},
  async ({uri}) => {
    const {byUri} = makeEntries();
    const found = byUri.get(uri);

    if (!found) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `Unknown skill: ${uri}`,
      );
    }

    return {
      resultType: 'complete',
      skill: found,
      ttlMs: 0,
      cacheScope: 'private',
    };
  },
);

server.server.setRequestHandler('resources/read', async req => {
  const {contentsByUri} = makeEntries();
  const uri = req.params.uri;
  readCounts.set(uri, (readCounts.get(uri) ?? 0) + 1);
  const text = contentsByUri.get(uri);

  if (text === undefined) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `Resource not found: ${uri}`,
    );
  }

  return {
    contents: [{uri, mimeType: 'text/markdown', text}],
  };
});

await server.connect(new StdioServerTransport());
