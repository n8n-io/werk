import type {
  TelemetryErrorContext,
  TelemetryEventMap,
  TelemetryEventName,
  TelemetrySuperProperties,
} from './events.ts';

export interface TelemetryCaptureOptions {
  /** Explicit person/install identifier (primarily used on server/host processes). */
  distinctId?: string;
}

/**
 * Low-level provider adapter interface. Implement this to plug in PostHog,
 * Sentry, OpenTelemetry, Amplitude, or any other analytics/error backend.
 */
export interface TelemetryAdapter {
  readonly name: string;
  evaluateFlag?(
    key: string,
    distinctId: string,
  ): Promise<string | boolean | undefined>;
  capture(
    event: string,
    properties: Record<string, unknown>,
    distinctId?: string,
  ): void;
  captureException(
    error: Error,
    properties: Record<string, unknown>,
    distinctId?: string,
  ): void;
  identify(userId: string): void;
  reset(): void;
  setSuperProperties(properties: TelemetrySuperProperties): void;
  setEnabled(enabled: boolean): void;
  setDefaultDistinctId?(distinctId: string): void;
  flush(): Promise<void>;
  shutdown(): Promise<void>;
}

/**
 * Provider-agnostic telemetry client used across core, host, desktop, and server.
 */
export interface TelemetryClient {
  track<E extends TelemetryEventName>(
    event: E,
    properties: TelemetryEventMap[E],
    options?: TelemetryCaptureOptions,
  ): void;
  captureError(
    error: unknown,
    context: TelemetryErrorContext,
    options?: TelemetryCaptureOptions,
  ): void;
  identify(userId: string): void;
  reset(): void;
  setSuperProperties(properties: TelemetrySuperProperties): void;
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
  /** Silent evaluation for a desktop install, never an account or anonymous fallback. */
  evaluateInstallFlag?(
    key: string,
    installId: string,
  ): Promise<string | boolean | undefined>;
  setDefaultDistinctId(distinctId: string): void;
  flush(): Promise<void>;
  shutdown(): Promise<void>;
}

export class NoopTelemetryAdapter implements TelemetryAdapter {
  readonly name = 'noop';
  capture(): void {}
  captureException(): void {}
  identify(): void {}
  reset(): void {}
  setSuperProperties(): void {}
  setEnabled(): void {}
  async flush(): Promise<void> {}
  async shutdown(): Promise<void> {}
}

/**
 * Fan-out adapter so multiple providers (e.g. PostHog + Sentry or OTel) can run
 * side-by-side without changing any instrumentation callsites.
 */
export class CompositeTelemetryAdapter implements TelemetryAdapter {
  readonly name: string;
  private readonly adapters: TelemetryAdapter[];

  constructor(adapters: TelemetryAdapter[]) {
    this.adapters = adapters;
    this.name = adapters.map(a => a.name).join('+') || 'composite';
  }

  capture(
    event: string,
    properties: Record<string, unknown>,
    distinctId?: string,
  ): void {
    for (const adapter of this.adapters) {
      try {
        adapter.capture(event, properties, distinctId);
      } catch {
        // Telemetry must never crash the app.
      }
    }
  }

  captureException(
    error: Error,
    properties: Record<string, unknown>,
    distinctId?: string,
  ): void {
    for (const adapter of this.adapters) {
      try {
        adapter.captureException(error, properties, distinctId);
      } catch {
        // Telemetry must never crash the app.
      }
    }
  }

  identify(userId: string): void {
    for (const adapter of this.adapters) {
      try {
        adapter.identify(userId);
      } catch {
        // Ignore adapter errors.
      }
    }
  }

  reset(): void {
    for (const adapter of this.adapters) {
      try {
        adapter.reset();
      } catch {
        // Ignore adapter errors.
      }
    }
  }

  setSuperProperties(properties: TelemetrySuperProperties): void {
    for (const adapter of this.adapters) {
      try {
        adapter.setSuperProperties(properties);
      } catch {
        // Ignore adapter errors.
      }
    }
  }

  setEnabled(enabled: boolean): void {
    for (const adapter of this.adapters) {
      try {
        adapter.setEnabled(enabled);
      } catch {
        // Ignore adapter errors.
      }
    }
  }

  setDefaultDistinctId(distinctId: string): void {
    for (const adapter of this.adapters) {
      try {
        adapter.setDefaultDistinctId?.(distinctId);
      } catch {
        // Ignore adapter errors.
      }
    }
  }

  async flush(): Promise<void> {
    await Promise.allSettled(this.adapters.map(a => a.flush()));
  }

  async shutdown(): Promise<void> {
    await Promise.allSettled(this.adapters.map(a => a.shutdown()));
  }
}
