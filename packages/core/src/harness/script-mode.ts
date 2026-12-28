import type {ToolProvider} from '../control/capabilities/providers.ts';
import {
  nativeReadTools,
  type Tools,
} from '../control/capabilities/tools/registry.ts';
import {runScriptTool} from '../control/capabilities/tools/run-script.ts';
import type {ToolNamespace} from '../control/capabilities/tools/tool-catalog.ts';
import type {PromptSection} from '../intelligence/context/system-prompt.ts';

const SCRIPT_ONLY_GUIDANCE =
  'Use `run_script` (always with a short `title`) for file operations, image viewing (`fs.readImage`), shell commands, and multi-step MCP tasks. Minimize round-trips: chain discovery and reads in the same script (e.g. `fs.list`/`fs.search` then immediately `Promise.all` read/extract the matching files) instead of spending separate turns to list and then read.';

const NATIVE_READ_GUIDANCE =
  'Use `read_file`, `search`, and `list_files` directly for simple workspace reads. Batch independent direct calls in one reply; use `run_script` for chained or bulk reads (e.g. discover paths then extract just what matters), file changes, shell commands, and multi-step MCP tasks. Always give scripts a short `title`.';

const SCRIPT_MODE_BODY = [
  'For MCP lists, filters, counts, and calculations, fetch the data inside `run_script` with `await call(namespace, tool, args)`, even for one page. Use `call_tool` for a small direct lookup.',
  'Keep raw results in `state` and keep returns compact: when reading multiple files in one script, slice or extract only the relevant sections/signatures rather than returning whole files verbatim. Inspect actual fields before calculating. A missing field is not an empty list. Follow cursors only for the requested records. Reuse pages you already fetched.',
  'Use `files` on `run_script` for large/backtick-heavy writes, `fs.readRanges` for slices of large files, and `{optional: true}` on speculative reads, lists, and searches.',
  'For compacted or past thread history, use `history` inside `run_script` (chain search + read in one script, and return the relevant excerpts rather than guessing regexes over unseen prose; use JS filtering when the format is known, e.g. JSON/JSONL): `history.search(pattern, {threadId?, role?, tool?, newestFirst?, limit?})` -> `Array<{turn, step, role, tool?, toolCallId?, line}>` (newest-first), `history.list({turn?, threadId?, offset?, limit?, tail?})` -> `{totalTurns, turns}` or `{turn, totalSteps, steps}`, `history.read({toolCallId, threadId?})` -> `{turn, step, toolCallId, tool, input, output}` (`input` is the args object, `output` is the raw unclipped string), `history.read({turn, steps?, threadId?, includeToolResults?})` -> string.',
].join('\n');

/** System prompt guidance for script mode (`run_script`). */
export const SCRIPT_MODE_SECTION: PromptSection = {
  slot: 'mcp',
  title: 'Script mode',
  body: `${SCRIPT_ONLY_GUIDANCE}\n${SCRIPT_MODE_BODY}`,
};

const NATIVE_READ_SECTION: PromptSection = {
  ...SCRIPT_MODE_SECTION,
  body: `${NATIVE_READ_GUIDANCE}\n${SCRIPT_MODE_BODY}`,
};

/** Add guidance for the tools this request actually exposes (including explicit child tool sets). */
export function scriptModeSections(
  tools: Tools,
  sections?: PromptSection[],
): PromptSection[] | undefined {
  if (
    !tools.run_script ||
    sections?.some(s => s.title === SCRIPT_MODE_SECTION.title)
  )
    return sections;

  const native = Object.entries(nativeReadTools).every(
    ([name, tool]) => tools[name] === tool,
  );

  return [
    ...(sections ?? []),
    native ? NATIVE_READ_SECTION : SCRIPT_MODE_SECTION,
  ];
}

/**
 * Script mode: `run_script` with its guidance. `namespaces` are the services its scripts can call, `liveNamespaces` the
 * ones connected since the session started.
 */
export function scriptModeProvider(
  opts: {
    namespaces?: readonly ToolNamespace[];
    nativeReadTools?: boolean;
    liveNamespaces?: () => readonly ToolNamespace[];
  } = {},
): ToolProvider {
  return {
    tools: {
      ...(opts.nativeReadTools && nativeReadTools),
      run_script: runScriptTool({
        namespaces: [...(opts.namespaces ?? [])],
        ...(opts.liveNamespaces && {liveNamespaces: opts.liveNamespaces}),
      }),
    },
    sections: [
      opts.nativeReadTools ? NATIVE_READ_SECTION : SCRIPT_MODE_SECTION,
    ],
  };
}
