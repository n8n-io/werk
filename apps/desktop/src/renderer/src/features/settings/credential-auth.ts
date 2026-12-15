import type {CredentialSummary} from '@n8n-loop/protocol/host-api/types';

export function hasCredentialAuth(c: CredentialSummary): boolean {
  return (
    c.hasKey ||
    (c.adapter === 'google-vertex' && Boolean(c.project && c.location))
  );
}

export function usableKey(c: CredentialSummary): boolean {
  return c.status !== 'error' && hasCredentialAuth(c);
}
