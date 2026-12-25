import {gunzipSync} from 'node:zlib';

import {decodeWire, encodeWire} from '@n8n-werk/protocol/host-api/wire';

import {
  createRemoteStorage,
  dispatchStorageRpc,
  serializeStorageRpcError,
} from '../src/data/remote-storage.ts';
import type {Storage} from '../src/data/storage.ts';

/** The account server in front of `storage`, without the network. `answer` can lose a reply by throwing. */
export function overRpc(
  storage: Storage,
  {
    knows = () => true,
    answer = r => r,
  }: {
    knows?: (op: string) => boolean;
    answer?: (response: Response, op: string) => Response;
  } = {},
): Storage {
  return createRemoteStorage({
    serverUrl: 'https://account.test',
    token: 't',
    cacheTtlMs: 0,
    fetch: (async (_url: string, init: RequestInit) => {
      const zipped =
        (init.headers as Record<string, string>)['content-encoding'] === 'gzip';

      const text = zipped
        ? gunzipSync(Buffer.from(init.body as Uint8Array)).toString('utf8')
        : String(init.body);

      const {op, args} = JSON.parse(text) as {op: string; args: unknown[]};
      let response: Response;

      try {
        if (!knows(op)) throw new Error(`Unknown storage RPC operation: ${op}`);
        const decoded = decodeWire(args) as unknown[];
        const value = await dispatchStorageRpc(storage, op, decoded);
        response = Response.json({ok: true, value: encodeWire(value ?? null)});
      } catch (err) {
        response = Response.json(serializeStorageRpcError(err));
      }

      return answer(response, op);
    }) as unknown as typeof fetch,
  });
}
