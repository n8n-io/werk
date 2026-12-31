import {
  byHand,
  createConfirmGate,
  isNamed,
  isSamePage,
  isSecretField,
  type NamedControl,
  pickOption,
  riskyWord,
  startsCode,
} from './screen-rules';
import {norm} from './voice-match';
import type {ScreenStep, ScreenStepResult, VoiceScreen} from './voice-types';

const CONTROLS = [
  'button',
  'a[href]',
  'input:not([type=hidden])',
  'textarea',
  'select',
  'summary',
  '[contenteditable="true"]',
  ...[
    'button',
    'link',
    'tab',
    'menuitem',
    'menuitemradio',
    'menuitemcheckbox',
    'option',
    'checkbox',
    'radio',
    'switch',
    'combobox',
    'textbox',
    'slider',
    'treeitem',
  ].map(role => `[role="${role}"]`),
].join(',');

const LAYERS =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]';

const OUT_OF_REACH =
  '[inert],[aria-hidden="true"],[data-base-ui-inert],[data-voice-hud]';

const PLACES =
  '[role="dialog"],[role="alertdialog"],[role="listitem"],[role="treeitem"],[role="row"],[role="group"],[role="region"],[role="tabpanel"],[role="navigation"],li,section,article,aside,nav,form';

const MAX_LISTED = 130;
const MAX_TEXT = 2500;
const SETTLE_MS = 180;

interface Control extends NamedControl {
  el: HTMLElement;
  value: string;
  states: string[];
  secret: boolean;
  inView: boolean;
}

const squash = (text: string | null | undefined, limit = 90): string => {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim();

  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
};

const isShown = (el: Element): boolean =>
  el.checkVisibility({visibilityProperty: true}) && !el.closest(OUT_OF_REACH);

const settle = (): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, SETTLE_MS);
  });

function roleOf(el: HTMLElement): string {
  const role = el.getAttribute('role');
  if (role) return role;
  if (el.isContentEditable) return 'textbox';
  if (el instanceof HTMLAnchorElement) return 'link';
  if (el instanceof HTMLSelectElement) return 'combobox';
  if (el instanceof HTMLTextAreaElement) return 'textbox';

  if (el instanceof HTMLInputElement) {
    return ['checkbox', 'radio'].includes(el.type)
      ? el.type
      : el.type === 'range'
        ? 'slider'
        : 'textbox';
  }

  return 'button';
}

function iconName(el: HTMLElement): string {
  const icon = Array.from(el.querySelector('svg')?.classList ?? []).find(name =>
    name.startsWith('lucide-'),
  );

  return icon ? icon.slice(7).replace(/-/g, ' ') : '';
}

function ownName(el: HTMLElement): string {
  const labelled = (el.getAttribute('aria-labelledby') ?? '')
    .split(/\s+/)
    .map(id => (id ? squash(document.getElementById(id)?.textContent) : ''))
    .filter(Boolean)
    .join(' ');

  const field =
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
      ? el
      : null;

  return (
    labelled ||
    squash(el.getAttribute('aria-label')) ||
    squash(field?.labels?.[0]?.textContent) ||
    squash(
      el.getAttribute('placeholder') ??
        el
          .querySelector('[data-placeholder]')
          ?.getAttribute('data-placeholder'),
    ) ||
    (field || el.isContentEditable || el.getAttribute('role') === 'combobox'
      ? ''
      : squash(el.innerText)) ||
    squash(el.title)
  );
}

/** A control with no name of its own goes by the text beside it, as a switch in a settings row does. */
function nameBeside(el: HTMLElement): string {
  let parent = el.parentElement;

  for (let level = 0; parent && level < 4; level++) {
    const line = squash(parent.innerText.split('\n').find(part => part.trim()));
    if (line) return line;
    parent = parent.parentElement;
  }

  return iconName(el);
}

function placeOf(el: HTMLElement, name: string): string {
  let place = el.parentElement?.closest<HTMLElement>(PLACES);

  while (place) {
    const label =
      squash(place.getAttribute('aria-label'), 60) ||
      squash(
        place.querySelector('h1,h2,h3,h4,[data-slot="dialog-title"]')
          ?.textContent,
        60,
      ) ||
      squash(
        place.innerText.split('\n').find(part => part.trim()),
        60,
      );

    if (label && label !== name) return label;
    place = place.parentElement?.closest<HTMLElement>(PLACES);
  }

  return '';
}

function valueOf(el: HTMLElement): string {
  if (el instanceof HTMLSelectElement) {
    return squash(el.selectedOptions[0]?.textContent);
  }

  if (el instanceof HTMLInputElement) {
    return ['checkbox', 'radio'].includes(el.type) ? '' : squash(el.value);
  }

  if (el instanceof HTMLTextAreaElement) return squash(el.value);
  if (el.isContentEditable) return squash(el.innerText);

  return el.getAttribute('role') === 'combobox' ? squash(el.innerText) : '';
}

function isOn(el: HTMLElement): boolean | null {
  if (
    el instanceof HTMLInputElement &&
    ['checkbox', 'radio'].includes(el.type)
  ) {
    return el.checked;
  }

  const state =
    el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed');

  return state === null ? null : state === 'true';
}

function isOff(el: HTMLElement): boolean {
  return (
    el.matches(':disabled') ||
    el.getAttribute('aria-disabled') === 'true' ||
    el.hasAttribute('data-disabled')
  );
}

function statesOf(el: HTMLElement): string[] {
  const on = isOn(el);

  return [
    on === null ? '' : on ? 'on' : 'off',
    el.getAttribute('aria-selected') === 'true' ? 'selected' : '',
    el.getAttribute('aria-current') ? 'current' : '',
    el.getAttribute('aria-expanded') === 'true' ? 'open' : '',
    isOff(el) ? 'unavailable' : '',
  ].filter(Boolean);
}

function controls(within: ParentNode = document): Control[] {
  const found: Control[] = [];

  for (const el of within.querySelectorAll<HTMLElement>(CONTROLS)) {
    if (!isShown(el)) continue;
    if (el.parentElement?.closest('button,[role="option"]')) continue;
    const name = ownName(el) || nameBeside(el);
    if (!name) continue;
    const type = el instanceof HTMLInputElement ? el.type : '';
    const role = roleOf(el);
    const secret = role === 'textbox' && isSecretField(type, name);
    const box = el.getBoundingClientRect();
    const value = secret ? '' : valueOf(el);

    found.push({
      el,
      role,
      name,
      place: placeOf(el, name),
      onTop: Boolean(el.closest(LAYERS)),
      value: value === name ? '' : value,
      states: statesOf(el),
      secret,
      inView:
        box.width > 0 &&
        box.bottom > 0 &&
        box.right > 0 &&
        box.top < window.innerHeight &&
        box.left < window.innerWidth,
    });
  }

  return found;
}

function lines(items: readonly Control[]): string[] {
  const counts = new Map<string, number>();

  for (const item of items) {
    counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  }

  return items.map(item =>
    [
      `${item.role} "${item.name}"`,
      (counts.get(item.name) ?? 0) > 1 && item.place
        ? `in "${item.place}"`
        : '',
      item.secret ? '= hidden' : item.value ? `= "${item.value}"` : '',
      item.states.length ? `(${item.states.join(', ')})` : '',
    ]
      .filter(Boolean)
      .join(' '),
  );
}

/** The dialog, menu or list on top of everything else, if one is open. */
function topLayer(): HTMLElement | null {
  return (
    Array.from(document.querySelectorAll<HTMLElement>(LAYERS))
      .filter(isShown)
      .at(-1) ?? null
  );
}

function clickOn(el: HTMLElement, menu = false): void {
  el.scrollIntoView({block: 'nearest', inline: 'nearest'});
  const box = el.getBoundingClientRect();

  const at = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    detail: 1,
    button: menu ? 2 : 0,
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
  };

  const pointer = {...at, pointerId: 1, pointerType: 'mouse', isPrimary: true};
  const held = menu ? 2 : 1;

  el.dispatchEvent(new PointerEvent('pointermove', pointer));
  el.dispatchEvent(new MouseEvent('mousemove', at));
  el.dispatchEvent(
    new PointerEvent('pointerdown', {...pointer, buttons: held}),
  );

  if (el.dispatchEvent(new MouseEvent('mousedown', {...at, buttons: held}))) {
    el.focus({preventScroll: true});
  }

  if (menu) {
    el.dispatchEvent(new MouseEvent('contextmenu', at));

    return;
  }

  el.dispatchEvent(new PointerEvent('pointerup', pointer));
  el.dispatchEvent(new MouseEvent('mouseup', at));
  el.dispatchEvent(new MouseEvent('click', at));
}

function typeInto(el: HTMLElement, text: string, append: boolean): boolean {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const owner =
      el instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype;

    const set = Object.getOwnPropertyDescriptor(owner, 'value')?.set;
    el.focus();
    set?.call(el, append && el.value ? `${el.value} ${text}` : text);
    el.dispatchEvent(new Event('input', {bubbles: true}));
    el.dispatchEvent(new Event('change', {bubbles: true}));

    return el.value.includes(text);
  }

  if (!el.isContentEditable) return false;
  el.focus();
  const selection = window.getSelection();
  selection?.selectAllChildren(el);
  if (append) selection?.collapseToEnd();
  document.execCommand('insertText', false, append ? ` ${text}` : text);

  return norm(el.innerText).includes(norm(text));
}

const heading = (layer: HTMLElement): string =>
  squash(
    layer.querySelector('h1,h2,h3,[data-slot="dialog-title"]')?.textContent,
  ) ||
  layer.getAttribute('aria-label') ||
  (layer.getAttribute('role') ?? '');

function pageText(layer: HTMLElement | null): string {
  const page = layer ?? document.querySelector('main') ?? document.body;
  const text = page.innerText.replace(/\s*\n\s*/g, '\n').trim();

  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

function scrollPage(direction: string): ScreenStepResult {
  const area = Array.from(
    (topLayer() ?? document).querySelectorAll<HTMLElement>('*'),
  )
    .filter(
      el =>
        el.scrollHeight > el.clientHeight + 8 &&
        el.clientHeight > 80 &&
        /auto|scroll/.test(getComputedStyle(el).overflowY) &&
        isShown(el),
    )
    .sort(
      (a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth,
    )[0];

  if (!area) {
    return {ok: false, note: 'there is nothing to scroll', changed: false};
  }

  const from = area.scrollTop;
  const page = area.clientHeight * 0.85;

  const to: Record<string, number> = {
    top: 0,
    bottom: area.scrollHeight,
    up: from - page,
    down: from + page,
  };

  area.scrollTop = to[direction] ?? from + page;

  return area.scrollTop === from
    ? {ok: false, note: 'it is already at the end', changed: false}
    : {ok: true, note: 'scrolled', changed: true};
}

const wantsOn = (text: string): boolean =>
  !/^(off|false|no)$/i.test(text.trim());

/** The way a step moves a switch, or nothing when it is no switch or stays as it is. */
function turning(el: HTMLElement, step: ScreenStep): {turns?: 'on' | 'off'} {
  const now = isOn(el);
  const next = step.op === 'toggle' ? wantsOn(step.text) : !now;

  return now === null || next === now ? {} : {turns: next ? 'on' : 'off'};
}

/** The name of what an open menu or list belongs to, for one of its options. */
function pickedFor(el: HTMLElement): {pickedFor?: string} {
  if (!el.closest('[role="menu"],[role="listbox"]')) return {};

  const names = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[aria-haspopup][aria-expanded="true"],[data-popup-open]',
    ),
  )
    .filter(opener => !opener.contains(el))
    .map(opener => squash(`${ownName(opener)} ${opener.textContent}`));

  return names.length ? {pickedFor: names.join(' ')} : {};
}

/** Voice's hands on n8n Werk's own window. */
export function createVoiceScreen(): VoiceScreen {
  const allowed = createConfirmGate();
  let known = new Map<string, Control>();
  const numbers = new WeakMap<Element, number>();
  let counted = 0;

  const numberOf = (el: Element): number => {
    const had = numbers.get(el);
    if (had !== undefined) return had;
    numbers.set(el, ++counted);

    return counted;
  };

  /** What the last context menu was opened on. The menu itself doesn't say. */
  let menuOn: Element | null = null;

  document.addEventListener(
    'contextmenu',
    event => {
      menuOn = event.target instanceof Element ? event.target : null;
    },
    true,
  );

  /**
   * What a yes is for: this very control doing this, with the same thing open. Every thread's menu has a "Delete", so
   * its words are not enough. A control can also stay while what it works on changes, so what the menu was opened from,
   * what is picked and what a dialog says count too.
   */
  const question = (item: Control, step: ScreenStep): string => {
    const all = (selector: string) =>
      Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
        isShown,
      );

    const dialog = item.el.closest<HTMLElement>(
      '[role="dialog"],[role="alertdialog"]',
    );

    return JSON.stringify([
      step.op,
      step.op === 'choose' ? norm(step.text) : '',
      numberOf(item.el),
      menuOn && item.el.closest('[role="menu"]') ? numberOf(menuOn) : 0,
      item.role,
      item.name,
      item.place,
      all('[aria-expanded="true"],[data-popup-open]').map(numberOf),
      all('[aria-current],[aria-selected="true"]').map(ownName),
      dialog ? squash(dialog.innerText, 400) : '',
    ]);
  };

  const fail = (note: string): ScreenStepResult => ({
    ok: false,
    note,
    changed: false,
  });

  /** Runs a step and says whether it left a different screen behind. */
  const watch = async (
    run: () => void,
    note: () => string,
  ): Promise<ScreenStepResult> => {
    const layer = topLayer();
    const page = pageText(layer);
    const count = document.querySelectorAll(CONTROLS).length;
    run();
    await settle();
    const now = topLayer();

    return {
      ok: true,
      note:
        now && now !== layer
          ? `${note()}, which opened ${heading(now)}`
          : note(),
      changed:
        now !== layer ||
        !isSamePage(page, pageText(now)) ||
        Math.abs(document.querySelectorAll(CONTROLS).length - count) > 2,
    };
  };

  const choose = async (
    item: Control,
    option: string,
  ): Promise<ScreenStepResult> => {
    if (item.el instanceof HTMLSelectElement) {
      const list = item.el;
      const pick = pickOption(Array.from(list.options), option, o => o.text);
      if (!pick) return fail(`it has no option "${option}"`);
      list.value = pick.value;
      list.dispatchEvent(new Event('change', {bubbles: true}));

      return {ok: true, note: `now ${pick.text}`, changed: false};
    }

    if (item.el.getAttribute('aria-expanded') !== 'true') clickOn(item.el);
    await settle();
    const layer = topLayer();

    const options = (layer ? controls(layer) : []).filter(
      entry => entry.el !== item.el,
    );

    const pick = pickOption(options, option, entry => entry.name);

    if (!pick) {
      return {
        ...fail(
          `no option "${option}"; it offers ${options
            .slice(0, 15)
            .map(entry => entry.name)
            .join(', ')}`,
        ),
        changed: true,
      };
    }

    clickOn(pick.el);
    await settle();

    return {ok: true, note: `now ${pick.name}`, changed: topLayer() !== null};
  };

  return {
    look: () => {
      const layer = topLayer();
      const all = controls();

      const ordered = [
        ...all.filter(item => item.onTop),
        ...all.filter(item => !item.onTop && item.inView),
        ...all.filter(item => !item.onTop && !item.inView),
      ].slice(0, MAX_LISTED);

      known = new Map(ordered.map((item, i) => [`#${i + 1}`, item]));
      const listed = lines(ordered).map((line, i) => `#${i + 1} ${line}`);

      return [
        layer ? `Open on top: ${heading(layer)}` : '',
        'Controls:',
        ...listed,
        all.length > ordered.length
          ? `[${all.length - ordered.length} more controls not listed]`
          : '',
        'Text:',
        pageText(layer),
      ]
        .filter(Boolean)
        .join('\n');
    },

    act: async (step: ScreenStep, {turn, confirmed}) => {
      if (step.op === 'scroll') return scrollPage(step.text);

      if (step.op === 'wait') {
        await settle();
        await settle();

        return {ok: true, note: 'waited', changed: true};
      }

      if (step.op === 'close') {
        const layer = topLayer();
        if (!layer) return fail('nothing is open on top');

        (layer.contains(document.activeElement)
          ? (document.activeElement ?? layer)
          : layer
        ).dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );

        await settle();

        return topLayer() === layer
          ? fail('it did not close')
          : {ok: true, note: 'closed', changed: true};
      }

      const item = known.get(step.target.trim());
      if (!item) return fail(`there is no control ${step.target}`);

      if (!isNamed(item.name, step.name)) {
        return fail(
          `${step.target} is "${item.name}", not "${step.name}", so it was left alone`,
        );
      }

      if (!item.el.isConnected || !isShown(item.el)) {
        return {...fail('it is no longer on screen'), changed: true};
      }

      if (isOff(item.el)) return fail('it is unavailable right now');

      if (item.el.closest('[data-nav-card]')) {
        return fail(
          'it answers an agent waiting for the user, who has to say it themselves',
        );
      }

      if (step.op === 'fill') {
        if (item.secret) {
          item.el.focus();

          return fail(
            'keys and passwords are for the user to paste; the field is ready',
          );
        }

        let typed = false;

        const result = await watch(
          () => {
            typed = typeInto(item.el, step.text, false);
          },
          () => 'filled in',
        );

        return typed ? result : fail('it did not take the text');
      }

      const inDialog = Boolean(
        item.el.closest('[role="dialog"],[role="alertdialog"]'),
      );

      const {turns} = turning(item.el, step);

      const theirs =
        step.op === 'menu'
          ? null
          : byHand(item.name, {
              inDialog,
              ...(step.op === 'choose' ? {choice: step.text} : {}),
              ...pickedFor(item.el),
              ...(turns ? {turns} : {}),
            });

      if (theirs) return fail(theirs);

      const word =
        step.op === 'menu'
          ? null
          : (riskyWord(step.op === 'choose' ? step.text : item.name) ??
            (step.risky || startsCode(item.name, turns) ? 'risky' : null));

      if (
        word &&
        !allowed({
          word,
          key: question(item, step),
          inDialog,
          turn,
          confirmed,
        })
      ) {
        return {
          ...fail('it needs a yes from the user'),
          needsYes:
            step.op === 'choose' ? `${item.name}: ${step.text}` : item.name,
        };
      }

      if (step.op === 'choose') return choose(item, step.text);

      if (step.op === 'toggle') {
        const on = wantsOn(step.text);
        if (isOn(item.el) === null) return fail('it is not a switch');

        if (isOn(item.el) === on) {
          return {
            ok: true,
            note: `it was already ${on ? 'on' : 'off'}`,
            changed: false,
          };
        }

        const result = await watch(
          () => clickOn(item.el),
          () => `now ${on ? 'on' : 'off'}`,
        );

        return isOn(item.el) === on || result.changed
          ? result
          : fail(`it did not turn ${on ? 'on' : 'off'}`);
      }

      return watch(
        () => clickOn(item.el, step.op === 'menu'),
        () => {
          if (step.op === 'menu') return 'opened its menu';
          const on = isOn(item.el);

          return on === null ? 'pressed' : `now ${on ? 'on' : 'off'}`;
        },
      );
    },
  };
}
