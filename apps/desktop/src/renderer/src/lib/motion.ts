import {reducedMotion} from './accessibility';

export function scrollBehavior(): ScrollBehavior {
  return reducedMotion() ? 'instant' : 'smooth';
}

export function flash(el: HTMLElement): void {
  el.scrollIntoView({block: 'center', behavior: scrollBehavior()});
  if (reducedMotion()) return;
  el.animate(
    [
      {backgroundColor: 'var(--color-surface-strong)'},
      {backgroundColor: 'transparent'},
    ],
    {duration: 1400, easing: 'ease-out'},
  );
}
