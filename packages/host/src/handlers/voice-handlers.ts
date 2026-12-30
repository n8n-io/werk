import {checkVoiceWork, planVoiceWork} from '@n8n-werk/core';
import type {
  VoiceRealtimeConnectInput,
  VoiceRealtimeConnectResult,
  VoiceRealtimeSessionInput,
  VoiceRealtimeSessionResult,
  VoiceWorkCheckInput,
  VoiceWorkPlan,
  VoiceWorkPlanInput,
  VoiceWorkVerdict,
} from '@n8n-werk/protocol/host-api/ipc';

import type {AppContext} from '../app-context';
import {quickThreadModel} from '../thread-model';

const DEFAULT_REALTIME_MODELS = [
  'gpt-realtime-2.1',
  'gpt-realtime',
  'gpt-realtime-2.1-mini',
  'gpt-realtime-mini',
  'gpt-4o-realtime-preview',
] as const;

const DEFAULT_GEMINI_LIVE_MODEL = 'gemini-live-1';
const DEFAULT_XAI_VOICE_MODEL = 'grok-voice-2.0';
const UPSTREAM_FETCH_TIMEOUT_MS = 15_000;

// Cache the last working realtime model per endpoint so reconnects don't waste a 404/400 round-trip.
const resolvedRealtimeModels = new Map<string, string>();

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

function extractApiError(
  providerLabel: string,
  status: number,
  body: string,
): string {
  try {
    const parsed = JSON.parse(body) as {error?: {message?: string}};
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // Plain-text error body; fall through.
  }

  const trimmed = body.trim();
  if (trimmed) return trimmed.slice(0, 240);

  return `${providerLabel} request failed (${status}).`;
}

function toWebSocketBase(httpUrl: string): string {
  return httpUrl.replace(/\/+$/, '').replace(/^http/i, 'ws');
}

export function voiceHandlers(
  ctx: AppContext,
  opts?: {fetchTimeoutMs?: number},
) {
  const fetchTimeoutMs = opts?.fetchTimeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS;

  const workModel = (threadId: string | null, careful: boolean) => {
    if (!ctx.settings.featureFlag('voiceControl')) {
      throw new Error(
        'Voice control is disabled. Turn on the Voice control feature flag in Settings → Feature flags.',
      );
    }

    const resolved = quickThreadModel(ctx, threadId ?? undefined, careful);

    if (!resolved)
      throw new Error('There is no model to use. Add one in Settings.');

    return resolved;
  };

  return {
    voiceWorkPlan: async ({
      careful,
      threadId,
      ...input
    }: VoiceWorkPlanInput): Promise<VoiceWorkPlan> => {
      const {model, providerOptions} = workModel(threadId, careful);

      return planVoiceWork({model, providerOptions, ...input});
    },

    voiceWorkCheck: async ({
      threadId,
      ...input
    }: VoiceWorkCheckInput): Promise<VoiceWorkVerdict> => {
      const {model, providerOptions} = workModel(threadId, true);

      return checkVoiceWork({model, providerOptions, ...input});
    },

    voiceRealtimeConnect: async (
      input: VoiceRealtimeConnectInput,
    ): Promise<VoiceRealtimeConnectResult> => {
      if (!ctx.settings.featureFlag('voiceControl')) {
        throw new Error(
          'Voice control is disabled. Turn on the Voice control feature flag in Settings → Feature flags.',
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
            ? 'Voice control requires an OpenAI API key — ChatGPT subscriptions do not support OpenAI Realtime. Add an OpenAI API key in Settings → Models or set OPENAI_API_KEY.'
            : 'No OpenAI API key found. Add an OpenAI key in Settings → Models or set OPENAI_API_KEY.',
        );
      }

      const url = realtimeCallsUrl(conn.baseURL);
      const cached = !input.model ? resolvedRealtimeModels.get(url) : undefined;
      const candidates = input.model
        ? [input.model]
        : cached
          ? [cached, ...DEFAULT_REALTIME_MODELS.filter(m => m !== cached)]
          : [...DEFAULT_REALTIME_MODELS];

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
          signal: AbortSignal.timeout(fetchTimeoutMs),
        });

        const text = await res.text();

        if (res.ok) {
          if (!input.model) resolvedRealtimeModels.set(url, model);

          return {sdp: text, model};
        }

        lastError = extractApiError('OpenAI Realtime', res.status, text);
        const hasFallback = i < candidates.length - 1;

        if (hasFallback && isModelUnavailable(res.status, text)) {
          if (cached === model) resolvedRealtimeModels.delete(url);
          continue;
        }

        throw new Error(lastError);
      }

      throw new Error(lastError);
    },

    voiceRealtimeSession: async (
      input: VoiceRealtimeSessionInput,
    ): Promise<VoiceRealtimeSessionResult> => {
      if (!ctx.settings.featureFlag('voiceControl')) {
        throw new Error(
          'Voice control is disabled. Turn on the Voice control feature flag in Settings → Feature flags.',
        );
      }

      if (input.provider === 'google') {
        const conn = ctx.settings.googleConnection();

        if (!conn) {
          throw new Error(
            'No Google API key found. Add a Google API key in Settings → Models or set GEMINI_API_KEY.',
          );
        }

        const model = input.model?.trim() || DEFAULT_GEMINI_LIVE_MODEL;
        const rawBase = (
          conn.baseURL ?? 'https://generativelanguage.googleapis.com'
        )
          .replace(/\/+$/, '')
          .replace(/\/v1(?:beta|alpha)?$/i, '');

        const now = Date.now();
        const res = await fetch(rawBase + '/v1alpha/auth_tokens', {
          method: 'POST',
          headers: {
            'x-goog-api-key': conn.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            uses: 1,
            expireTime: new Date(now + 30 * 60_000).toISOString(),
            newSessionExpireTime: new Date(now + 2 * 60_000).toISOString(),
          }),
          signal: AbortSignal.timeout(fetchTimeoutMs),
        });

        const text = await res.text();

        if (!res.ok) {
          throw new Error(extractApiError('Gemini Live', res.status, text));
        }

        let token = '';

        try {
          const parsed = JSON.parse(text) as {name?: string};
          token = parsed.name ?? '';
        } catch {
          // Fall through to missing-token error below.
        }

        if (!token) {
          throw new Error('Gemini Live did not return an ephemeral token.');
        }

        const wsUrl =
          toWebSocketBase(rawBase) +
          '/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained?access_token=' +
          encodeURIComponent(token);

        return {provider: 'google', model, wsUrl};
      }

      const conn = ctx.settings.xaiConnection();

      if (!conn) {
        throw new Error(
          'No xAI API key found. Add an xAI API key in Settings → Models or set XAI_API_KEY.',
        );
      }

      const model = input.model?.trim() || DEFAULT_XAI_VOICE_MODEL;
      const base = (conn.baseURL ?? 'https://api.x.ai/v1').replace(/\/+$/, '');

      const res = await fetch(base + '/realtime/client_secrets', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + conn.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({expires_after: {seconds: 300}}),
        signal: AbortSignal.timeout(fetchTimeoutMs),
      });

      const text = await res.text();

      if (!res.ok) {
        throw new Error(extractApiError('xAI Realtime', res.status, text));
      }

      let secret = '';

      try {
        const parsed = JSON.parse(text) as {
          value?: string;
          client_secret?: {value?: string};
        };

        secret = parsed.value ?? parsed.client_secret?.value ?? '';
      } catch {
        // Fall through to missing-secret error below.
      }

      if (!secret) {
        throw new Error('xAI Realtime did not return a client secret.');
      }

      return {
        provider: 'xai',
        model,
        wsUrl:
          toWebSocketBase(base) +
          '/realtime?model=' +
          encodeURIComponent(model),
        protocols: ['xai-client-secret.' + secret],
      };
    },
  };
}
