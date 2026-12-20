import {join} from 'node:path';

import {previewHandler} from '@n8n-werk/host/desktop';
import {PREVIEW_SCHEME} from '@n8n-werk/protocol/host-api/preview';
import {protocol} from 'electron';

import {pageThumbnail} from './preview-thumbs';

/** Before the app is ready: lets previews load as their own origins, apart from the app's page. */
export function registerPreviewScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PREVIEW_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        // Video and audio play from it, seeking with byte ranges.
        stream: true,
      },
    },
  ]);
}

export interface RemotePreviewAuth {
  serverUrl: string;
  token: string;
  /** When true, a local host is running: serve from local disk first and only fall back to remote on 404. */
  localFirst?: boolean;
}

/** Serves saved previews, attachments and pending pages on the preview scheme, with thumbnails from a hidden window. */
export function handlePreviews(
  threadDir: (threadId: string) => string,
  stageDir: () => string | undefined,
  remote?: () => RemotePreviewAuth | null,
): void {
  // An installed app has the design kit's files beside it (electron-builder's extraResources); a dev build reads
  // them from the packages instead.
  const kitDir = process.resourcesPath
    ? join(process.resourcesPath, 'kit')
    : undefined;

  const localHandler = previewHandler(
    threadDir,
    pageThumbnail,
    kitDir,
    stageDir,
  );

  protocol.handle(PREVIEW_SCHEME, async req => {
    const conn = remote?.();

    if (!conn) return localHandler(req);

    if (conn.localFirst) {
      const localRes = await localHandler(req);
      if (localRes.status !== 404) return localRes;
    }

    const url = new URL(req.url);
    const target = `${conn.serverUrl}/_preview/${url.host}${url.pathname}${url.search}`;
    const res = await fetch(target, {
      headers: {authorization: `Bearer ${conn.token}`},
      redirect: 'follow',
    });

    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  });
}
