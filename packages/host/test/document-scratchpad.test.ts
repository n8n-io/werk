import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate} from 'node:timers/promises';

import {MemoryDocuments} from '../src/data/memory-storage.ts';
import {DocumentScratchpadStorage} from '../src/data/scratchpad-storage.ts';

test('concurrent first writes wait for the initial document read', async () => {
  const documents = new MemoryDocuments();
  const seed = new DocumentScratchpadStorage(documents);
  await seed.upsertEntry({padId: 'pad', key: 'seed'});

  const read = documents.read.bind(documents);

  documents.read = async name => {
    const text = await read(name);
    await setImmediate();

    return text;
  };

  const storage = new DocumentScratchpadStorage(documents);
  await Promise.all([
    storage.upsertEntry({padId: 'pad', key: 'one'}),
    storage.appendEntry({padId: 'pad', content: 'two'}),
  ]);

  const reopened = new DocumentScratchpadStorage(documents);
  const snapshot = await reopened.snapshot();
  assert.equal(snapshot.entries.length, 3);
  assert.deepEqual(await storage.listPads(), snapshot.pads);
});

test('failed writes are invisible to queued reads and subsequent writes', async () => {
  const documents = new MemoryDocuments();
  const storage = new DocumentScratchpadStorage(documents);
  const input = {padId: 'pad', key: 'key'};
  const original = await storage.upsertEntry({...input, content: 'original'});
  const write = documents.write.bind(documents);

  documents.write = async () => {
    documents.write = write;
    await setImmediate();
    throw new Error('write failed');
  };

  const failed = storage.upsertEntry({...input, content: 'not persisted'});
  const queued = storage.readEntries(input);
  await assert.rejects(failed, /write failed/);
  assert.deepEqual(await queued, [original]);

  await storage.upsertPad({id: 'other'});
  const reopened = new DocumentScratchpadStorage(documents);
  assert.deepEqual(await reopened.readEntries(input), [original]);
});
