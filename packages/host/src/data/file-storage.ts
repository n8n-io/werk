import {join} from 'node:path';

import {FileThreadLog} from '../stores/workspace/thread-log';
import {WorkspaceFile} from '../stores/workspace/workspace-file';
import {withDocSyncTracking} from './doc-sync-meta';
import {FileDocuments, FileEntryLog} from './file-documents';
import {DocumentScratchpadStorage} from './scratchpad-storage';
import type {Storage} from './storage';

export {FileDocuments} from './file-documents';

/** Everything as files in the data folder, where the app has always kept them. */
export function fileStorage(dataDir: string): Storage {
  const documents = withDocSyncTracking(new FileDocuments(dataDir));

  return {
    workspace: new WorkspaceFile(dataDir),
    threadLog: new FileThreadLog(join(dataDir, 'threads')),
    documents,
    scratchpad: new DocumentScratchpadStorage(documents),
    logs: new FileEntryLog(dataDir),
    close: () => Promise.resolve(),
  };
}
