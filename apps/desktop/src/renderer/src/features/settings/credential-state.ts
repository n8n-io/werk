import type {CredentialSummary} from '@n8n-loop/protocol/host-api/types';

import type {StatusTone as Tone} from '@/components/status-dot';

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
      label: c.adapter === 'google-vertex' ? 'Not configured' : 'No key',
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
