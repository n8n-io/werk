/**
 * One look for every floating list in the app: action menus, selects, search selects, settings pickers and command
 * pickers like the sidebar's branch picker. Change a dropdown's feel here, not in the component that uses it.
 */

/** The soft, wide lift every floating panel shares. */
export const floatShadowClass =
  "shadow-[0_8px_28px_rgba(20,20,40,0.12),0_1px_3px_rgba(0,0,0,0.06)]";

/** The floating panel: rounded, outlined, lifted with a soft shadow. */
export const menuPopupClass = `
  max-h-(--available-height) min-w-44 max-w-80 origin-(--transform-origin) overflow-y-auto rounded-(--radius-md) border border-hairline bg-surface p-1 text-ink ${floatShadowClass} outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0 data-closed:zoom-out-95
`.trim();

/**
 * A row in the panel. Icons sit muted and the row turns ink when highlighted (by keyboard or pointer).
 *
 * Highlight any row or button with `bg-floor-hover` (hover, keyboard focus) or `bg-selected` (selected, open, checked),
 * never a surface colour like `bg-surface-card` or `bg-surface-soft`. Those are see-through tints, so they show on
 * whatever is underneath; a surface colour is nearly the same shade as the panels in dark mode and all but vanishes.
 */
export const menuItemClass =
  "relative flex h-7.5 w-full cursor-default items-center gap-2.5 rounded-(--radius-xs) px-2 text-left type-small text-body-strong outline-hidden select-none data-highlighted:bg-floor-hover data-highlighted:text-ink data-active:bg-floor-hover data-active:text-ink data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:text-muted-ink [&_svg:not([class*='size-'])]:size-3.5 [&_[data-mod-icon]]:pointer-events-none [&_[data-mod-icon]]:shrink-0 [&_[data-mod-icon=mono]]:text-muted-ink [&_[data-mod-icon]:not([class*='size-'])]:size-3.5";

/** Added to a row that destroys something, e.g. Forget or Delete. */
export const menuItemDangerClass =
  "text-danger data-highlighted:text-danger data-highlighted:bg-error-soft [&_svg]:text-danger";

/** Room on the right for the check of a chosen row. */
export const menuCheckableClass = "pr-8";

/** The check on the right of a chosen row, in the accent. */
export const menuCheckClass =
  "pointer-events-none absolute right-2 flex items-center justify-center [&_svg]:text-attention-ink! [&_svg]:size-3.5";

/** A quiet section heading, e.g. "Branches". */
export const menuLabelClass =
  "px-2 pt-2 pb-1 type-caption font-medium text-muted-soft select-none";

/** Muted text at the end of a row, e.g. "default" or a shortcut. */
export const menuMetaClass = "ml-auto shrink-0 type-caption text-muted-soft";

/** A loading or empty line inside the list. */
export const menuNoteClass =
  "flex items-center gap-1.5 px-2 py-2 type-caption text-muted-soft";

export const menuSeparatorClass = "mx-1.5 my-1 h-px bg-hairline-soft";

/** A group after the first, set off by a hairline. */
export const menuGroupClass =
  "not-first:mt-1 not-first:border-t not-first:border-hairline-soft not-first:pt-1";

/** The borderless search row at the top of a picker. */
export const menuSearchClass =
  "flex items-center gap-2 border-b border-hairline-soft px-3 py-2.5 text-muted-soft [&_svg]:size-3.5 [&_svg]:shrink-0";

/** The bare input inside the search row. */
export const menuSearchInputClass =
  "min-w-0 flex-1 bg-transparent type-small text-ink outline-hidden placeholder:text-muted-soft";

/** The key hints under a picker, e.g. "↵ Switch  esc Close". */
export const menuFooterClass =
  "flex gap-3.5 border-t border-hairline-soft bg-surface-card px-3 py-1.5 type-caption text-muted-soft";
