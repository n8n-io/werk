import {randomUUID} from 'node:crypto';
import {mkdir, readdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

import type {
  VoiceRecordingInput,
  VoiceRecordingsInput,
  VoiceRecordingsState,
} from '@n8n-werk/protocol/host-api/ipc';

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 1024 ** 3;
const RATE = 24_000;
/** Names this module gives, so a call can never point at another file. */
const ID = /^\d{4}-\d{2}-\d{2}T[\d-]+Z-[0-9a-f]{8}$/;

/** 24 kHz mono PCM16 as a file any player opens. */
function wav(pcm: Buffer): Buffer {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([head, pcm]);
}

/** When a recording was made, from its name: marking one writes its file again, which must not keep it longer. */
function madeAt(id: string): number {
  return Date.parse(
    id
      .slice(0, 24)
      .replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z'),
  );
}

export interface VoiceRecordings {
  /** Removes what is past its time. Runs by itself after each save, but someone may never record again. */
  tidy: () => Promise<void>;
  save: (input: VoiceRecordingInput) => Promise<{id: string}>;
  manage: (input: VoiceRecordingsInput) => Promise<VoiceRecordingsState>;
}

/**
 * What voice heard and did, in a folder of this computer only the user can read. Nothing sends it anywhere. Recordings
 * go after 30 days, and the oldest go first past 1 GB.
 */
export function createVoiceRecordings({
  dir,
  reveal,
  now = Date.now,
  maxBytes = MAX_BYTES,
}: {
  dir: string;
  reveal: (dir: string) => unknown;
  now?: () => number;
  maxBytes?: number;
}): VoiceRecordings {
  /** What is in the folder, once it was read. Saving adds to it, so a full folder isn't read again for every request. */
  let known: {id: string; bytes: number; at: number}[] | null = null;

  const list = async () => {
    const names = await readdir(dir).catch(() => [] as string[]);

    const files = await Promise.all(
      names
        .filter(name => ID.test(name.replace(/\.(?:wav|json)$/, '')))
        .map(async name => {
          const info = await stat(join(dir, name)).catch(() => null);

          return {id: name.replace(/\.\w+$/, ''), bytes: info?.size ?? 0};
        }),
    );

    const byId = new Map<string, number>();
    for (const f of files) byId.set(f.id, (byId.get(f.id) ?? 0) + f.bytes);

    return Array.from(byId, ([id, bytes]) => ({
      id,
      bytes,
      at: madeAt(id),
    })).sort((a, b) => a.at - b.at);
  };

  const remove = async (id: string) => {
    await Promise.all(
      ['wav', 'json'].map(ext => rm(join(dir, `${id}.${ext}`), {force: true})),
    );
  };

  const trim = async (all: {id: string; bytes: number; at: number}[]) => {
    let total = all.reduce((n, r) => n + r.bytes, 0);
    const kept = [];

    for (const r of all) {
      if (now() - r.at <= KEEP_MS && total <= maxBytes) {
        kept.push(r);
        continue;
      }

      await remove(r.id);
      total -= r.bytes;
    }

    known = kept;
  };

  /** Reads the folder again: people can delete files there themselves. */
  const tidy = async () => trim(await list());

  const state = async (): Promise<VoiceRecordingsState> => {
    const all = await list();
    known = all;

    return {count: all.length, bytes: all.reduce((n, r) => n + r.bytes, 0)};
  };

  return {
    tidy,
    save: async ({audio, record}) => {
      await mkdir(dir, {recursive: true, mode: 0o700});
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
      const id = `${stamp}-${randomUUID().slice(0, 8)}`;
      const kept = {mode: 0o600} as const;

      const sound = wav(Buffer.from(audio, 'base64'));
      const facts = JSON.stringify(JSON.parse(record), null, 2);
      const before = known ?? (await list());
      await writeFile(join(dir, `${id}.wav`), sound, kept);
      await writeFile(join(dir, `${id}.json`), facts, kept);

      await trim([
        ...before,
        {id, bytes: sound.length + Buffer.byteLength(facts), at: madeAt(id)},
      ]);

      return {id};
    },
    manage: async input => {
      if (input.action === 'show') {
        await mkdir(dir, {recursive: true, mode: 0o700});
        await reveal(dir);
      }

      if (input.action === 'delete') {
        for (const r of await list()) await remove(r.id);
      }

      if (input.action === 'wrong' && ID.test(input.id)) {
        const file = join(dir, `${input.id}.json`);
        const record = JSON.parse(await readFile(file, 'utf8')) as object;

        await writeFile(
          file,
          JSON.stringify({...record, wrong: input.why}, null, 2),
          {mode: 0o600},
        );
      }

      return state();
    },
  };
}
