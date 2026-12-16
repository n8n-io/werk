import {readFile, stat} from 'node:fs/promises';
import {isAbsolute} from 'node:path';

import {type McpServerConfig, McpServerName} from '@n8n-loop/protocol';
import {z} from 'zod';

export interface RunServer {
  name: string;
  config: McpServerConfig;
  required: boolean;
  timeoutMs: number;
  grants: ReadonlyMap<string, 'read' | 'write'>;
  requiredTools: string[];
  secrets: string[];
  unavailable: boolean;
}

const safeKey = (key: string) => !(key in Object.prototype);
const ref = /\$\{(LOOP_MCP_[A-Z][A-Z0-9_]*)\}$/;
const argument = z.string().refine(s => !s.includes('${') && !s.includes('\0'));
const common = {
  required: z.boolean(),
  timeoutMs: z.int().min(100).max(60_000),
  tools: z
    .record(
      z
        .string()
        .regex(/^[a-zA-Z0-9_.-]{1,128}$/)
        .refine(safeKey),
      z.strictObject({
        access: z.enum(['read', 'write']),
        required: z.boolean().default(false),
      }),
    )
    .refine(t => Object.keys(t).length > 0 && Object.keys(t).length <= 128),
};

const http = z.strictObject({
  ...common,
  url: argument.refine(value => {
    const url = URL.parse(value);

    return (
      !!url &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
    );
  }),
  headers: z
    .record(
      z.string().regex(/^[A-Za-z][A-Za-z0-9-]*$/),
      z.string().regex(/^(?:Bearer |Basic )?\$\{LOOP_MCP_[A-Z][A-Z0-9_]*\}$/),
    )
    .refine(h => {
      const names = Object.keys(h).map(k => k.toLowerCase());

      return (
        new Set(names).size === names.length &&
        !names.some(n =>
          [
            'host',
            'connection',
            'content-length',
            'transfer-encoding',
            'proxy-authorization',
            'mcp-session-id',
            'mcp-protocol-version',
            'accept',
            'content-type',
          ].includes(n),
        )
      );
    })
    .optional(),
});

const stdio = z.strictObject({
  ...common,
  command: argument.refine(isAbsolute),
  args: z.array(argument).optional(),
  env: z
    .record(
      z
        .string()
        .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
        .refine(safeKey),
      z.string().regex(/^\$\{LOOP_MCP_[A-Z][A-Z0-9_]*\}$/),
    )
    .optional(),
});

const schema = z.strictObject({
  mcpServers: z
    .record(
      McpServerName.refine(safeKey).refine(
        n => !['loop', 'browser', 'display'].includes(n),
      ),
      z.union([http, stdio]),
    )
    .refine(s => Object.keys(s).length > 0 && Object.keys(s).length <= 32),
});

/** Resolve only dedicated variables, before starting even the first server. */
export async function readRunConfig(
  path: string,
  env: NodeJS.ProcessEnv,
  writes: boolean,
): Promise<RunServer[]> {
  try {
    const file = await stat(path);
    if (!file.isFile() || file.size > 256 * 1024) throw new Error();
    const text = new TextDecoder('utf-8', {fatal: true}).decode(
      await readFile(path),
    );

    // JSON.parse silently keeps the last duplicate. Every colon outside a
    // string must correspond to one surviving object member, including escaped keys.
    let members = 0;
    const parsed = JSON.parse(text, (key, value) => {
      if (!safeKey(key)) throw new Error();
      if (value && typeof value === 'object' && !Array.isArray(value))
        members += Object.keys(value).length;

      return value;
    });

    const structural = text.replace(/"(?:[^"\\]|\\.)*"/g, '');
    if (members !== structural.split(':').length - 1) throw new Error();
    const {mcpServers} = schema.parse(parsed);

    return Object.entries(mcpServers).map(([name, server]) => {
      const {required, timeoutMs, tools} = server;
      const grants = new Map<string, 'read' | 'write'>();
      const requiredTools: string[] = [];

      for (const [tool, grant] of Object.entries(tools)) {
        if (
          grant.required &&
          (!required || (grant.access === 'write' && !writes))
        )
          throw new Error();
        if (grant.required) requiredTools.push(tool);
        if (grant.access === 'read' || writes) grants.set(tool, grant.access);
      }

      const secrets: string[] = [];
      let unavailable = !grants.size;

      function resolve(values: Record<string, string> = {}) {
        return Object.fromEntries(
          Object.entries(values).map(([key, template]) => {
            const resolved = template.replace(ref, (_, variable: string) => {
              const value = env[variable];

              if (
                !value ||
                value.trim() !== value ||
                /[\r\n\0]/.test(value) ||
                value.length < 8
              ) {
                unavailable = true;

                return '';
              }

              secrets.push(value);

              return value;
            });

            return [key, resolved];
          }),
        );
      }

      const config =
        'url' in server
          ? {url: server.url, headers: resolve(server.headers)}
          : {
              command: server.command,
              args: server.args,
              env: resolve(server.env),
            };

      if (unavailable && required) throw new Error();

      return {
        name,
        config,
        required,
        timeoutMs,
        grants,
        requiredTools,
        secrets,
        unavailable,
      };
    });
  } catch {
    // Never include parser input, file contents, or the underlying error.
    throw new Error(
      'Invalid --mcp-config, missing required credentials or incompatible policy.',
    );
  }
}
