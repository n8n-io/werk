import {Gesture} from 'monaco-editor/esm/vs/base/browser/touch';

/**
 * Monaco takes every touch in an editor to scroll it itself. For one as tall as its content, where the page scrolls
 * instead, this leaves touches to the browser: a swipe scrolls the page and a tap acts as a click.
 */
export const leaveTouchToPage = (host: HTMLElement): {dispose(): void} =>
  Gesture.ignoreTarget(host);
