import type {Place} from '@n8n-werk/protocol/host-api/inputs';
import type {
  CreateHookInput,
  CreateScriptInput,
  ProjectHook,
  ProjectScript,
  ScriptRunState,
  UpdateHookInput,
  UpdateScriptInput,
} from '@n8n-werk/protocol/host-api/scripts';
import {useCallback, useEffect, useRef, useState, useLayoutEffect} from 'react';

import {local as localApi} from '@/lib/host';

export interface ScriptsApi {
  scripts: ProjectScript[];
  hooks: ProjectHook[];
  runs: Record<string, ScriptRunState>;
  error: string | null;
  available: boolean;
  createScript: (input: CreateScriptInput) => Promise<ProjectScript | null>;
  updateScript: (input: UpdateScriptInput) => Promise<ProjectScript | null>;
  deleteScript: (id: string) => Promise<void>;
  createHook: (input: CreateHookInput) => Promise<ProjectHook | null>;
  updateHook: (input: UpdateHookInput) => Promise<ProjectHook | null>;
  deleteHook: (id: string) => Promise<void>;
  run: (id: string, kind: 'script' | 'hook') => Promise<void>;
  stop: (id: string, kind: 'script' | 'hook') => Promise<void>;
}

/**
 * Project scripts, lifecycle hooks, and their live run state in `place`'s checkout.
 * Subscribes to `onScriptsChanged` for real-time output streaming and updates.
 */
export function useScripts(place: Place | null, active: boolean): ScriptsApi {
  const placeKey = place
    ? `${place.projectId}:${place.worktreeId ?? ''}:${place.placement ?? ''}`
    : '';

  const isLocal = Boolean(place && place.placement !== 'cloud');
  const [state, setState] = useState<{
    key: string;
    scripts: ProjectScript[];
    hooks: ProjectHook[];
    runs: Record<string, ScriptRunState>;
    error: string | null;
  }>({key: placeKey, scripts: [], hooks: [], runs: {}, error: null});

  const placeRef = useRef(place);
  useLayoutEffect(() => {
    placeRef.current = place;
  });

  const setError = useCallback((err: string | null) => {
    const p = placeRef.current;
    const key = p
      ? `${p.projectId}:${p.worktreeId ?? ''}:${p.placement ?? ''}`
      : '';

    setState(prev =>
      prev.key === key
        ? {...prev, error: err}
        : {key, scripts: [], hooks: [], runs: {}, error: err},
    );
  }, []);

  const latest = useRef(0);

  const reload = useCallback(async () => {
    const p = placeRef.current;
    const api = localApi();
    if (!p || p.placement === 'cloud' || !api) return;

    const seq = ++latest.current;

    try {
      const key = `${p.projectId}:${p.worktreeId ?? ''}:${p.placement ?? ''}`;
      const view = await api.listScripts(p);
      if (seq !== latest.current) return;
      setState({
        key,
        scripts: view.scripts,
        hooks: view.hooks,
        runs: view.runs,
        error: null,
      });
    } catch (err) {
      if (seq === latest.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  }, [setError]);

  useEffect(() => {
    if (active && isLocal) void reload();
  }, [placeKey, isLocal, active, reload]);

  useEffect(() => {
    const api = localApi();

    if (!active || !api || !isLocal) {
      return undefined;
    }

    return api.onScriptsChanged(payload => {
      if (payload.projectId === placeRef.current?.projectId) {
        void reload();
      }
    });
  }, [active, isLocal, place?.projectId, reload]);

  const createScript = useCallback(
    async (input: CreateScriptInput) => {
      const p = placeRef.current;
      const api = localApi();
      if (!p || !api) return null;

      try {
        const created = await api.createScript(p.projectId, input);
        void reload();

        return created;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));

        return null;
      }
    },
    [reload, setError],
  );

  const updateScript = useCallback(
    async (input: UpdateScriptInput) => {
      const p = placeRef.current;
      const api = localApi();
      if (!p || !api) return null;

      try {
        const updated = await api.updateScript(p.projectId, input);
        void reload();

        return updated;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));

        return null;
      }
    },
    [reload, setError],
  );

  const deleteScript = useCallback(
    async (id: string) => {
      const p = placeRef.current;
      const api = localApi();
      if (!p || !api) return;

      try {
        await api.deleteScript(p.projectId, id);
        void reload();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [reload, setError],
  );

  const createHook = useCallback(
    async (input: CreateHookInput) => {
      const p = placeRef.current;
      const api = localApi();
      if (!p || !api) return null;

      try {
        const created = await api.createHook(p.projectId, input);
        void reload();

        return created;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));

        return null;
      }
    },
    [reload, setError],
  );

  const updateHook = useCallback(
    async (input: UpdateHookInput) => {
      const p = placeRef.current;
      const api = localApi();
      if (!p || !api) return null;

      try {
        const updated = await api.updateHook(p.projectId, input);
        void reload();

        return updated;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));

        return null;
      }
    },
    [reload, setError],
  );

  const deleteHook = useCallback(
    async (id: string) => {
      const p = placeRef.current;
      const api = localApi();
      if (!p || !api) return;

      try {
        await api.deleteHook(p.projectId, id);
        void reload();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [reload, setError],
  );

  const run = useCallback(
    async (id: string, kind: 'script' | 'hook') => {
      const p = placeRef.current;
      const api = localApi();
      if (!p || !api) return;

      try {
        await api.runScript(p, {id, kind});
        void reload();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [reload, setError],
  );

  const stop = useCallback(
    async (id: string, kind: 'script' | 'hook') => {
      const p = placeRef.current;
      const api = localApi();
      if (!p || !api) return;

      try {
        await api.stopScript(p, {id, kind});
        void reload();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [reload, setError],
  );

  const matches = state.key === placeKey;

  return {
    scripts: matches ? state.scripts : [],
    hooks: matches ? state.hooks : [],
    runs: matches ? state.runs : {},
    error: matches ? state.error : null,
    available: Boolean(localApi() && place && place.placement !== 'cloud'),
    createScript,
    updateScript,
    deleteScript,
    createHook,
    updateHook,
    deleteHook,
    run,
    stop,
  };
}
