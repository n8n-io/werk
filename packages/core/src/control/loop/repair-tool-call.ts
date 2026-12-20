import {CALL_TOOL} from '@n8n-werk/protocol';
import {
  InvalidToolInputError,
  NoSuchToolError,
  type ToolCallRepairFunction,
  type ToolSet,
} from 'ai';

import type {ToolNamespace} from '../capabilities/tools/tool-catalog.ts';

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isHexDigit = (ch: string | undefined): boolean =>
  ch !== undefined && /^[0-9a-fA-F]$/.test(ch);

const VALID_ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't']);

/** Strips optional surrounding markdown code fences (e.g. ```json ... ```). */
function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i.exec(trimmed);

  return match ? match[1]!.trim() : trimmed;
}

/** Finds the index of the next non-whitespace character at or after `from`, or -1. */
function nextNonWsIndex(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!;
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') return i;
  }

  return -1;
}

/**
 * Deterministic single-pass JSON syntax repair for common model mistakes:
 * trailing commas, raw control characters in strings, invalid backslash escapes,
 * and unescaped double quotes inside string values.
 */
function repairJsonSyntax(text: string): string {
  const stack: Array<{kind: '{' | '['; expectKey: boolean}> = [];
  let inString = false;
  let stringIsKey = false;
  let out = '';

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;

    if (!inString) {
      if (ch === '"') {
        const top = stack.at(-1);
        inString = true;
        stringIsKey = top?.kind === '{' && top.expectKey;
        out += ch;
        continue;
      }

      if (ch === '{') {
        stack.push({kind: '{', expectKey: true});
        out += ch;
        continue;
      }

      if (ch === '[') {
        stack.push({kind: '[', expectKey: false});
        out += ch;
        continue;
      }

      if (ch === '}' || ch === ']') {
        stack.pop();
        out += ch;
        continue;
      }

      if (ch === ':') {
        const top = stack.at(-1);
        if (top?.kind === '{') top.expectKey = false;
        out += ch;
        continue;
      }

      if (ch === ',') {
        const nextIdx = nextNonWsIndex(text, i + 1);
        const nextCh = nextIdx === -1 ? undefined : text[nextIdx];
        // Drop trailing commas before `}` or `]`.
        if (nextCh === '}' || nextCh === ']') continue;
        const top = stack.at(-1);
        if (top?.kind === '{') top.expectKey = true;
        out += ch;
        continue;
      }

      out += ch;
      continue;
    }

    // Inside a JSON string literal.
    if (ch === '\\') {
      const next = text[i + 1];

      if (next !== undefined && VALID_ESCAPES.has(next)) {
        out += ch + next;
        i++;
        continue;
      }

      if (
        next === 'u' &&
        isHexDigit(text[i + 2]) &&
        isHexDigit(text[i + 3]) &&
        isHexDigit(text[i + 4]) &&
        isHexDigit(text[i + 5])
      ) {
        out += text.slice(i, i + 6);
        i += 5;
        continue;
      }

      // Invalid escape (e.g. `\s` or `\'` in a regex) - escape the backslash itself.
      out += '\\\\';
      continue;
    }

    const code = ch.charCodeAt(0);

    if (code < 0x20) {
      if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else if (ch === '\b') out += '\\b';
      else if (ch === '\f') out += '\\f';
      else out += `\\u${code.toString(16).padStart(4, '0')}`;
      continue;
    }

    if (ch === '"') {
      const nextIdx = nextNonWsIndex(text, i + 1);
      const nextCh = nextIdx === -1 ? undefined : text[nextIdx];
      const top = stack.at(-1);

      let canClose = false;

      if (!top) {
        canClose = nextCh === undefined;
      } else if (stringIsKey) {
        canClose = nextCh === ':';
      } else if (top.kind === '{') {
        if (nextCh === '}') {
          canClose = true;
        } else if (nextCh === ',') {
          const afterCommaIdx = nextNonWsIndex(text, nextIdx + 1);
          const afterCommaCh =
            afterCommaIdx === -1 ? undefined : text[afterCommaIdx];

          canClose = afterCommaCh === '"' || afterCommaCh === '}';
        }
      } else {
        canClose = nextCh === ']' || nextCh === ',';
      }

      if (canClose) {
        inString = false;
        stringIsKey = false;
        out += '"';
      } else {
        out += '\\"';
      }

      continue;
    }

    out += ch;
  }

  return out;
}

/**
 * Attempts deterministic, zero-LLM repair of a raw tool-call JSON input string.
 * Returns normalized valid JSON for an object payload, or `undefined` if it cannot be repaired.
 */
/** Skip character-by-character JSON syntax repair above this length to avoid stalling on degenerate payloads. */
const MAX_REPAIR_INPUT_CHARS = 512_000;

export function repairJsonInput(raw: string, depth = 0): string | undefined {
  if (depth > 2 || raw.length > MAX_REPAIR_INPUT_CHARS) return undefined;
  const cleaned = stripCodeFences(raw);
  if (!cleaned) return undefined;

  // First try parsing as-is: handles code-fenced JSON and double-encoded JSON string payloads.
  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (typeof parsed === 'string') return repairJsonInput(parsed, depth + 1);
    if (isPlainObject(parsed)) return JSON.stringify(parsed);

    return undefined;
  } catch {
    // Fall through to deterministic syntax repair.
  }

  const candidate = repairJsonSyntax(cleaned);

  try {
    const parsed: unknown = JSON.parse(candidate);
    if (typeof parsed === 'string') return repairJsonInput(parsed, depth + 1);
    if (isPlainObject(parsed)) return JSON.stringify(parsed);
  } catch {
    // Unrecoverable malformed JSON.
  }

  return undefined;
}

interface RepairToolCallOptions {
  /** Deferred tool namespaces reachable via `call_tool`, checked when a model calls a deferred tool directly. */
  deferred?: () => readonly ToolNamespace[];
  /** Model-facing -> internal tool name map (when a provider renames tools). */
  names?: Readonly<Record<string, string>>;
}

/**
 * Resolves a direct tool name (bare like `show_page`, or qualified like `display.show_page` / `display/show_page` /
 * `display:show_page`) against deferred namespaces. Returns null when zero or multiple namespaces match.
 */
function lookupToolAlias(
  aliases: Readonly<Record<string, string>> | undefined,
  lowerWanted: string,
): string | undefined {
  if (!aliases) return undefined;
  if (lowerWanted in aliases) return aliases[lowerWanted];

  for (const [k, v] of Object.entries(aliases)) {
    if (k.toLowerCase() === lowerWanted) return v;
  }

  return undefined;
}

function resolveDeferredTool(
  rawName: string,
  namespaces: readonly ToolNamespace[],
): {namespace: string; tool: string} | null {
  const trimmed = rawName.trim();
  if (!trimmed) return null;

  const sep = /[./:]/.exec(trimmed);

  if (sep && sep.index > 0 && sep.index < trimmed.length - 1) {
    const nsWanted = trimmed.slice(0, sep.index).toLowerCase();
    const toolWanted = trimmed.slice(sep.index + 1).toLowerCase();
    const ns = namespaces.find(
      n =>
        n.name.toLowerCase() === nsWanted ||
        n.aliases?.some(a => a.toLowerCase() === nsWanted),
    );

    if (ns) {
      const aliased = lookupToolAlias(ns.toolAliases, toolWanted);
      const targetTool = (aliased ?? toolWanted).toLowerCase();
      const matchedTool = Object.keys(ns.tools).find(
        t => t.toLowerCase() === targetTool,
      );

      if (matchedTool) return {namespace: ns.name, tool: matchedTool};
    }
  }

  const wanted = trimmed.toLowerCase();
  const matches: Array<{namespace: string; tool: string}> = [];

  for (const ns of namespaces) {
    const aliased = lookupToolAlias(ns.toolAliases, wanted);
    const target = (aliased ?? wanted).toLowerCase();
    const matchedTool = Object.keys(ns.tools).find(
      t => t.toLowerCase() === target,
    );

    if (matchedTool) matches.push({namespace: ns.name, tool: matchedTool});
  }

  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/**
 * Deterministic `streamText` tool-call repair handler (no extra LLM calls).
 * Respects and returns model-facing tool names as present in `tools`, and rewrites direct calls to uniquely
 * matching deferred catalog tools (e.g. `show_page`) into `call_tool`.
 */
export function createRepairToolCall(
  opts?: RepairToolCallOptions,
): ToolCallRepairFunction<ToolSet> {
  return async ({toolCall, tools, error}) => {
    if (NoSuchToolError.isInstance(error)) {
      const wanted = toolCall.toolName.trim().toLowerCase();
      const legacyDirect = wanted.startsWith('loop_')
        ? `werk_${wanted.slice('loop_'.length)}`
        : undefined;

      const matched = Object.keys(tools).find(
        name =>
          name.toLowerCase() === wanted ||
          (legacyDirect !== undefined && name.toLowerCase() === legacyDirect),
      );

      if (matched && matched !== toolCall.toolName) {
        const repairedInput = repairJsonInput(toolCall.input);

        return {
          ...toolCall,
          toolName: matched,
          ...(repairedInput ? {input: repairedInput} : {}),
        };
      }

      if (opts?.deferred) {
        const callToolName = Object.keys(tools).find(
          name => (opts.names?.[name] ?? name) === CALL_TOOL,
        );

        if (!callToolName) return null;

        const resolved = resolveDeferredTool(
          toolCall.toolName,
          opts.deferred(),
        );

        if (!resolved) return null;

        let args: unknown;

        if (toolCall.input.trim() === '') {
          args = {};
        } else {
          const repairedInput = repairJsonInput(toolCall.input);
          if (!repairedInput) return null;
          args = JSON.parse(repairedInput);
        }

        return {
          ...toolCall,
          toolName: callToolName,
          input: JSON.stringify({
            namespace: resolved.namespace,
            tool: resolved.tool,
            arguments: args,
          }),
        };
      }

      return null;
    }

    if (InvalidToolInputError.isInstance(error)) {
      const repaired = repairJsonInput(toolCall.input);
      if (!repaired || repaired === toolCall.input) return null;

      return {
        ...toolCall,
        input: repaired,
      };
    }

    return null;
  };
}
