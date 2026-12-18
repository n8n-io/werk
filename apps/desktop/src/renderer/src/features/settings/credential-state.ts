import type {CredentialSummary} from '@n8n-loop/protocol/host-api/types';

import type {StatusTone as Tone} from '@/components/status-dot';

export function isSubscriptionCredential(c: CredentialSummary): boolean {
  return (
    c.authKind === 'claude-subscription' ||
    c.authKind === 'chatgpt-subscription'
  );
}

export function subscriptionProviderFor(
  c: CredentialSummary,
): 'anthropic' | 'openai' | null {
  if (c.authKind === 'claude-subscription') return 'anthropic';
  if (c.authKind === 'chatgpt-subscription') return 'openai';

  return null;
}

export function subscriptionLabel(c: CredentialSummary): string | null {
  if (c.authKind === 'claude-subscription') return 'Claude subscription';
  if (c.authKind === 'chatgpt-subscription') return 'ChatGPT subscription';

  return null;
}

export function hasCredentialAuth(c: CredentialSummary): boolean {
  return (
    c.hasKey ||
    (c.adapter === 'google-vertex' && Boolean(c.project && c.location))
  );
}

/** What a credential's connection check says, in words and as a tone. */
export function credentialStatus(c: CredentialSummary): {
  tone: Tone;
  label: string;
  pulse?: boolean;
} {
  if (!hasCredentialAuth(c)) {
    return {
      tone: 'warn',
      label: isSubscriptionCredential(c)
        ? 'Reconnect required'
        : c.adapter === 'google-vertex'
          ? 'Not configured'
          : 'No key',
    };
  }

  switch (c.status) {
    case 'checking':
      return {tone: 'idle', label: 'Checking connection…', pulse: true};
    case 'connected':
      return {tone: 'good', label: 'Connected'};
    case 'error':
      return {tone: 'bad', label: c.statusMessage ?? 'Connection failed'};
    default:
      return {tone: 'idle', label: 'Not checked yet'};
  }
}
