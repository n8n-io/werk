import {PostHog} from 'posthog-node';

import type {TelemetrySuperProperties} from './events.ts';
import type {TelemetryAdapter} from './types.ts';

export interface PostHogNodeAdapterOptions {
  apiKey: string;
  host: string;
  /**
   * Enable automatic Node uncaughtException / unhandledRejection capture.
   * Defaults to `false` so process-level errors pass through `scrubError()`
   * and are not double-captured by raw SDK hooks.
   */
  enableExceptionAutocapture?: boolean;
  flushAt?: number;
  flushInterval?: number;
  requestTimeout?: number;
  fetchRetryCount?: number;
  shutdownTimeoutMs?: number;
}

/**
 * PostHog Node adapter implementing the provider-agnostic TelemetryAdapter contract.
 */
export function createPostHogNodeAdapter(
  options: PostHogNodeAdapterOptions,
): TelemetryAdapter {
  let enabled = true;
  let pendingCount = 0;
  let superProperties: TelemetrySuperProperties = {};

  const flushAt = Math.max(1, options.flushAt ?? 20);
  const flushIntervalMs = options.flushInterval ?? 10_000;
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 30_000;

  // Manage batching and periodic flushing ourselves via client.flush() so
  // @posthog/core's internal flushBackground() / _shutdown() never dump
  // console.error stack traces on offline, timeout, or HTTP 4xx/5xx responses,
  // while still letting PostHog retain queued batches across transient errors.
  const client = new PostHog(options.apiKey, {
    host: options.host,
    flushAt: Number.MAX_SAFE_INTEGER,
    flushInterval: 0,
    ...(options.requestTimeout !== undefined && {
      requestTimeout: options.requestTimeout,
    }),
    ...(options.fetchRetryCount !== undefined && {
      fetchRetryCount: options.fetchRetryCount,
    }),
    enableExceptionAutocapture: options.enableExceptionAutocapture ?? false,
    disableGeoip: true,
  });

  client.on('error', () => {});

  let activeFlush: Promise<void> | undefined;

  const flushQuietly = (): Promise<void> => {
    const run = (activeFlush ?? Promise.resolve()).then(async () => {
      try {
        await client.flush();
      } catch {
        // Never pollute host/CLI stderr on transient network or ingestion errors.
      }
    });

    activeFlush = run;
    void run.finally(() => {
      if (activeFlush === run) activeFlush = undefined;
    });

    return run;
  };

  const noteQueued = (): void => {
    pendingCount += 1;

    if (pendingCount >= flushAt) {
      pendingCount = 0;
      void flushQuietly();
    }
  };

  const interval =
    flushIntervalMs > 0
      ? setInterval(() => {
          if (!enabled || pendingCount === 0) return;
          pendingCount = 0;
          void flushQuietly();
        }, flushIntervalMs)
      : undefined;

  interval?.unref?.();

  return {
    name: 'posthog-node',

    async evaluateFlag(key, distinctId) {
      if (!enabled) return;
      const flags = await client.evaluateFlags(distinctId, {flagKeys: [key]});

      return flags.getFlag(key, {sendFeatureFlagEvents: false});
    },

    capture(
      event: string,
      properties: Record<string, unknown>,
      distinctId?: string,
    ): void {
      if (!enabled) return;
      client.capture({
        distinctId: distinctId || 'anonymous-host',
        event,
        properties: {
          ...superProperties,
          ...properties,
          $geoip_disable: true,
          $process_person_profile: false,
        },
        disableGeoip: true,
      });

      noteQueued();
    },

    captureException(
      error: Error,
      properties: Record<string, unknown>,
      distinctId?: string,
    ): void {
      if (!enabled) return;
      client.captureException(error, distinctId || 'anonymous-host', {
        ...superProperties,
        ...properties,
        $geoip_disable: true,
        $process_person_profile: false,
      });

      noteQueued();
    },

    identify(): void {
      // Never emit $identify or create PostHog person profiles; TelemetryClient
      // updates its in-memory distinctId so subsequent events stay linked.
    },

    reset(): void {
      // Server-side PostHog client is stateless per call.
    },

    setSuperProperties(properties: TelemetrySuperProperties): void {
      superProperties = {...superProperties, ...properties};
    },

    setEnabled(next: boolean): void {
      enabled = next;

      if (!next) {
        void client.disable();
      } else {
        void client.enable();
      }
    },

    async flush(): Promise<void> {
      pendingCount = 0;
      await flushQuietly();
    },

    async shutdown(): Promise<void> {
      if (interval) clearInterval(interval);

      let work: Promise<void> | undefined = activeFlush;

      if (enabled && pendingCount > 0) {
        pendingCount = 0;
        work = flushQuietly();
      }

      if (work) {
        let timer: ReturnType<typeof setTimeout> | undefined;

        try {
          await Promise.race([
            work,
            new Promise<void>(resolve => {
              timer = setTimeout(resolve, shutdownTimeoutMs);
              timer.unref?.();
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      }

      enabled = false;
      await client.disable().catch(() => {});
    },
  };
}
