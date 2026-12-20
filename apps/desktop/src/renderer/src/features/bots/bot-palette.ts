import type {BotFace as BotFaceId} from '@n8n-werk/protocol/host-api/bots';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';

/**
 * Each face's colours: the lit side, the body and the shaded side of the orb, and `eyes` where the dark eyes drawn from
 * the shaded side wouldn't show.
 */
export const BOT_PALETTES: Record<
  BotFaceId,
  {name: string; light: string; mid: string; deep: string; eyes?: string}
> = {
  iris: {name: 'Iris', light: '#c2b8ff', mid: '#8f7dff', deep: '#5b4bea'},
  lagoon: {name: 'Lagoon', light: '#9af0e2', mid: '#45c3d0', deep: '#2a7fd0'},
  citrus: {name: 'Citrus', light: '#ffe79c', mid: '#ffc04f', deep: '#f5862f'},
  dusk: {name: 'Dusk', light: '#ffc1a1', mid: '#ff8a7a', deep: '#e0507f'},
  moss: {name: 'Moss', light: '#d3f29d', mid: '#8fd66a', deep: '#2f9b6b'},
  glacier: {name: 'Glacier', light: '#dcf0ff', mid: '#9fc4ff', deep: '#6a83f0'},
  rose: {name: 'Rose', light: '#ffd3de', mid: '#ff9ab5', deep: '#d4487c'},
  graphite: {
    name: 'Graphite',
    light: '#e4e7eb',
    mid: '#a9b0b9',
    deep: '#5c636d',
  },
  ember: {name: 'Ember', light: '#ffb8a3', mid: '#ff6a55', deep: '#c92f3e'},
  lemon: {name: 'Lemon', light: '#fff8c2', mid: '#ffe25a', deep: '#dba21c'},
  mint: {name: 'Mint', light: '#cffbe8', mid: '#74e2b8', deep: '#1f9e86'},
  ocean: {name: 'Ocean', light: '#9ed2ff', mid: '#3f8df0', deep: '#1c48b0'},
  plum: {name: 'Plum', light: '#f2bdf6', mid: '#c362d6', deep: '#77279b'},
  cocoa: {name: 'Cocoa', light: '#ecd0b4', mid: '#bb8a64', deep: '#6b432d'},
  midnight: {
    name: 'Midnight',
    light: '#8c98c8',
    mid: '#47538a',
    deep: '#1f2548',
    eyes: '#eef0ff',
  },
  pearl: {name: 'Pearl', light: '#ffffff', mid: '#f1ece6', deep: '#bdb2a6'},
};

/** A face's colours, Graphite for a bot without one yet. */
export const paletteOf = (
  face: BotFaceId | undefined,
): (typeof BOT_PALETTES)[BotFaceId] =>
  BOT_PALETTES[face ?? 'graphite'] ?? BOT_PALETTES.graphite;

/** The bot's colour, for what's tinted with it, such as the user's bubbles in its conversation. */
export const botColor = (face: BotFaceId | undefined): string =>
  paletteOf(face).deep;

/**
 * What a bot's face shows. `idle`: resting, blinking now and then. `working`: glancing about as it reads and acts.
 * `waiting`: wide-eyed, looking up at you. `done`: happy, until its answer is read. `asleep`: eyes closed, while it's
 * off. `stuck`: worried, never alarmed.
 */
export type BotMood =
  | 'idle'
  | 'working'
  | 'waiting'
  | 'done'
  | 'asleep'
  | 'stuck';

/** The mood its conversation calls for. */
export function moodOf(thread: ThreadSummary | undefined): BotMood {
  if (!thread) return 'idle';
  if (thread.status === 'waiting') return 'waiting';
  if (thread.status === 'running') return 'working';
  if (thread.interrupted || thread.failed) return 'stuck';
  if (thread.unread) return 'done';

  return 'idle';
}

/** Mixes two hex colours, `t` of the way from a to b. */
export function mix(a: string, b: string, t: number): string {
  const parse = (h: string) =>
    [1, 3, 5].map(i => Number.parseInt(h.slice(i, i + 2), 16));

  const [x, y] = [parse(a), parse(b)];

  return `#${x
    .map((v, i) =>
      Math.round(v + (y[i]! - v) * t)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}
