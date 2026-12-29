import type {ToolProvider} from '../control/capabilities/providers.ts';
import {runScriptTool} from '../control/capabilities/tools/run-script.ts';
import type {ToolNamespace} from '../control/capabilities/tools/tool-catalog.ts';
import type {PromptSection} from '../intelligence/context/system-prompt.ts';

const SCRIPT_MODE_BODY = [
  'Use `run_script` (always with a short `title`) for file operations, image viewing (`fs.readImage`), shell commands, and multi-step MCP tasks. Minimize round-trips: chain discovery and reads in the same script (e.g. `fs.list`/`fs.search` then immediately `Promise.all` read/extract the matching files) instead of spending separate turns to list and then read.',
  'For MCP lists, filters, counts, and calculations, fetch the data inside `run_script` with `await call(namespace, tool, args)`, even for one page. Use `call_tool` for a small direct lookup.',
  'Keep raw results in `state` and keep returns compact: when reading multiple files in one script, slice or extract only the relevant sections/signatures rather than returning whole files verbatim. Inspect actual fields before calculating. A missing field is not an empty list. Follow cursors only for the requested records. Reuse pages you already fetched.',
  'Use `files` on `run_script` for large/backtick-heavy writes, `fs.readRanges` for slices of large files, and `{optional: true}` on speculative reads, lists, and searches.',
  'For compacted or past thread history, use `history` inside `run_script` (chain search + read in one script, and return the relevant excerpts rather than guessing regexes over unseen prose; use JS filtering when the format is known, e.g. JSON/JSONL): `history.search(pattern, {threadId?, role?, tool?, newestFirst?, limit?})` -> `Array<{turn, step, role, tool?, toolCallId?, line}>` (newest-first), `history.list({turn?, threadId?, offset?, limit?, tail?})` -> `{totalTurns, turns}` or `{turn, totalSteps, steps}`, `history.read({toolCallId, threadId?})` -> `{turn, step, toolCallId, tool, input, output}` (`input` is the args object, `output` is the raw unclipped string), `history.read({turn, steps?, threadId?, includeToolResults?})` -> string.',
].join('\n');

/** System prompt guidance for script mode (`run_script`). */
export const SCRIPT_MODE_SECTION: PromptSection = {
  slot: 'mcp',
  title: 'Script mode',
  body: SCRIPT_MODE_BODY,
};

const PYTHON_SECTION: PromptSection = {
  ...SCRIPT_MODE_SECTION,
  body:
    'Prefer run_script with title and python for read-only workspace exploration. Python subset: read(path) returns text, ls(dir) returns paths, grep(text, dir) returns literal matches. Directory defaults to ".". Use positional arguments. Variables persist in this session. End with an expression, not return. Use JavaScript code for everything else.\n' +
    SCRIPT_MODE_BODY,
};

const LUAU_SECTION: PromptSection = {
  ...SCRIPT_MODE_SECTION,
  body:
    'Prefer run_script with title and luau for read-only workspace exploration. Luau helpers: read(path) returns text, ls(dir) returns paths, grep(text, dir) returns literal matches. Directory defaults to ".". Put persistent JSON-compatible values in state. Use return for one result. Use JavaScript code for everything else.\n' +
    SCRIPT_MODE_BODY,
};

/**
 * Script mode: `run_script` with its guidance. `namespaces` are the services its scripts can call, `liveNamespaces` the
 * ones connected since the session started.
 */
export function scriptModeProvider(
  opts: {
    namespaces?: readonly ToolNamespace[];
    repl?: 'python' | 'luau';
    liveNamespaces?: () => readonly ToolNamespace[];
  } = {},
): ToolProvider {
  return {
    tools: {
      run_script: runScriptTool({
        repl: opts.repl,
        namespaces: [...(opts.namespaces ?? [])],
        ...(opts.liveNamespaces && {liveNamespaces: opts.liveNamespaces}),
      }),
    },
    sections: [
      opts.repl
        ? {python: PYTHON_SECTION, luau: LUAU_SECTION}[opts.repl]
        : SCRIPT_MODE_SECTION,
    ],
  };
}
