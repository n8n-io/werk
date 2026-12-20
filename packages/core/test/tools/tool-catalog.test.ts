import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {LocalSandbox} from '@n8n-werk/sandbox';
import {z} from 'zod';

import {
  defineTool,
  ok,
  toolFromDef,
} from '../../src/control/capabilities/tools/define-tool.ts';
import {catalogTools} from '../../src/control/capabilities/tools/tool-catalog.ts';
import type {Tool} from '../../src/index.ts';

function makeTools(count: number): Record<string, Tool> {
  return Object.fromEntries(
    Array.from({length: count}, (_, i) => [
      `op_${i + 1}`,
      toolFromDef(
        defineTool({
          description: `Performs operation ${i + 1}.`,
          schema: z.object({target: z.string()}),
          run: async ({target}) => ok(`ran ${i + 1} on ${target}`, 'op'),
        }),
      ),
    ]),
  );
}

test('find_tools returns full schemas for up to 8 tools in a namespace or query, and summaries above 8', async () => {
  const sandbox = new LocalSandbox({
    root: mkdtempSync(path.join(tmpdir(), 'loop-catalog-')),
    isolation: 'none',
  });

  const tools = catalogTools([
    {
      name: 'eight',
      summary: 'Eight ops',
      tools: makeTools(8),
    },
    {
      name: 'nine',
      summary: 'Nine ops',
      tools: makeTools(9),
    },
  ]);

  const exec = async (input: Record<string, unknown>) => {
    const res = await tools.find_tools!.run(input, {
      sandbox,
      signal: new AbortController().signal,
      onOutput: () => {},
      callId: 't1',
    });

    return res.output;
  };

  // 8 tools -> full schemas (includes Input JSON schema) in one call.
  const eight = await exec({namespace: 'eight'});
  assert.equal(typeof eight, 'string');
  assert.match(eight as string, /"target"/);
  assert.match(eight as string, /## op_8/);

  // 9 tools -> compact one-line summaries (no Input schema block).
  const nine = await exec({namespace: 'nine'});
  assert.equal(typeof nine, 'string');
  assert.doesNotMatch(nine as string, /"target"/);
  assert.match(nine as string, /- op_9: Performs operation 9\./);

  // Query across namespaces returns up to 8 full schemas in one call.
  const queried = await exec({query: 'operation'});
  assert.equal(typeof queried, 'string');
  const fullHeadings = ((queried as string).match(/^## /gm) ?? []).length;
  assert.equal(fullHeadings, 8);
  assert.match(queried as string, /"target"/);
});
