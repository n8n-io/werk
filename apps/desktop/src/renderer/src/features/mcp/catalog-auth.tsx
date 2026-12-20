import type {McpCatalogEntry} from '@n8n-werk/protocol';
import {ChevronRightIcon} from 'lucide-react';
import {type ReactElement, useState} from 'react';

import {cn} from '@/lib/utils';

/** The token template is opt-in for this connection only, even if a token is stored. */
export function useCatalogAuth(
  disabled: boolean,
  initialId: string | null = null,
): {
  expandedId: string | null;
  expand: (id: string | null) => void;
  selectedEntry: (entry: McpCatalogEntry) => McpCatalogEntry;
  advanced: ReactElement;
  submitLabel: string;
} {
  const [expandedId, setExpandedId] = useState<string | null>(initialId);
  const [useToken, setUseToken] = useState(false);

  function expand(id: string | null) {
    setExpandedId(id);
    setUseToken(false);
  }

  function selectedEntry(entry: McpCatalogEntry): McpCatalogEntry {
    if (expandedId !== entry.id || !useToken || !entry.tokenAuth) return entry;

    return {...entry, ...entry.tokenAuth, auth: 'secret'};
  }

  const advanced = (
    <button
      type="button"
      aria-expanded={useToken}
      disabled={disabled}
      onClick={() => setUseToken(!useToken)}
      className="flex items-center gap-1 self-start type-caption text-muted-ink hover:text-ink"
    >
      <ChevronRightIcon className={cn('size-3', useToken && 'rotate-90')} />
      Advanced: Use an MCP access token
    </button>
  );

  return {
    expandedId,
    expand,
    selectedEntry,
    advanced,
    submitLabel: useToken ? 'Connect with token' : 'Sign in with OAuth',
  };
}
