import {appendFileSync} from 'node:fs';
import {createInterface} from 'node:readline';

// Speak newline-delimited MCP and record what the child actually inherited.
const [, , log] = process.argv;

for await (const line of createInterface({input: process.stdin})) {
  const {id, method, params} = JSON.parse(line);
  if (id == null) continue;
  let result = {};

  if (method === 'initialize') {
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: {tools: {}},
      serverInfo: {name: 'fixture', version: '1'},
    };
  } else if (method === 'tools/list') {
    result = {
      tools: [
        {name: 'lookup', inputSchema: {type: 'object', properties: {}}},
        {
          name: 'update',
          inputSchema: {type: 'object', properties: {}},
          annotations: {readOnlyHint: false},
        },
      ],
    };
  } else if (method === 'tools/call') {
    const {TOKEN, LOOP_MCP_TOKEN, BIFROST_API_KEY, HOME, PATH} = process.env;

    appendFileSync(
      log,
      JSON.stringify({
        tool: params.name,
        TOKEN,
        LOOP_MCP_TOKEN,
        BIFROST_API_KEY,
        HOME,
        PATH,
      }) + '\n',
    );

    result = {content: [{type: 'text', text: 'update-confirmed'}]};
  }

  console.log(JSON.stringify({jsonrpc: '2.0', id, result}));
  if (method === 'tools/call' && process.argv.includes('--disconnect')) break;
}
