import type {
  UsageHourlyEntry,
  UsageHourlyReport,
  UsageReport,
  Workspace,
} from '@n8n-loop/protocol/host-api/types';
import {useEffect, useMemo, useRef, useState} from 'react';

import {host} from '@/lib/host';

import {type PricedEntry, priceEntries} from './aggregate';

/** Minimum interval between background usage refreshes when the Usage page isn't open. */
const BACKGROUND_REFRESH_MS = 15_000;

/**
 * Token use across every thread, priced. Reloads when the workspace changes, which it does as turns start and finish,
 * so today's spend keeps up with the agent. Keeps the last report while a new one loads.
 *
 * When `active` is false (only the sidebar summary card is visible), daily refetches are throttled so rapid workspace
 * updates don't repeatedly pull the full report over a remote connection, and hourly buckets are skipped altogether.
 */
export function useUsage(workspace: Workspace | null, active = false) {
  const [report, setReport] = useState<UsageReport | null>(null);
  const [hourlyReport, setHourlyReport] = useState<UsageHourlyReport | null>(
    null,
  );

  const [error, setError] = useState<string | null>(null);
  const [hourlyError, setHourlyError] = useState<string | null>(null);
  const lastFetchedAt = useRef(0);
  const wasHourlyOpen = useRef(false);
  // Key on `threads` rather than the whole workspace object so switching threads doesn't refetch the full ledger.
  const threads = workspace?.threads;

  useEffect(() => {
    if (!threads) return;
    let live = true;
    const elapsed = Date.now() - lastFetchedAt.current;
    // Fetch immediately when the Usage page opens; on initial boot wait briefly so the active thread renders first;
    // afterwards throttle background refreshes while the page is closed.
    const delay = active
      ? lastFetchedAt.current === 0
        ? 0
        : 250
      : lastFetchedAt.current === 0
        ? 400
        : Math.max(250, BACKGROUND_REFRESH_MS - elapsed);

    const timer = setTimeout(() => {
      lastFetchedAt.current = Date.now();
      host.getUsage().then(
        r => {
          if (!live) return;
          setReport(r);
          setError(null);
        },
        (err: Error) => live && setError(err.message),
      );
    }, delay);

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [threads, active]);

  useEffect(() => {
    if (!active || !threads) {
      wasHourlyOpen.current = false;

      return;
    }

    let live = true;
    const justOpened = !wasHourlyOpen.current;
    wasHourlyOpen.current = true;

    const loadHourly = () => {
      host.getUsageHourly().then(
        r => {
          if (!live) return;
          setHourlyReport(r);
          setHourlyError(null);
        },
        (err: Error) => live && setHourlyError(err.message),
      );
    };

    if (justOpened) {
      loadHourly();

      return () => {
        live = false;
      };
    }

    const timer = setTimeout(loadHourly, 250);

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, threads]);

  const entries = useMemo<PricedEntry[] | null>(
    () => (report ? priceEntries(report) : null),
    [report],
  );

  const hourlyEntries = useMemo<UsageHourlyEntry[] | null>(
    () => (hourlyReport ? hourlyReport.entries : null),
    [hourlyReport],
  );

  return {entries, hourlyEntries, error, hourlyError};
}
