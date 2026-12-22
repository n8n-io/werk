// A tiny MCP server for tests: `echo` is read-only, `shout` isn't.
import {McpServer} from '@modelcontextprotocol/server';
import {StdioServerTransport} from '@modelcontextprotocol/server/stdio';
import {z} from 'zod';

const server = new McpServer(
  {
    name: 'fixture',
    version: '1.0.0',
    ...(process.env.FIXTURE_NO_DESCRIPTION
      ? {}
      : {description: 'Echoes and shouts text.'}),
  },
  {instructions: 'Fixture instructions. More detail here.'},
);

server.registerTool(
  'echo',
  {
    description: 'Echoes text back.',
    inputSchema: z.object({text: z.string()}),
    annotations: {readOnlyHint: true},
  },
  async ({text}) => ({
    content: [
      {type: 'text', text: `${process.env.FIXTURE_PREFIX ?? ''}${text}`},
    ],
  }),
);

server.registerTool(
  'shout',
  {description: 'Shouts text.', inputSchema: z.object({text: z.string()})},
  async ({text}) => ({
    content: [{type: 'text', text: text.toUpperCase()}],
  }),
);

await server.connect(new StdioServerTransport());
