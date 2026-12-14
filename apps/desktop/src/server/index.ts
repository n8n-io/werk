/**
 * The local server: the host, run in an Electron utility process instead of in main, when the `server` feature flag is
 * on. Main starts it (`src/main/server-process.ts`) and sends `start`; windows get a port each and call the host over
 * it directly. What needs Electron (dialogs, notifications, `nativeImage`, the built-in browser, hidden windows) is
 * asked of main over this process's own channel.
 *
 * Nothing here imports Electron: utility processes only have Node, and `packages/host` never needs more.
 */
import {
  adoptLoginShellPath,
  appendBundledBinToPath,
  BindingBackend,
  type BrowserControl,
  createRemoteStorage,
  type DesktopShell,
  type Host,
  hostId,
  type ImageCodec,
  openStorage,
  type PageInspector,
  type Place,
  plainCipher,
  type PortClient,
  type RemoteStorage,
  RemoteSyncWatcher,
  servePort,
  type Storage,
} from '@n8n-loop/host/desktop';
import {
  isRpcMessage,
  RpcPeer,
  type RpcPort,
} from '@n8n-loop/protocol/host-api/port-rpc';
import {localSandboxes, remoteCloudProvider} from '@n8n-loop/sandbox';
import {
  createTelemetryClient,
  NoopTelemetryAdapter,
  resolveNodeTelemetryConfig,
  type TelemetryClient,
} from '@n8n-loop/telemetry';
import {createPostHogNodeAdapter} from '@n8n-loop/telemetry/posthog-node';

import {
  CLIENT_MESSAGE,
  type MainBridgeCall,
  type ServerCall,
  type ServerPush,
  type ServerStart,
} from '../shared/bridge';

const parent = process.parentPort;
let host: Host | undefined;
let remoteWatcher: RemoteSyncWatcher | undefined;
let telemetry: TelemetryClient | undefined;
let focused = false;
const clients = new Set<PortClient>();

const main = new RpcPeer(
  {post: message => parent.postMessage(message)},
  (name, args) => answer(name as ServerCall, args),
  (name, payload) => onPush(name, payload),
);

function ask<T>(name: MainBridgeCall, ...args: unknown[]): Promise<T> {
  return main.call(name, args) as Promise<T>;
}

function tell(name: ServerPush, payload?: unknown): void {
  main.push(name, payload);
}

/** Bytes come back from main as a plain Uint8Array; the host works with Buffers. */
function buffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

const images: ImageCodec = {
  downscale: async (bytes, mediaType, fit) => {
    const small = await ask<{
      bytes: Uint8Array;
      mediaType: 'image/png' | 'image/jpeg';
    }>('downscale', bytes, mediaType, fit);

    return {bytes: buffer(small.bytes), mediaType: small.mediaType};
  },
  dataUrl: (file, edge) => ask<string | null>('dataUrl', file, edge),
};

function browserFor(threadId: string): BrowserControl {
  const call = <T>(method: keyof BrowserControl, ...args: unknown[]) =>
    ask<T>('browser', threadId, method, args);

  return {
    open: url => call('open', url),
    read: selector => call('read', selector),
    click: target => call('click', target),
    type: (target, text, submit) => call('type', target, text, submit),
    go: where => call('go', where),
    waitFor: (selector, timeoutMs) => call('waitFor', selector, timeoutMs),
    evaluate: script => call('evaluate', script),
    screenshot: async () => {
      const png = await call<Uint8Array | null>('screenshot');

      return png ? buffer(png) : null;
    },
  };
}

const inspectPage: PageInspector = opts => ask('inspectPage', opts);

const desktop: DesktopShell = {
  openPath: path => ask('openPath', path),
  trashItem: path => ask('trashItem', path),
  showItemInFolder: path => tell('showItemInFolder', path),
  openExternal: url => ask('openExternal', url),
  pickFolders: defaultPath => ask('pickFolders', defaultPath),
  pickSaveFile: (defaultPath, filter, title) =>
    ask('pickSaveFile', defaultPath, filter, title),
  pickOpenFile: filter => ask('pickOpenFile', filter),
  notify: note => tell('notify', note),
  openInBrowser: path => ask('openInBrowser', path),
  inspectPage,
  browser: {forThread: browserFor},
};

async function openServerStorage(config: ServerStart) {
  let storage: Storage;
  let remoteRaw: RemoteStorage | undefined;

  if (config.remoteStorage) {
    remoteRaw = createRemoteStorage({
      serverUrl: config.remoteStorage.serverUrl,
      token: config.remoteStorage.token,
      onUnauthorized: () => tell('accountUnauthorized'),
    });

    storage = {
      ...remoteRaw,
      workspace: new BindingBackend(
        remoteRaw.workspace,
        hostId(config.dataDir),
      ),
    };
  } else {
    // The server keeps its data in the database. Coming from files (the flag was off last launch), they're copied in
    // first and left in place, so turning the flag off again finds them.
    const opened = await openStorage(config.dataDir, true);

    if (opened.copied) {
      const {direction, count, ms} = opened.copied;
      console.error(
        `[server] copied data ${direction} in ${Math.round(ms)} ms: ${JSON.stringify(count)}`,
      );
    }

    storage = opened.storage;
  }

  return {storage, remoteRaw};
}

let starting = false;

async function start(config: ServerStart): Promise<void> {
  if (host || starting) return;
  starting = true;
  focused = config.focused;
  appendBundledBinToPath(process.env);
  // Packaged, the server starts from launchd's bare PATH like main does; the last launch's PATH is used meanwhile.
  if (config.shellPathCache)
    adoptLoginShellPath(process.env, config.shellPathCache);

  const [{storage, remoteRaw}, {createHost}] = await Promise.all([
    openServerStorage(config),
    import('@n8n-loop/host/create-host'),
  ]);

  const telemetryConfig = resolveNodeTelemetryConfig({
    isProduction: !process.env.ELECTRON_RENDERER_URL,
  });

  const telemetryAdapter =
    telemetryConfig.enabled && telemetryConfig.posthogKey
      ? createPostHogNodeAdapter({
          apiKey: telemetryConfig.posthogKey,
          host: telemetryConfig.posthogHost,
        })
      : new NoopTelemetryAdapter();

  telemetry = createTelemetryClient({
    adapter: telemetryAdapter,
    superProperties: {
      runtime: 'desktop-server',
      env: telemetryConfig.env,
      ...(config.app?.version ? {app_version: config.app.version} : {}),
      platform: process.platform,
      arch: process.arch,
    },
    enabled: telemetryConfig.enabled,
    aiObservabilityEnabled: telemetryConfig.aiObservabilityEnabled,
  });

  telemetry.setDefaultDistinctId(hostId(config.dataDir));

  // Use uncaughtExceptionMonitor so Node preserves default fatal crash behavior.
  process.on('uncaughtExceptionMonitor', err => {
    telemetry?.captureError(err, {
      error_source: 'utility_server',
      handled: false,
    });
  });

  process.on('unhandledRejection', err => {
    telemetry?.captureError(err, {
      error_source: 'utility_server',
      handled: false,
    });
  });

  if (config.account?.id) {
    telemetry.identify(config.account.id, {
      email: config.account.email,
      name: config.account.name,
    });
  }

  const built = await createHost({
    storage,
    env: {
      dataDir: config.dataDir,
      homeDir: config.homeDir,
      ...(config.legacyDataDirs && {legacyDataDirs: config.legacyDataDirs}),
      cipher: plainCipher,
      images,
      sandboxes: localSandboxes('auto'),
      telemetry,
      ...(config.remoteStorage && {
        cloudProvider: remoteCloudProvider({
          serverUrl: config.remoteStorage.serverUrl,
          token: config.remoteStorage.token,
          onUnauthorized: () => tell('accountUnauthorized'),
        }),
      }),
      desktop,
      app: config.app,
      appSkillsDir: config.appSkillsDir,
      ...((config.featureFlags || config.remoteStorage) && {
        featureFlags: {
          ...(config.remoteStorage && {cloud: true}),
          ...config.featureFlags,
        },
      }),
    },
  });

  if (config.remoteStorage && !built.context.settings.featureFlag('cloud')) {
    await built.context.settings.update({featureFlags: {cloud: true}});
  }

  // Terminal tabs live in main with their shells; the host only ever tells it to close some.
  built.context.places = {
    closePlace: (place: Place) => tell('closePlace', place),
    closeProject: (projectId: string) => tell('closeProject', projectId),
  };

  built.context.windowFocus(focused);
  host = built;

  // Keep Electron main's telemetry client aligned with the user's Privacy setting.
  tell('telemetryEnabled', built.context.settings.telemetryEnabled);
  built.events.subscribe(name => {
    if (name === 'settingsChanged') {
      tell('telemetryEnabled', built.context.settings.telemetryEnabled);
    }
  });

  if (config.remoteStorage && remoteRaw) {
    const rawForWatch = remoteRaw;
    remoteWatcher?.stop();
    remoteWatcher = new RemoteSyncWatcher({
      serverUrl: config.remoteStorage.serverUrl,
      token: config.remoteStorage.token,
      origin: rawForWatch.origin,
      onUnauthorized: () => tell('accountUnauthorized'),
      onChange: scope => {
        rawForWatch.invalidateCache(scope);

        if (typeof scope === 'object' && 'threadId' in scope) {
          if (!built.context.threads.running(scope.threadId)) {
            built.context.threads.discard(scope.threadId);

            if (built.context.store.activeThreadId === scope.threadId) {
              built.context.broadcastSession();
            }
          }

          built.context.broadcastWorkspace();

          return;
        }

        void built.context
          .syncFromDisk()
          .then(() => built.context.broadcastWorkspace())
          .catch(() => {});
      },
    });

    remoteWatcher.start();
  }

  tell('ready');
  // Connect MCP servers ahead of the first message, once the window has had its first calls answered.
  setTimeout(() => void built.context.mcp.start().catch(() => {}), 1_000);
}

function onPush(name: string, payload: unknown): void {
  if (name === 'start')
    start(payload as ServerStart).catch((err: unknown) => {
      // Main restarts the server after a while; report the error first so the window can show it if retries keep failing.
      console.error('[server] could not start:', err);
      telemetry?.captureError(err, {error_source: 'startup', handled: false});
      void telemetry?.shutdown().catch(() => {});
      let message = 'The local server failed to start.';

      if (err instanceof Error && err.message) {
        message = err.message;
      } else if (err != null && String(err).trim()) {
        message = String(err);
      }

      tell('startError', message);
      setImmediate(() => process.exit(1));
    });
  else if (name === 'windowFocus') {
    focused = payload as boolean;
    host?.context.windowFocus(focused);
  } else if (name === 'notificationClicked')
    host?.context.notificationClicked(payload as string);
}

async function answer(name: ServerCall, args: unknown[]): Promise<unknown> {
  if (!host) throw new Error('The server has not started yet.');

  switch (name) {
    case 'placeFolders':
      return host.context.placeFolders(args[0] as Place);
    case 'runningJobs':
      return host.context.threads.runningJobs();
    case 'dispose':
      remoteWatcher?.stop();
      remoteWatcher = undefined;
      for (const client of clients) client.close();
      clients.clear();
      await host.dispose(args[0] as number | undefined);
      await telemetry?.shutdown().catch(() => {});

      return null;
    default:
      throw new Error(`Unknown call: ${String(name)}.`);
  }
}

/** A window's port: its calls go to the host, and the host's pushes come back on it. */
function connect(port: Electron.MessagePortMain): void {
  const built = host;

  if (!built) {
    port.close();

    return;
  }

  const wire: RpcPort = {post: message => port.postMessage(message)};
  const client = servePort(
    wire,
    built.dispatcher(() => ({}) as never),
    built.events,
    () => built.context.store.activeThreadId,
  );

  clients.add(client);
  port.on('message', e => client.receive(e.data));
  port.on('close', () => {
    client.close();
    clients.delete(client);
  });

  port.start();
}

parent.on('message', e => {
  const data = e.data as unknown;

  if ((data as {t?: unknown} | null)?.t === CLIENT_MESSAGE) {
    const [port] = e.ports;
    if (port) connect(port);

    return;
  }

  if (isRpcMessage(data)) main.receive(data);
});
