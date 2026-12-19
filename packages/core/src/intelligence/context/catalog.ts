import {APP_TOOLS, CALL_TOOL, FIND_TOOLS} from '@n8n-loop/protocol';

/** A namespace of deferred tools as the model is told about it: its name and its tools' names. */
export interface CatalogEntry {
  name: string;
  /** What the namespace is, after its name in the catalog, e.g. "MCP server". */
  summary?: string;
  tools: Readonly<Record<string, unknown>>;
}

/** The system prompt's account of the catalog. Fixed, so it's the same whatever is connected. */
export const CATALOG_GUIDANCE = `Some tools aren't loaded up front: the tool catalog in the context lists them by namespace, with their names only; ${FIND_TOOLS} looks them up and ${CALL_TOOL} calls them. Each MCP server the user connected is a namespace: always use its tools instead of the browser when a task involves its service. If an MCP server listed under MCP servers needs sign-in or its sign-in expired, call \`${APP_TOOLS.mcp}\` (in the \`loop\` namespace) with \`action: "sign_in"\` and its \`name\` to give the user a Sign in card instead of stopping or using the browser; once they sign in, its tools are available right away. When asked about a server, answer from the catalog and the MCP servers list rather than looking for MCP config files in the workspace.`;

/** Most tool names listed inline per namespace in `# Tool catalog`; the rest are found via `find_tools`. */
const MAX_CATALOG_TOOLS_PER_NAMESPACE = 25;
/** Namespaces with at most this many tools render compact inline parameter signatures to avoid `find_tools` round trips. */
const COMPACT_SIG_MAX_TOOLS = 15;
// Use the same order after a reconnect, including when the list has a limit.
const toolOrder = new Intl.Collator('en', {numeric: true});

function compareToolNames(a: string, b: string): number {
  const order = toolOrder.compare(a, b);
  if (order !== 0 || a === b) return order;

  // Numeric order treats names such as t1 and t01 as equal.
  return a < b ? -1 : 1;
}

function compactType(prop: Record<string, unknown>, depth = 0): string {
  if (
    Array.isArray(prop.enum) &&
    prop.enum.length > 0 &&
    prop.enum.length <= 5
  ) {
    return prop.enum.map(v => JSON.stringify(v)).join('|');
  }

  // Too many values to list: still show that the field takes only certain values.
  if (Array.isArray(prop.enum) && prop.enum.length > 5) {
    const count = `(${prop.enum.length} options)`;

    if (typeof prop.type === 'string') return `${prop.type}${count}`;

    // Without a single type, call it a string only when every value is one.
    return prop.enum.every(v => typeof v === 'string')
      ? `string${count}`
      : `any${count}`;
  }

  const t = prop.type;

  if (t === 'array') {
    const items = prop.items as Record<string, unknown> | undefined;

    return `${items ? compactType(items, depth) : 'any'}[]`;
  }

  if (t === 'object' && depth === 0) {
    const props = prop.properties as
      | Record<string, Record<string, unknown>>
      | undefined;

    if (props && typeof props === 'object') {
      const keys = Object.keys(props);

      if (keys.length > 0 && keys.length <= 5) {
        const req = new Set(
          Array.isArray(prop.required) ? (prop.required as string[]) : [],
        );

        const fields = keys.map(
          k =>
            `${k}${req.has(k) ? '' : '?'}: ${compactType(props[k] ?? {}, depth + 1)}`,
        );

        return `{${fields.join(', ')}}`;
      }
    }
  }

  if (typeof t === 'string') return t;

  return 'any';
}

function compactSignature(name: string, tool: unknown): string {
  const schema = (tool as {spec?: {jsonSchema?: Record<string, unknown>}})?.spec
    ?.jsonSchema;

  if (!schema || typeof schema !== 'object') return name;
  const props = schema.properties as
    | Record<string, Record<string, unknown>>
    | undefined;

  if (!props || typeof props !== 'object') return `${name}()`;
  const req = new Set(
    Array.isArray(schema.required) ? (schema.required as string[]) : [],
  );

  const keys = Object.keys(props);
  if (keys.length === 0) return `${name}()`;
  const params = keys.slice(0, 8).map(k => {
    const opt = req.has(k) ? '' : '?';

    return `${k}${opt}: ${compactType(props[k] ?? {})}`;
  });

  if (keys.length > 8) params.push(`...+${keys.length - 8}`);

  return `${name}(${params.join(', ')})`;
}

/** The catalog as the context gives it: each namespace and its tools' names (with compact signatures for small namespaces). */
export function catalogContext(
  namespaces: readonly CatalogEntry[],
  hasRunScript = false,
): string {
  if (namespaces.length === 0) return 'No deferred tools are available.';

  const body = namespaces
    .map(ns => {
      const names = Object.keys(ns.tools).sort(compareToolNames);
      const shown = names.slice(0, MAX_CATALOG_TOOLS_PER_NAMESPACE);
      const extra = names.length - shown.length;
      const showSigs = names.length <= COMPACT_SIG_MAX_TOOLS;
      const formatted = showSigs
        ? shown.map(n => compactSignature(n, ns.tools[n]))
        : shown;

      const list =
        names.length === 0
          ? 'no tools'
          : extra > 0
            ? `${formatted.join(', ')}, … +${extra} more; use ${FIND_TOOLS}`
            : formatted.join(', ');

      return `- ${ns.name}${ns.summary ? ` (${ns.summary})` : ''}: ${list}`;
    })
    .sort()
    .join('\n');

  const hasSignatures = namespaces.some(ns => {
    const names = Object.keys(ns.tools);

    return names.length > 0 && names.length <= COMPACT_SIG_MAX_TOOLS;
  });

  if (hasSignatures && hasRunScript) {
    return `${body}\n\nIf a tool's full parameter signature is shown above, you can skip ${FIND_TOOLS}; still call ${FIND_TOOLS} when parameters are truncated (...+N), typed as object or shown as (N options), or before using a tool with its own script/DSL API.`;
  }

  if (hasSignatures) {
    return `${body}\n\nNote: When a tool's full parameter signature is shown above, call it directly with ${CALL_TOOL} without calling ${FIND_TOOLS} first; still call ${FIND_TOOLS} when parameters are truncated (...+N), typed as object or shown as (N options), or before using a tool with its own script/DSL API.`;
  }

  return body;
}
