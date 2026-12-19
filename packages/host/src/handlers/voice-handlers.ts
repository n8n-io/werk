import type {
  VoiceRealtimeConnectInput,
  VoiceRealtimeConnectResult,
} from '@n8n-loop/protocol/host-api/ipc';

import type {AppContext} from '../app-context';

const DEFAULT_REALTIME_MODELS = [
  'gpt-realtime-2.1',
  'gpt-realtime',
  'gpt-realtime-mini',
  'gpt-4o-realtime-preview',
] as const;

function realtimeCallsUrl(baseURL?: string): string {
  const base = (baseURL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');

  return `${base}/realtime/calls`;
}

function isModelUnavailable(status: number, body: string): boolean {
  if (status === 404) return true;
  if (
    status === 400 &&
    /model|not_found|does not exist|unsupported/i.test(body)
  )
    return true;

  return false;
}

function extractApiError(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body) as {error?: {message?: string}};
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // Plain-text error body; fall through.
  }

  const trimmed = body.trim();
  if (trimmed) return trimmed.slice(0, 240);

  return `OpenAI Realtime request failed (${status}).`;
}

export function voiceHandlers(ctx: AppContext) {
  return {
    voiceRealtimeConnect: async (
      input: VoiceRealtimeConnectInput,
    ): Promise<VoiceRealtimeConnectResult> => {
      if (!ctx.settings.featureFlag('voiceControl')) {
        throw new Error(
          'Voice control is disabled. Turn on the Voice control feature flag in Settings -> Feature flags.',
        );
      }

      const conn = ctx.settings.openaiConnection();

      if (!conn) {
        const hasChatGptSub =
          ctx.settings.credentials?.some(
            c => c.authKind === 'chatgpt-subscription',
          ) ?? false;

        throw new Error(
          hasChatGptSub
            ? 'Voice control requires an OpenAI API key - ChatGPT subscriptions do not support OpenAI Realtime. Add an OpenAI API key in Settings -> Models or set OPENAI_API_KEY.'
            : 'No OpenAI API key found. Add an OpenAI key in Settings -> Models or set OPENAI_API_KEY.',
        );
      }

      const candidates = input.model
        ? [input.model]
        : [...DEFAULT_REALTIME_MODELS];

      const url = realtimeCallsUrl(conn.baseURL);
      const outputModalities = input.outputModalities ?? ['text'];
      let lastError = 'Could not connect to OpenAI Realtime.';

      for (let i = 0; i < candidates.length; i++) {
        const model = candidates[i]!;
        const sessionConfig: Record<string, unknown> = {
          type: 'realtime',
          model,
          output_modalities: outputModalities,
        };

        if (outputModalities.includes('audio')) {
          sessionConfig.audio = {
            output: {
              voice: input.voice ?? 'marin',
            },
          };
        }

        const form = new FormData();
        form.set('sdp', input.sdp);
        form.set('session', JSON.stringify(sessionConfig));

        const res = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${conn.apiKey}`,
          },
          body: form,
        });

        const text = await res.text();
        if (res.ok) return {sdp: text, model};

        lastError = extractApiError(res.status, text);
        const hasFallback = i < candidates.length - 1;
        if (hasFallback && isModelUnavailable(res.status, text)) continue;

        throw new Error(lastError);
      }

      throw new Error(lastError);
    },
  };
}
