import type {FlowDecision} from '@n8n-werk/protocol/host-api/flows';

/** Sizes of the drawing, in px. Fixed, so the lines between steps need no measuring. */
export const STEP_WIDTH = 384;
export const STEP_GAP = 52;
export const HEAD_HEIGHT = 76;
const CARD_HEIGHT = 34;
/** Tasks drawn on a step; the rest are a count. */
export const SHOWN_CARDS = 3;

export interface StepBox {
  top: number;
  height: number;
}

/** Where each step goes, top to bottom, given how many tasks sit on it and whether all of them are listed. */
export function layoutSteps(steps: readonly {cards: number; all?: boolean}[]): {
  boxes: StepBox[];
  height: number;
} {
  const boxes: StepBox[] = [];
  let top = 0;

  for (const {cards, all} of steps) {
    // Past the ones shown, one more line says how many there are, or takes them away again.
    const rows =
      (all ? cards : Math.min(cards, SHOWN_CARDS)) +
      (cards > SHOWN_CARDS ? 1 : 0);

    const height = HEAD_HEIGHT + (rows > 0 ? rows * CARD_HEIGHT + 6 : 0);
    boxes.push({top, height});
    top += height + STEP_GAP;
  }

  return {boxes, height: Math.max(0, top - STEP_GAP)};
}

/** A move a task made between two steps, and how often. */
export interface PathMove {
  from: string;
  to: string;
  back: boolean;
  times: number;
}

/** The moves a task made so far, in the order it first made each one. Asking for more evidence stays on the step. */
export function pathOf(
  decisions: readonly Pick<FlowDecision, 'from' | 'to' | 'outcome'>[],
  stageIds: readonly string[],
): PathMove[] {
  const moves = new Map<string, PathMove>();

  for (const {from, to} of decisions) {
    if (to === null || to === from) continue;
    const start = stageIds.indexOf(from);
    const end = stageIds.indexOf(to);
    // A step that's no longer in the flow has nowhere to be drawn.
    if (start < 0 || end < 0) continue;
    const key = `${from}>${to}`;
    const seen = moves.get(key);
    if (seen) seen.times += 1;
    else moves.set(key, {from, to, back: end < start, times: 1});
  }

  return [...moves.values()];
}

/** An arc on the left of the steps, from the middle of one box to the middle of another. */
export function sideArc(from: StepBox, to: StepBox, lane: number): string {
  // A few lines can meet at one step: each gets an end of its own.
  const shift = (lane % 3) * 10;
  const y1 = from.top + from.height / 2 + shift;
  const y2 = to.top + to.height / 2 + shift;
  const x = -18 - lane * 16;

  const turn = y2 > y1 ? 10 : -10;

  return `M0 ${y1} H${x + 10} Q${x} ${y1} ${x} ${y1 + turn} V${y2 - turn} Q${x} ${y2} ${x + 10} ${y2} H-6`;
}
