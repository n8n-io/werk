import type {TelemetrySuperProperties, TelemetryUserTraits} from './events.ts';
import {scrubProperties} from './scrub.ts';
import type {TelemetryAdapter} from './types.ts';

export type BrowserClient = Pick<
  typeof import('posthog-js').posthog,
  | 'init'
  | 'capture'
  | 'captureException'
  | 'identify'
  | 'reset'
  | 'register'
  | 'opt_in_capturing'
  | 'opt_out_capturing'
>;

export interface PostHogBrowserAdapterOptions {
  apiKey: string;
  host: string;
  /** Persistent anonymous host ID (e.g. `host_<uuid>`) so desktop installs stay one person across updates. */
  bootstrapDistinctId?: string;
  /** Start opted out until settings confirm opt-in. */
  optOutByDefault?: boolean;
}

/**
 * PostHog Browser adapter implementing the provider-agnostic TelemetryAdapter contract.
 * Disables DOM autocapture and session recording so UI text / repo names are never scraped.
 */
export function createPostHogBrowserAdapter(
  options: PostHogBrowserAdapterOptions,
  load: () => Promise<BrowserClient> = async () =>
    (await import('posthog-js')).posthog,
): TelemetryAdapter {
  let client: BrowserClient | undefined;
  let pending: Promise<void> | undefined;
  let enabled = !options.optOutByDefault;
  let optedIn = false;
  let bootstrapDistinctId = options.bootstrapDistinctId;
  let pendingSuperProperties: TelemetrySuperProperties = {};

  const init = (posthog: BrowserClient) => {
    posthog.init(options.apiKey, {
      api_host: options.host,
      defaults: '2025-05-24',
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      capture_exceptions: true,
      disable_session_recording: true,
      disable_surveys: true,
      disable_external_dependency_loading: true,
      persistence: 'localStorage',
      opt_out_capturing_by_default: options.optOutByDefault ?? false,
      ...(bootstrapDistinctId && {
        bootstrap: {
          distinctID: bootstrapDistinctId,
          isIdentifiedID: false,
        },
      }),
      before_send: event => {
        if (!enabled || !event) return null;

        if (event.properties) {
          event.properties = scrubProperties(event.properties);
        }

        return event;
      },
    });

    if (Object.keys(pendingSuperProperties).length > 0) {
      posthog.register(pendingSuperProperties as Record<string, unknown>);
    }
  };

  const start = () => {
    if (client) {
      if (optedIn) client.opt_in_capturing();

      return;
    }

    if (pending) return;
    const request = load()
      .then(posthog => {
        if (pending !== request || !enabled) return;
        init(posthog);
        client = posthog;
        if (optedIn) client.opt_in_capturing();
      })
      .catch(() => {
        if (pending === request) pending = undefined;
      });

    pending = request;
  };

  const run = (action: (posthog: BrowserClient) => void) => {
    if (!enabled) return;

    if (client) {
      action(client);

      return;
    }

    if (!pending) start();
    const request = pending;
    void request
      ?.then(() => {
        if (enabled && request === pending && client) action(client);
      })
      .catch(() => {});
  };

  if (enabled) start();

  return {
    name: 'posthog-browser',

    capture(event: string, properties: Record<string, unknown>): void {
      run(posthog => posthog.capture(event, properties));
    },

    captureException(error: Error, properties: Record<string, unknown>): void {
      run(posthog => posthog.captureException(error, properties));
    },

    identify(userId: string, traits?: TelemetryUserTraits): void {
      if (!userId) return;
      run(posthog =>
        posthog.identify(userId, {
          ...(traits?.email && {email: traits.email}),
          ...(traits?.name && {name: traits.name}),
          ...(traits?.provider && {auth_provider: traits.provider}),
        }),
      );
    },

    reset(): void {
      if (client) client.reset();
      else run(posthog => posthog.reset());
    },

    setSuperProperties(properties: TelemetrySuperProperties): void {
      pendingSuperProperties = {...pendingSuperProperties, ...properties};
      client?.register(pendingSuperProperties as Record<string, unknown>);
    },

    setDefaultDistinctId(distinctId: string): void {
      if (!distinctId) return;
      bootstrapDistinctId = distinctId;
    },

    setEnabled(next: boolean): void {
      enabled = next;
      optedIn = next;

      if (next) {
        start();
      } else {
        pending = undefined;
        client?.opt_out_capturing();
      }
    },

    async flush(): Promise<void> {
      await pending;
    },

    async shutdown(): Promise<void> {
      // Nothing to tear down in browser.
    },
  };
}
