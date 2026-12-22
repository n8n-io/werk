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
}

/**
 * PostHog Node adapter implementing the provider-agnostic TelemetryAdapter contract.
 */
export function createPostHogNodeAdapter(
  options: PostHogNodeAdapterOptions,
): TelemetryAdapter {
  let enabled = true;
  let superProperties: TelemetrySuperProperties = {};

  const client = new PostHog(options.apiKey, {
    host: options.host,
    flushAt: options.flushAt ?? 20,
    flushInterval: options.flushInterval ?? 10_000,
    enableExceptionAutocapture: options.enableExceptionAutocapture ?? false,
    disableGeoip: true,
  });

  return {
    name: 'posthog-node',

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
      await client.flush();
    },

    async shutdown(): Promise<void> {
      await client.shutdown();
    },
  };
}
