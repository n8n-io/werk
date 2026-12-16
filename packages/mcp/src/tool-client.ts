import {isDeepStrictEqual} from 'node:util';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import type {
  AnySchema,
  SchemaOutput,
} from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type {RequestOptions} from '@modelcontextprotocol/sdk/shared/protocol.js';
import {
  type ClientCapabilities,
  ListToolsResultSchema,
  type Request,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';

/** The SDK replaces its validators on each listTools result. Give it all pages at once, never a partial list. */
export class ToolClient extends Client {
  private tools: Tool[] = [];
  private validator = new AjvJsonSchemaValidator();

  constructor(capabilities: ClientCapabilities) {
    super(
      {name: 'rokura', version: '0.1.0'},
      {
        capabilities,
        jsonSchemaValidator: {
          getValidator: schema => this.validator.getValidator(schema),
        },
      },
    );
  }

  override async request<T extends AnySchema>(
    request: Request,
    schema: T,
    options?: RequestOptions,
  ): Promise<SchemaOutput<T>> {
    if (
      request.method !== 'tools/list' ||
      !Object.is(schema, ListToolsResultSchema)
    )
      return super.request(request, schema, options);

    let page = await super.request(request, ListToolsResultSchema, options);
    const tools = [...page.tools];

    while (page.nextCursor) {
      page = await super.request(
        {method: 'tools/list', params: {cursor: page.nextCursor}},
        ListToolsResultSchema,
        options,
      );

      tools.push(...page.tools);
    }

    // Ajv caches compiled schemas by object identity and $id. Reuse unchanged schemas, not stale IDs.
    if (!isDeepStrictEqual(tools, this.tools)) {
      const validator = new AjvJsonSchemaValidator();
      // Compile before the SDK clears the previous validators in case a new schema is malformed.
      for (const tool of tools)
        if (tool.outputSchema) validator.getValidator(tool.outputSchema);
      this.validator = validator;
      this.tools = tools;
    }

    return {...page, tools: this.tools} as SchemaOutput<T>;
  }
}
