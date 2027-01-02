/** Stdio fixture for host/evals/memory/run-project-memory.ts. */
import assert from 'node:assert/strict';
import {basename} from 'node:path';

import {McpServer} from '@modelcontextprotocol/server';
import {StdioServerTransport} from '@modelcontextprotocol/server/stdio';
import type {z} from 'zod';

import {projectMemory} from '../../host/evals/memory/run-project-memory.ts';

const dir = process.argv[2];
assert.ok(dir && basename(dir).startsWith('project-memory-eval-'));
const provider = await projectMemory(dir);
const memory = provider.tools.memory;
assert.ok(memory);
const server = new McpServer({name: 'werk', version: '1.0.0'});
server.registerTool(
  'memory',
  {
    description: memory.spec.description,
    inputSchema: memory.spec.inputSchema as z.ZodObject,
  },
  async input => {
    const approval = await memory.policy.approval?.(input, {} as never);
    const result = await memory.run(input, {
      approved: approval?.action,
    } as never);

    return {
      content: [{type: 'text', text: result.output}],
      isError: !result.ok,
    };
  },
);

await server.connect(new StdioServerTransport());
