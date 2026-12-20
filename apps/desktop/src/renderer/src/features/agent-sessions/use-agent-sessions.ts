import type {AgentSession} from '@n8n-werk/protocol/host-api/agent-sessions';
import type {Place} from '@n8n-werk/protocol/host-api/inputs';
import {useCallback, useEffect, useRef, useState, useLayoutEffect} from 'react';

import {local as localApi} from '@/lib/host';

export interface AgentSessionsApi {
  checkoutSessions: AgentSession[];
  allSessions: AgentSession[];
  loading: boolean;
  /** Null once the host has answered at least once. */
  error: string | null;
  reload: () => Promise<void>;
}

/** Past Claude Code and Codex sessions for `place`: both the checkout's sessions and every session on the machine. */
export function useAgentSessions(
  place: Place | null,
  active: boolean,
): AgentSessionsApi {
  const [checkoutState, setCheckoutState] = useState<{
    place: Place | null;
    items: AgentSession[];
  }>({place, items: []});

  const [allSessions, setAllSessions] = useState<AgentSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const placeRef = useRef(place);
  useLayoutEffect(() => {
    placeRef.current = place;
  });

  const latest = useRef(0);

  const reload = useCallback(async () => {
    const p = placeRef.current;
    const api = localApi();
    if (!p || !api) return;

    const id = ++latest.current;
    setLoading(true);

    try {
      const [checkout, all] = await Promise.all([
        api.listAgentSessions(p, 'checkout'),
        api.listAgentSessions(p, 'all'),
      ]);

      // A later scan (another checkout) has the say.
      if (id !== latest.current) return;
      setCheckoutState({place: p, items: checkout});
      setAllSessions(all);
      setError(null);
    } catch (err) {
      if (id === latest.current)
        setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void reload();
  }, [place, active, reload]);

  // Another checkout's sessions aren't shown, or resumed, while this one's load.
  const checkoutSessions =
    checkoutState.place === place ? checkoutState.items : [];

  return {checkoutSessions, allSessions, loading, error, reload};
}
