/** A list of the themes that shows each one while you move through it. */
import type {Theme} from './themes';
import {sideOf} from './variables';

export interface Picker {
  close(keep: boolean): void;
}

export interface PickerOptions {
  themes: readonly Theme[];
  /** The one kept now; null for Werk's own. */
  current: string | null;
  /** Shows a theme without keeping it. */
  preview(id: string | null): void;
  /** Where the keyboard goes when what had it is gone, such as the palette that opened this. */
  refocus(): void;
  /** Ended: `id` is what was chosen, or what was there before. */
  done(id: string | null): void;
}

export const PICKER_CSS = `
.themes-backdrop { position: absolute; inset: 0; pointer-events: auto; }
.themes-picker {
  position: absolute; top: 72px; right: 16px; pointer-events: auto; width: 260px; max-height: calc(100vh - 96px);
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--color-surface); color: var(--color-ink);
  border: 1px solid var(--color-hairline-strong); border-radius: var(--radius-card); box-shadow: var(--shadow-lg);
  font-family: var(--font-sans); font-size: var(--text-small-size); line-height: var(--text-small-leading);
  -webkit-app-region: no-drag;
}
.themes-title { padding: 10px 12px 4px; color: var(--color-muted); font-size: var(--text-caption-size); }
.themes-list { overflow: auto; padding: 4px; outline: none; }
.themes-option {
  display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: var(--radius-control); cursor: pointer;
}
.themes-option[aria-selected='true'] { background: var(--color-selected); color: var(--color-on-selected); }
.themes-name { flex: 1; }
.themes-kept { color: var(--color-muted); font-size: var(--text-caption-size); }
.themes-dots { display: flex; }
.themes-dot {
  width: 12px; height: 12px; margin-left: -3px; border-radius: 50%; border: 1px solid var(--color-hairline-strong);
}
.themes-hint {
  padding: 6px 12px; border-top: 1px solid var(--color-hairline-soft);
  color: var(--color-muted); font-size: var(--text-caption-size);
}
`;

const make = (tag: string, className: string, text = ''): HTMLElement => {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;

  return el;
};

export function openPicker(root: HTMLElement, o: PickerOptions): Picker {
  const ids = [null, ...o.themes.map(t => t.id)];
  const before = document.activeElement;
  const mode =
    document.documentElement.dataset.colorMode === 'light' ? 'light' : 'dark';

  let at = Math.max(0, ids.indexOf(o.current));
  let open = true;
  let blurred: ReturnType<typeof setTimeout> | undefined;

  const backdrop = make('div', 'themes-backdrop');
  const dialog = make('div', 'themes-picker');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-label', 'Themes');
  const list = make('div', 'themes-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Theme');
  list.tabIndex = 0;

  const options = ids.map((id, i) => {
    const theme = o.themes.find(t => t.id === id);
    const row = make('div', 'themes-option');
    row.id = `themes-option-${i}`;
    row.setAttribute('role', 'option');
    row.append(make('span', 'themes-name', theme?.name ?? 'Werk’s own'));
    if (id === o.current) row.append(make('span', 'themes-kept', 'current'));

    if (theme) {
      const dots = make('span', 'themes-dots');
      dots.setAttribute('aria-hidden', 'true');
      const side = sideOf(theme, mode);

      for (const color of [side.bg, side.accent, side.green, side.yellow]) {
        const dot = make('span', 'themes-dot');
        dot.style.background = color;
        dots.append(dot);
      }

      row.append(dots);
    }

    // Only a real move, so a list that opens under a resting pointer doesn't jump to it.
    row.addEventListener('mousemove', () => move(i));
    row.addEventListener('click', () => {
      move(i);
      close(true);
    });

    list.append(row);

    return row;
  });

  const mark = () => {
    options.forEach((row, i) =>
      row.setAttribute('aria-selected', String(i === at)),
    );

    list.setAttribute('aria-activedescendant', options[at]!.id);
    options[at]!.scrollIntoView({block: 'nearest'});
  };

  function move(to: number) {
    const next = (to + ids.length) % ids.length;
    if (next === at) return;
    at = next;
    mark();
    o.preview(ids[at]!);
  }

  function close(keep: boolean) {
    if (!open) return;
    open = false;
    clearTimeout(blurred);
    const focused = dialog.contains(document.activeElement);
    backdrop.remove();
    dialog.remove();

    // Back to where the keyboard was, unless something else has taken it since.
    if (focused) {
      if (
        before instanceof HTMLElement &&
        before !== document.body &&
        before.isConnected
      )
        before.focus();
      else o.refocus();
    }

    o.done(keep ? ids[at]! : o.current);
  }

  const KEYS: Record<string, () => void> = {
    ArrowDown: () => move(at + 1),
    ArrowUp: () => move(at - 1),
    j: () => move(at + 1),
    k: () => move(at - 1),
    Home: () => move(0),
    End: () => move(ids.length - 1),
    Enter: () => close(true),
    ' ': () => close(true),
    Escape: () => close(false),
    Tab: () => {},
  };

  list.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const act = KEYS[e.key];
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    act();
  });

  // Something else took the keyboard, such as the palette or an approval: give the theme back and get out of the way.
  list.addEventListener('focusout', () => {
    clearTimeout(blurred);
    blurred = setTimeout(() => {
      if (!dialog.contains(document.activeElement)) close(false);
    }, 300);
  });

  backdrop.addEventListener('mousedown', e => {
    e.preventDefault();
    close(false);
  });

  dialog.addEventListener('mousedown', e => {
    e.preventDefault();
    list.focus();
  });

  dialog.append(
    make('div', 'themes-title', 'Theme'),
    list,
    make('div', 'themes-hint', '↑↓ preview · ↵ keep · esc cancel'),
  );

  root.append(backdrop, dialog);
  mark();
  list.focus();

  return {close};
}
