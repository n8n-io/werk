import {useState} from 'react';

import type {Item} from '@/features/transcript';

/**
 * `derive` of the transcript items it reads, worked out again only when one of those changed. The transcript changes
 * with every streamed token and every tool event, while what a whole-thread scan like the edited files or the artifacts
 * depends on changes far less often; the same result is returned meanwhile, so what shows it doesn't re-render either.
 * An item it reads can also change in a way that leaves the result as it was (a subagent's item gets a new object with
 * each of its tool calls): `share` then gives back the earlier result where the new one says the same.
 */
export function useItemsDerived<T>(
  items: Item[],
  reads: (item: Item) => boolean,
  derive: (items: Item[]) => T,
  share: (earlier: T, value: T) => T = (_, value) => value,
): T {
  const [last, setLast] = useState<{read: Item[]; value: T}>(() => {
    const read = items.filter(reads);

    return {read, value: derive(read)};
  });

  if (readsSame(items, reads, last.read)) return last.value;

  const read = items.filter(reads);
  const value = share(last.value, derive(read));
  setLast({read, value});

  return value;
}

/** Whether the items `reads` keeps are `read`, the same objects in order: checked without building the list again. */
function readsSame(
  items: Item[],
  reads: (item: Item) => boolean,
  read: Item[],
): boolean {
  let n = 0;

  for (const item of items) {
    if (!reads(item)) continue;
    if (read[n] !== item) return false;
    n++;
  }

  return n === read.length;
}
