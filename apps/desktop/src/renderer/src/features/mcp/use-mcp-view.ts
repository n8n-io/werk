import type {McpRequest, McpView} from '@n8n-werk/protocol';
import {useCallback, useEffect, useRef, useState} from 'react';

import {host, local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';

// Kept across mounts so pages like New bot render their server list on the first frame instead of jumping once IPC returns.
let cachedView: McpView | null = null;

/**
 * The MCP view, kept current as servers change.
 *
 * On a remote host (web client), the host has no desktop shell to open the user's browser for OAuth sign-in, so
 * whenever a server enters `authorizing` with an `authorizationUrl`, the browser opens it in a new tab once per URL.
 */
export function useMcpView() {
  const [view, setView] = useState<McpView | null>(cachedView);
  const [error, setError] = useState<string | null>(null);
  const openedUrls = useRef(new Set<string>());

  const updateView = useCallback((next: McpView) => {
    cachedView = next;
    setView(next);
    if (local()) return;

    for (const s of next.servers) {
      const url = s.state === 'authorizing' ? s.authorizationUrl : undefined;

      if (url && !openedUrls.current.has(url)) {
        openedUrls.current.add(url);
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    }
  }, []);

  const send = useCallback(
    async (req: McpRequest) => updateView(await host.mcp(req)),
    [updateView],
  );

  /** Sends a request, showing its error instead of throwing; resolves whether it worked. */
  const run = useCallback(
    async (req: McpRequest) => {
      try {
        await send(req);
        setError(null);

        return true;
      } catch (err) {
        setError(ipcErrorMessage(err));

        return false;
      }
    },
    [send],
  );

  useEffect(() => {
    const refresh = () => void send({type: 'mcp.list'}).catch(() => {});

    refresh();

    return host.onMcpChanged(refresh);
  }, [send]);

  return {view, error, send, run};
}
