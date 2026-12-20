import type {ContextBreakdown} from '@n8n-werk/protocol';
import type {ModelMessage} from 'ai';

import {contextBreakdown} from '../../intelligence/context/context-breakdown.ts';
import {buildSystemPrompt} from '../../intelligence/context/system-prompt.ts';
import {toolDefinitionChars} from '../../intelligence/tool-view.ts';
import {specsOf} from '../capabilities/tools/define-tool.ts';
import {builtinTools} from '../capabilities/tools/registry.ts';

/** Breakdown for a saved conversation whose total was recorded before breakdowns existed. */
export function estimateContextBreakdown(
  messages: readonly ModelMessage[],
  contextTokens: number,
): ContextBreakdown {
  return contextBreakdown(
    {
      system: buildSystemPrompt().length,
      rules: 0,
      tools: toolDefinitionChars(specsOf(builtinTools)),
    },
    messages,
    contextTokens,
    0,
  );
}
