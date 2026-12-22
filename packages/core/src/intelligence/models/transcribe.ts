import {generateText, type LanguageModel} from 'ai';

import type {ProviderOptions} from './model-config.ts';

const PROMPT =
  'Transcribe the speech in this audio exactly as spoken, in its language. Reply with the transcript only. If nobody speaks, reply with nothing.';

/** The words spoken in a WAV recording, from any model that takes audio in. */
export async function transcribeAudio(opts: {
  model: LanguageModel;
  providerOptions?: ProviderOptions;
  wav: Uint8Array;
}): Promise<string> {
  const {text} = await generateText({
    model: opts.model,
    providerOptions: opts.providerOptions,
    messages: [
      {
        role: 'user',
        content: [
          {type: 'text', text: PROMPT},
          {type: 'file', data: opts.wav, mediaType: 'audio/wav'},
        ],
      },
    ],
    maxRetries: 1,
    abortSignal: AbortSignal.timeout(120_000),
  });

  return text.trim();
}
