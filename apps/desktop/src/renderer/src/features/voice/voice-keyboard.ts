const INTERACTIVE_CONTROL_SELECTOR = [
  'button',
  'a[href]',
  'summary',
  '[role="button"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="menuitem"]',
  '[role="slider"]',
].join(', ');

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as Partial<HTMLElement>;
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';

  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function isInteractiveControlTarget(
  target: EventTarget | null,
): boolean {
  if (isEditableTarget(target)) return true;
  if (!target || typeof target !== 'object') return false;
  const el = target as Partial<Element>;

  return typeof el.closest === 'function'
    ? Boolean(el.closest(INTERACTIVE_CONTROL_SELECTOR))
    : false;
}

export interface VoiceKeyGuardContext {
  target: EventTarget | null;
  defaultPrevented: boolean;
  hasModal: boolean;
  capturingShortcut: boolean;
}

export function shouldHandleVoiceEscape(ctx: VoiceKeyGuardContext): boolean {
  if (ctx.defaultPrevented || ctx.hasModal || ctx.capturingShortcut) {
    return false;
  }

  return !isEditableTarget(ctx.target);
}

export function shouldHandleVoicePttDown(
  ctx: VoiceKeyGuardContext & {repeat: boolean},
): boolean {
  if (
    ctx.repeat ||
    ctx.defaultPrevented ||
    ctx.hasModal ||
    ctx.capturingShortcut
  ) {
    return false;
  }

  return !isInteractiveControlTarget(ctx.target);
}
