import {scriptModeSections} from '../harness/script-mode.ts';
import {buildSystemPrompt} from '../intelligence/context/system-prompt.ts';
import {assembleTools, type ToolProvider} from './capabilities/providers.ts';
import {nativeReadTools, type Tools} from './capabilities/tools/registry.ts';
import {runScriptTool} from './capabilities/tools/run-script.ts';
import {catalogTools} from './capabilities/tools/tool-catalog.ts';

/** Where a tool sent with every request comes from. */
type ToolGroup = 'built-in' | 'loop' | 'catalog';

interface ToolInfo {
  name: string;
  description: string;
  schema: unknown;
}

/** What every model request starts with, before the conversation: the system prompt and the tool definitions. */
export interface RequestPreamble {
  system: string;
  /** Sent with every request. */
  tools: (ToolInfo & {group: ToolGroup})[];
  /** Deferred tools, by namespace: listed by name in the context, loaded when the model looks them up. */
  catalog: {
    name: string;
    summary?: string;
    instructions?: string;
    tools: ToolInfo[];
  }[];
}

/**
 * The system prompt and tool definitions a session with these extra tools sends with each model call, and the tools
 * it can reach through the catalog, for showing what the model sees. The context the session adds lives in the
 * conversation's user messages.
 */
export function requestPreamble(extra: ToolProvider): RequestPreamble {
  const catalog = catalogTools(extra.deferred ?? []);
  const info = (
    name: string,
    t: {description: string; jsonSchema: unknown},
  ): ToolInfo => ({
    name,
    description: t.description,
    schema: t.jsonSchema,
  });

  const defaultBuiltins: Tools = extra.tools.run_script
    ? {}
    : {
        run_script: runScriptTool({
          namespaces: extra.deferred ?? [],
          ...(extra.liveDeferred && {liveNamespaces: extra.liveDeferred}),
        }),
      };

  const tools = assembleTools(extra, defaultBuiltins, true);
  const sections = scriptModeSections(tools, extra.sections);

  const group = (name: string): ToolGroup => {
    if (
      name === 'run_script' ||
      (Object.hasOwn(nativeReadTools, name) &&
        nativeReadTools[name] === tools[name])
    )
      return 'built-in';

    return Object.hasOwn(catalog, name) ? 'catalog' : 'loop';
  };

  return {
    system: buildSystemPrompt(sections, undefined, {catalog: true}),
    tools: Object.entries(tools).map(([name, t]) => ({
      ...info(name, t.spec),
      group: group(name),
    })),
    catalog: (extra.deferred ?? []).map(ns => ({
      name: ns.name,
      ...(ns.summary ? {summary: ns.summary} : {}),
      ...(ns.instructions ? {instructions: ns.instructions} : {}),
      tools: Object.entries(ns.tools).map(([name, t]) => info(name, t.spec)),
    })),
  };
}
