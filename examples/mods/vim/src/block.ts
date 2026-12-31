// The cursor's block: one element over the character, inverting what is painted under it. It never draws the letter
// itself: a copy can't be kept on the page's own to the pixel (the page rounds where it paints a line, differently from
// line to line), and an emoji has none.
//
// It stands in the scroller, beside the text and moved with it. Pinned to the window it would only chase the text: the
// Mac app scrolls on a thread of its own, and for as long as the script hadn't heard of it the block stood off its
// letter, with nothing the script could measure to say so. What is left to follow is the text moving in the scroller.

/** How long the character must have stood still before the block stops looking where it is, in ms. */
const STILL_MS = 400;

let block: HTMLElement | undefined;
let stop: AbortController | undefined;
/** The scroller given a `position` for the block, taken back with it. */
let positioned: HTMLElement | undefined;

/** Puts the block over the character of `range`, in `scroller`: what scrolls it. `lost` is told once its text is gone. */
export function drawBlock(
  range: Range,
  scroller: HTMLElement,
  lost: () => void,
): void {
  stop?.abort();
  stop = new AbortController();
  const {signal} = stop;
  const element = block ?? document.createElement('div');

  if (block === undefined) {
    element.className = 'vim-mod-block';
    element.dataset.werkMod = 'vim';
    element.setAttribute('aria-hidden', 'true');
    block = element;
  }

  // The scroller has to be what the block is placed in, or it would stay as the text scrolls.
  if (positioned !== undefined && positioned !== scroller) restore();

  if (getComputedStyle(scroller).position === 'static') {
    scroller.style.position = 'relative';
    positioned = scroller;
  }

  if (element.parentElement !== scroller) scroller.append(element);
  let left = Number.parseFloat(element.style.left) || 0;
  let top = Number.parseFloat(element.style.top) || 0;
  let sized = '';

  /** Whether the block moved. */
  const place = (): boolean => {
    const box = [...range.getClientRects()].find(each => each.width > 0.5);
    element.hidden = box === undefined;
    if (box === undefined) return false;
    // Where the block would be at the scroller's own start, whichever end it counts from.
    const at = element.getBoundingClientRect();
    const [startLeft, startTop] = [at.left - left, at.top - top];
    // On whole pixels of the screen, as the page paints its text: its edges stay sharp.
    const snap = (length: number) =>
      Math.round(length * devicePixelRatio) / devicePixelRatio;

    const [toLeft, toTop] = [
      snap(box.left) - startLeft,
      snap(box.top) - startTop,
    ];

    const size = `${snap(box.right) - snap(box.left)}px ${snap(box.bottom) - snap(box.top)}px`;
    if (
      Math.abs(toLeft - left) < 0.1 &&
      Math.abs(toTop - top) < 0.1 &&
      size === sized
    )
      return false;
    [left, top, sized] = [toLeft, toTop, size];
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    [element.style.width = '', element.style.height = ''] = size.split(' ');

    return true;
  };

  // Text slides into place by animations, which tell no one where it is: look at each frame until it stands still.
  let following = false;
  let movedAt = 0;

  const follow = () => {
    movedAt = performance.now();
    if (following) return;
    following = true;

    const frame = () => {
      if (signal.aborted) return;
      if (place()) movedAt = performance.now();
      following = performance.now() - movedAt < STILL_MS;
      if (following) requestAnimationFrame(frame);
    };

    requestAnimationFrame(frame);
  };

  const moved = () => {
    place();
    follow();
  };

  moved();
  const on = {capture: true, passive: true, signal} as const;
  // Rows skipped while out of view are laid out as they come near, which moves the ones below.
  window.addEventListener('scroll', follow, on);
  window.addEventListener('resize', moved, on);
  for (const event of [
    'animationstart',
    'animationend',
    'transitionrun',
    'transitionend',
  ] as const)
    window.addEventListener(event, follow, on);
  // The text's size changes as an answer streams in or a run unfolds, and rows come and go.
  const sizes = new ResizeObserver(moved);
  for (const child of scroller.children)
    if (child !== element) sizes.observe(child);
  sizes.observe(scroller);
  // A range whose text was taken out of the page closes up.
  const rows = new MutationObserver(() =>
    range.collapsed ? lost() : follow(),
  );

  rows.observe(scroller, {childList: true, subtree: true, characterData: true});
  signal.addEventListener('abort', () => {
    sizes.disconnect();
    rows.disconnect();
  });
}

function restore(): void {
  if (positioned !== undefined) positioned.style.position = '';
  positioned = undefined;
}

export function hideBlock(): void {
  restore();
  stop?.abort();
  stop = undefined;
  block?.remove();
  block = undefined;
}
