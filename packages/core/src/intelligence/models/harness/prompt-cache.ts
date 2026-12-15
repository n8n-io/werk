import type {ModelMessage} from 'ai';

import type {ProviderOptions} from '../model-config.ts';

/** Mark only the workspace that Loop put before the first task. Leave the saved history intact. */
export function markWorkspace(
  messages: ModelMessage[],
  options: ProviderOptions,
): ModelMessage[] {
  const first = messages[0];
  if (first?.role !== 'user' || typeof first.content === 'string')
    return messages;
  const context = first.providerOptions?.rokura;
  const at = context?.contextPrefixChars;
  if (
    context?.contextFull !== true ||
    typeof at !== 'number' ||
    !Number.isSafeInteger(at)
  )
    return messages;

  const [block, ...rest] = first.content;
  if (
    block?.type !== 'text' ||
    block.providerOptions ||
    at <= 0 ||
    at >= block.text.length ||
    !block.text.startsWith('<context>')
  )
    return messages;

  return [
    {
      ...first,
      content: [
        {...block, text: block.text.slice(0, at), providerOptions: options},
        {...block, text: block.text.slice(at)},
        ...rest,
      ],
    },
    ...messages.slice(1),
  ];
}
