import type {ContextBreakdown} from '@n8n-werk/protocol';
import type {ModelMessage} from 'ai';

import {SCRIPT_MODE_SECTION} from '../../harness/script-mode.ts';
import {contextBreakdown} from '../../intelligence/context/context-breakdown.ts';
import {buildSystemPrompt} from '../../intelligence/context/system-prompt.ts';
import {toolDefinitionChars} from '../../intelligence/tool-view.ts';
import {specsOf} from '../capabilities/tools/define-tool.ts';
import {runScriptTool} from '../capabilities/tools/run-script.ts';

const DEFAULT_TOOLS = {run_script: runScriptTool()};

/** Breakdown for a saved conversation whose total was recorded before breakdowns existed. */
export function estimateContextBreakdown(
  messages: readonly ModelMessage[],
  contextTokens: number,
): ContextBreakdown {
  return contextBreakdown(
    {
      system: buildSystemPrompt([SCRIPT_MODE_SECTION]).length,
      rules: 0,
      tools: toolDefinitionChars(specsOf(DEFAULT_TOOLS)),
    },
    messages,
    contextTokens,
    0,
  );
}
