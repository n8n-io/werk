import type {App} from 'electron';

const MAX_BYTES = 32 * 1024 * 1024;
const IMPORT_PREFIXES = ['werk://import?url=', 'loop://import?url='] as const;
// Match the decoded string before any URL normalization (credentials, dot segments, extra parameters, etc.).
const DOWNLOAD =
  /^https:\/\/devhub\.services\.n8n\.cloud\/api\/loop\/sessions\/[1-9]\d*\/[1-9]\d*\/download\?expires=([1-9]\d*)&signature=[a-f0-9]{64}$/;

function downloadUrl(link: string): string {
  const prefix = IMPORT_PREFIXES.find(p => link.startsWith(p));
  if (!prefix) throw new Error('Invalid DevHub link.');
  const encoded = link.slice(prefix.length);
  const url = decodeURIComponent(encoded);
  const match = DOWNLOAD.exec(url);
  if (!match || encodeURIComponent(url) !== encoded)
    throw new Error('Invalid DevHub link.');
  const expires = Number(match[1]);
  if (!Number.isSafeInteger(expires) || expires <= Date.now() / 1000)
    throw new Error('Expired DevHub link.');

  return url;
}

async function download(link: string): Promise<Uint8Array> {
  const response = await fetch(downloadUrl(link), {
    method: 'GET',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
  });

  const type = response.headers.get('content-type')?.split(';')[0]?.trim();
  const length = response.headers.get('content-length');

  if (
    response.status !== 200 ||
    type?.toLowerCase() !== 'application/octet-stream' ||
    !response.body ||
    (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES))
  ) {
    await response.body?.cancel();
    throw new Error('Invalid DevHub response.');
  }

  // The header can be missing or wrong. Stop reading as soon as the actual bytes exceed the limit.
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();

  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.byteLength;

    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error('DevHub bundle too large.');
    }

    chunks.push(value);
  }

  if (
    !size ||
    (length !== null &&
      !response.headers.has('content-encoding') &&
      size !== Number(length))
  )
    throw new Error('Incomplete DevHub bundle.');

  return Buffer.concat(chunks, size);
}

// Only main sees the bearer URL. Hold the latest click until the import dialog mounts, including on a cold launch.
let pending: string | undefined;

export async function takeDevHubImport(): Promise<Uint8Array | null> {
  const link = pending;
  pending = undefined;
  if (!link) return null;

  try {
    return await download(link);
  } catch {
    // Network errors can include the signed URL. Never propagate them into IPC, logs or telemetry.
    throw new Error(
      "Couldn't download the Conveyor session. The link may have expired.",
    );
  }
}

/** macOS delivers open-url before ready. Windows and Linux launch another copy with the URL in argv. */
export function registerDevHubImports(
  app: App,
  argv: string[],
  wake: (hasImport: boolean) => void,
): void {
  const receive = (args: string[], relaunch = false) => {
    const link = args.find(arg =>
      /^(?:werk|loop):\/\/import(?:[/?#]|$)/.test(arg),
    );

    if (link) pending = link;
    if (link || relaunch) wake(!!link);
  };

  app.on('open-url', (event, url) => {
    event.preventDefault();
    receive([url]);
  });

  app.on('second-instance', (_event, args) => receive(args, true));
  receive(argv);
}
