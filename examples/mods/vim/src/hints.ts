// Link hints: a label on everything a pointer could press, pressed by typing it. It is what makes the whole page
// reachable by keyboard without a binding (or a selector) per button.

import {hintLabels} from './keys.ts';
import {isTyping, pressables} from './page.ts';

export interface LinkHint {
  readonly label: string;
  readonly element: HTMLElement;
  readonly left: number;
  readonly top: number;
}

export function linkHints(): readonly LinkHint[] {
  const elements = pressables();
  const labels = hintLabels(elements.length);

  return elements.map((element, at) => {
    const box = element.getBoundingClientRect();

    return {
      label: labels[at] ?? '',
      element,
      left: Math.max(2, box.left - 4),
      top: Math.max(2, box.top - 4),
    };
  });
}

/** Presses `element` as a pointer does: some of Pi's rows and menus begin at the pointer's press, not at the click. */
export function press(element: HTMLElement): void {
  element.focus({preventScroll: true});
  if (isTyping(element)) return;
  const init = {bubbles: true, cancelable: true, composed: true, button: 0};
  const pointer = {
    ...init,
    isPrimary: true,
    pointerId: 1,
    pointerType: 'mouse',
  };

  element.dispatchEvent(
    new PointerEvent('pointerdown', {...pointer, buttons: 1}),
  );

  element.dispatchEvent(new MouseEvent('mousedown', {...init, buttons: 1}));
  element.dispatchEvent(new PointerEvent('pointerup', pointer));
  element.dispatchEvent(new MouseEvent('mouseup', init));
  element.click();
}
