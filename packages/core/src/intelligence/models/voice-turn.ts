import type {
  VoiceThinkInput,
  VoiceThinkResult,
} from '@n8n-werk/protocol/host-api/ipc';
import {
  generateText,
  jsonSchema,
  type LanguageModel,
  type ModelMessage,
  tool,
  type ToolSet,
} from 'ai';

import {withTimeout} from '../../shared/signal.ts';
import type {ProviderOptions} from './model-config.ts';
import {withUsage} from './usage/meter.ts';

const THINK_TIMEOUT_MS = 15_000;

function toModelMessages(
  messages: VoiceThinkInput['messages'],
): ModelMessage[] {
  return messages.map((message): ModelMessage => {
    if (message.role === 'user') return {role: 'user', content: message.text};

    if (message.role === 'tool') {
      return {
        role: 'tool',
        content: message.results.map(r => ({
          type: 'tool-result' as const,
          toolCallId: r.id,
          toolName: r.name,
          output: {type: 'text' as const, value: r.output},
        })),
      };
    }

    return {
      role: 'assistant',
      content: [
        ...(message.text ? [{type: 'text' as const, text: message.text}] : []),
        ...message.calls.map(c => ({
          type: 'tool-call' as const,
          toolCallId: c.id,
          toolName: c.name,
          input: c.args,
        })),
      ],
    };
  });
}

/** One decision about what someone said out loud: the tools to call, or the answer. The caller runs the tools. */
export async function thinkVoiceTurn(opts: {
  model: LanguageModel;
  providerOptions?: ProviderOptions;
  instructions: string;
  messages: VoiceThinkInput['messages'];
  tools: VoiceThinkInput['tools'];
  abortSignal?: AbortSignal;
}): Promise<VoiceThinkResult> {
  const tools: ToolSet = Object.fromEntries(
    opts.tools.map(t => [
      t.name,
      tool({
        description: t.description,
        inputSchema: jsonSchema<Record<string, unknown>>(t.parameters),
      }),
    ]),
  );

  const result = await withUsage({feature: 'voice'}, () =>
    generateText({
      model: opts.model,
      providerOptions: opts.providerOptions,
      system: opts.instructions,
      messages: toModelMessages(opts.messages),
      tools,
      maxOutputTokens: 2000,
      maxRetries: 1,
      abortSignal: withTimeout(opts.abortSignal, THINK_TIMEOUT_MS),
    }),
  );

  return {
    text: result.text.trim(),
    calls: result.toolCalls.map(c => ({
      id: c.toolCallId,
      name: c.toolName,
      args:
        c.input && typeof c.input === 'object' && !Array.isArray(c.input)
          ? (c.input as Record<string, unknown>)
          : {},
    })),
  };
}
