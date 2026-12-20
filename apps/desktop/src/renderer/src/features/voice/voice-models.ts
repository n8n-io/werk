import type {CredentialSummary} from '@n8n-loop/protocol/host-api/types';

export type VoiceProviderId = 'openai' | 'google' | 'xai';

export interface VoiceModelOption {
  /** Prefixed id stored in settings, e.g. 'openai/gpt-realtime-2.1'. */
  id: string;
  providerId: VoiceProviderId;
  providerName: string;
  /** Model id sent to the provider API, e.g. 'gpt-realtime-2.1'. */
  apiModel: string;
  name: string;
  description: string;
  badge?: string;
}

export interface VoiceSpeakerOption {
  value: string;
  label: string;
  description: string;
}

export const VOICE_PROVIDERS: readonly {
  id: VoiceProviderId;
  name: string;
}[] = [
  {id: 'openai', name: 'OpenAI'},
  {id: 'google', name: 'Google'},
  {id: 'xai', name: 'xAI'},
];

export const VOICE_MODELS: readonly VoiceModelOption[] = [
  {
    id: 'openai/gpt-realtime-2.1',
    providerId: 'openai',
    providerName: 'OpenAI',
    apiModel: 'gpt-realtime-2.1',
    name: 'GPT Realtime 2.1',
    description: 'Best tool accuracy and natural speech.',
    badge: 'Default',
  },
  {
    id: 'openai/gpt-realtime-2.1-mini',
    providerId: 'openai',
    providerName: 'OpenAI',
    apiModel: 'gpt-realtime-2.1-mini',
    name: 'GPT Realtime 2.1 Mini',
    description: 'Faster responses and lower cost.',
  },
  {
    id: 'google/gemini-live-1',
    providerId: 'google',
    providerName: 'Google',
    apiModel: 'gemini-live-1',
    name: 'Gemini Live 1',
    description: 'Fast native audio with natural interruption.',
    badge: 'Fast',
  },
  {
    id: 'google/gemini-4-live',
    providerId: 'google',
    providerName: 'Google',
    apiModel: 'gemini-4-live',
    name: 'Gemini 4 Live',
    description: 'Stable Gemini 4 native audio.',
  },
  {
    id: 'xai/grok-voice-2.0',
    providerId: 'xai',
    providerName: 'xAI',
    apiModel: 'grok-voice-2.0',
    name: 'Grok Voice 2.0',
    description: 'Fast, responsive realtime voice.',
  },
];

export const VOICES_BY_PROVIDER: Record<
  VoiceProviderId,
  readonly VoiceSpeakerOption[]
> = {
  openai: [
    {value: 'marin', label: 'Marin', description: 'Warm and clear (default)'},
    {value: 'cedar', label: 'Cedar', description: 'Calm and grounded'},
    {value: 'coral', label: 'Coral', description: 'Bright and upbeat'},
    {value: 'sage', label: 'Sage', description: 'Measured and neutral'},
    {value: 'alloy', label: 'Alloy', description: 'Balanced all-rounder'},
    {value: 'shimmer', label: 'Shimmer', description: 'Soft and light'},
  ],
  google: [
    {value: 'Puck', label: 'Puck', description: 'Upbeat and lively (default)'},
    {value: 'Kore', label: 'Kore', description: 'Firm and clear'},
    {value: 'Charon', label: 'Charon', description: 'Informative and steady'},
    {value: 'Fenrir', label: 'Fenrir', description: 'Energetic and deep'},
    {value: 'Aoede', label: 'Aoede', description: 'Breezy and conversational'},
  ],
  xai: [
    {
      value: 'Ara',
      label: 'Ara',
      description: 'Warm and conversational (default)',
    },
    {value: 'Rex', label: 'Rex', description: 'Confident and clear'},
    {value: 'Sal', label: 'Sal', description: 'Smooth and balanced'},
    {value: 'Eve', label: 'Eve', description: 'Energetic and crisp'},
  ],
};

export function hasVoiceProviderCredential(
  providerId: VoiceProviderId,
  credentials: readonly CredentialSummary[],
  availableProviders?: readonly VoiceProviderId[],
): boolean {
  if (availableProviders?.includes(providerId)) return true;

  if (providerId === 'openai') {
    return credentials.some(
      c =>
        (c.providerId === 'openai' || c.adapter === 'openai') &&
        c.authKind !== 'chatgpt-subscription' &&
        c.hasKey,
    );
  }

  if (providerId === 'google') {
    return credentials.some(
      c => (c.providerId === 'google' || c.adapter === 'google') && c.hasKey,
    );
  }

  return credentials.some(c => c.providerId === 'xai' && c.hasKey);
}

export function resolveVoiceModel(
  savedModelId: string | null | undefined,
  credentials: readonly CredentialSummary[] = [],
  availableProviders?: readonly VoiceProviderId[],
): VoiceModelOption {
  if (savedModelId) {
    const exact = VOICE_MODELS.find(m => m.id === savedModelId);
    if (exact) return exact;
  }

  for (const provider of VOICE_PROVIDERS) {
    if (
      hasVoiceProviderCredential(provider.id, credentials, availableProviders)
    ) {
      const first = VOICE_MODELS.find(m => m.providerId === provider.id);
      if (first) return first;
    }
  }

  return VOICE_MODELS[0]!;
}

export function resolveVoiceName(
  providerId: VoiceProviderId,
  savedVoiceName: string | null | undefined,
): VoiceSpeakerOption {
  const list = VOICES_BY_PROVIDER[providerId];

  if (savedVoiceName) {
    const exact = list.find(
      v => v.value.toLowerCase() === savedVoiceName.toLowerCase(),
    );

    if (exact) return exact;
  }

  return list[0]!;
}
