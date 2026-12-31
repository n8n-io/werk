import {
  DEFAULT_MOD_PANEL_SURFACES,
  type ModRailHeaderAction,
  type ModRailNav,
  type ModRailNavItem,
  type ModRailNavSection,
  ModPanelSurface,
  ModPanelWhen,
  ModStatusPillSlot,
  ModUiTone,
} from '@n8n-werk/protocol/host-api/mods';

import type {
  ModArtifactDef,
  ModCommandDef,
  ModComposerBannerInput,
  ModMenuDef,
  ModPanelDef,
  ModRailPageDef,
  ModRailSidebarDef,
  ModStatusPillInput,
  ModThreadBadgeInput,
} from './types';

/** How many of each a single mod can show, so one mod can't crowd out the app or the others. */
export const MOD_UI_LIMITS = {
  panels: 10,
  railPages: 5,
  artifacts: 10,
  commands: 50,
  menuItems: 10,
  badgesPerThread: 3,
  badgedThreads: 1000,
  pillsPerSlot: 3,
  banners: 20,
} as const;

const MAX_ID = 80;
const MAX_ICON = 256;
const MAX_PAYLOAD_CHARS = 16_000;

type Raw = Record<string, unknown>;

/*
 * Mods are plain JavaScript, so their types prove nothing at runtime. Everything a mod hands to the UI is
 * copied through here: a value the interface can't draw would otherwise take the whole window down.
 * Each function returns a clean copy, or throws with what's wrong when the item can't be shown at all.
 */

function record(input: unknown): Raw {
  if (!input || typeof input !== 'object')
    throw new Error('expected an object');

  return input as Raw;
}

function optionalText(value: unknown, max: number): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return undefined;

  // Cut before the regex and the spread, so a huge string costs nothing.
  const text = value
    .slice(0, max * 8)
    .replace(/\s+/g, ' ')
    .trim();

  const chars = [...text];
  if (chars.length <= max) return text || undefined;

  return `${chars
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`;
}

function text(value: unknown, field: string, max: number): string {
  const clean = optionalText(value, max);
  if (!clean) throw new Error(`"${field}" must be text`);

  return clean;
}

/** Ids are matched exactly later, so a bad one is refused rather than shortened. */
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);

export function modUiId(value: unknown, field = 'id', max = MAX_ID): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > max ||
    FORBIDDEN_IDS.has(value)
  ) {
    throw new Error(`"${field}" must be text of 1 to ${max} characters`);
  }

  return value;
}

function method<T>(def: Raw, name: string): T | undefined {
  const fn = def[name];

  // Bound to the mod's own object, which it may read from through `this`.
  return typeof fn === 'function' ? (fn.bind(def) as T) : undefined;
}

function tone(value: unknown): ModUiTone {
  const parsed = ModUiTone.safeParse(value);

  return parsed.success ? parsed.data : 'neutral';
}

function page(def: Raw): ModRailPageDef {
  const badge = def.badge;

  return {
    id: modUiId(def.id),
    title: text(def.title, 'title', 40),
    icon: optionalText(def.icon, MAX_ICON),
    badge:
      typeof badge === 'number' && Number.isFinite(badge)
        ? badge
        : optionalText(badge, 12),
    order:
      typeof def.order === 'number' && Number.isFinite(def.order)
        ? def.order
        : undefined,
    render: method(def, 'render'),
    renderHtml: method(def, 'renderHtml'),
    htmlFile: typeof def.htmlFile === 'string' ? def.htmlFile : undefined,
  };
}

function cleanHeaderAction(input: unknown): ModRailHeaderAction {
  const def = record(input);
  const rpcMethod = modUiId(def.rpcMethod, 'rpcMethod');

  return {
    id: modUiId(def.id),
    label: text(def.label, 'label', 32),
    icon: optionalText(def.icon, MAX_ICON),
    detail: optionalText(def.detail, 120),
    tone: tone(def.tone),
    rpcMethod,
    ...(def.rpcPayload !== undefined
      ? {rpcPayload: payload(def.rpcPayload)}
      : {}),
  };
}

export function cleanRailHeaderActions(input: unknown): ModRailHeaderAction[] {
  if (!Array.isArray(input)) {
    throw new Error('headerActions must be an array');
  }

  return input.slice(0, 3).map(cleanHeaderAction);
}

function cleanNavItem(input: unknown, depth = 0): ModRailNavItem {
  const def = record(input);
  const badge = def.badge;
  const children =
    depth < 2 && Array.isArray(def.children)
      ? def.children.slice(0, 50).map(c => cleanNavItem(c, depth + 1))
      : undefined;

  return {
    id: modUiId(def.id),
    label: text(def.label, 'label', 64),
    subtitle: optionalText(def.subtitle, 80),
    icon: optionalText(def.icon, MAX_ICON),
    badge:
      typeof badge === 'number' && Number.isFinite(badge)
        ? badge
        : optionalText(badge, 12),
    tone: def.tone !== undefined ? tone(def.tone) : undefined,
    active: def.active === true ? true : undefined,
    collapsible:
      typeof def.collapsible === 'boolean' ? def.collapsible : undefined,
    collapsed: def.collapsed === true ? true : undefined,
    ...(children?.length ? {children} : {}),
    ...(typeof def.rpcMethod === 'string' && def.rpcMethod
      ? {rpcMethod: modUiId(def.rpcMethod, 'rpcMethod')}
      : {}),
    ...(def.rpcPayload !== undefined
      ? {rpcPayload: payload(def.rpcPayload)}
      : {}),
  };
}

export function cleanRailNav(input: unknown): ModRailNav {
  const def = record(input);

  if (!Array.isArray(def.sections)) {
    throw new Error('rail sidebar nav "sections" must be an array');
  }

  const sections: ModRailNavSection[] = def.sections.slice(0, 20).map(raw => {
    const s = record(raw);

    if (!Array.isArray(s.items)) {
      throw new Error('rail sidebar section "items" must be an array');
    }

    return {
      id: modUiId(s.id),
      label: optionalText(s.label, 48),
      collapsible: s.collapsible === true ? true : undefined,
      collapsed: s.collapsed === true ? true : undefined,
      items: s.items.slice(0, 100).map(it => cleanNavItem(it, 0)),
    };
  });

  return {
    title: optionalText(def.title, 48),
    searchPlaceholder: optionalText(def.searchPlaceholder, 64),
    ...(Array.isArray(def.headerActions)
      ? {headerActions: cleanRailHeaderActions(def.headerActions)}
      : {}),
    sections,
  };
}

function cleanRailSidebar(input: unknown): ModRailSidebarDef {
  const def = record(input);

  if (def.mode === 'nav' || 'sections' in def || 'nav' in def) {
    const rawNav = 'nav' in def ? def.nav : def;

    return {mode: 'nav', nav: cleanRailNav(rawNav)};
  }

  return {
    mode: 'slot',
    title: optionalText(def.title, 48),
    render: method(def, 'render'),
    renderHtml: method(def, 'renderHtml'),
    htmlFile: typeof def.htmlFile === 'string' ? def.htmlFile : undefined,
  };
}

export function cleanRailPage(input: unknown): ModRailPageDef {
  const def = record(input);

  return {
    ...page(def),
    ...(def.leftSidebar !== undefined
      ? {leftSidebar: cleanRailSidebar(def.leftSidebar)}
      : {}),
    ...(def.headerActions !== undefined
      ? {headerActions: cleanRailHeaderActions(def.headerActions)}
      : {}),
  };
}

/** The known surfaces in what a mod gave, once each; the default when none is usable. */
function panelSurfaces(value: unknown): ModPanelSurface[] {
  const given: unknown[] = Array.isArray(value) ? value : [value];
  const known = ModPanelSurface.options.filter(s => given.includes(s));

  return known.length > 0 ? known : [...DEFAULT_MOD_PANEL_SURFACES];
}

export function cleanPanel(input: unknown): ModPanelDef {
  const def = record(input);
  const when = ModPanelWhen.safeParse(def.when);

  return {
    ...page(def),
    when: when.success ? when.data : 'always',
    surfaces: panelSurfaces(def.surfaces),
    ...(typeof def.railPage === 'string' && def.railPage
      ? {railPage: modUiId(def.railPage, 'railPage')}
      : {}),
  };
}

function cleanFilePatterns(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;

  if (!Array.isArray(raw)) {
    throw new Error('"filePatterns" must be an array of strings');
  }

  const out: string[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    if (out.length >= 30) break;

    if (typeof entry !== 'string') {
      throw new Error('"filePatterns" entries must be strings');
    }

    const trimmed = entry.trim();
    if (!trimmed) continue;

    if (trimmed.length > 120) {
      throw new Error('"filePatterns" entries must be at most 120 characters');
    }

    const normalized = trimmed.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');

    if (!normalized || normalized.replace(/[*/.]/g, '').length === 0) {
      throw new Error(
        `"filePatterns" entry "${trimmed}" is too broad; specify a concrete extension, filename, or path prefix`,
      );
    }

    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }

  return out.length > 0 ? out : undefined;
}

export function cleanArtifact(input: unknown): ModArtifactDef {
  const def = record(input);
  const when = ModPanelWhen.safeParse(def.when);
  const base = page(def);
  const filePatterns = cleanFilePatterns(def.filePatterns);

  return {
    id: base.id,
    title: base.title,
    description: optionalText(def.description, 160),
    icon: base.icon,
    order: base.order,
    when: when.success ? when.data : 'always',
    ...(filePatterns ? {filePatterns} : {}),
    render: base.render,
    renderHtml: base.renderHtml,
    htmlFile: base.htmlFile,
  };
}

export function cleanCommand(input: unknown): ModCommandDef {
  const def = record(input);
  const run = method<ModCommandDef['run']>(def, 'run');
  if (!run) throw new Error('"run" must be a function');

  return {
    id: modUiId(def.id),
    title: text(def.title, 'title', 80),
    subtitle: optionalText(def.subtitle, 120),
    icon: optionalText(def.icon, MAX_ICON),
    group: optionalText(def.group, 40),
    run,
  };
}

export function cleanMenu(input: unknown): ModMenuDef {
  const def = record(input);
  const run = method<ModMenuDef['run']>(def, 'run');
  if (!run) throw new Error('"run" must be a function');

  return {
    id: modUiId(def.id),
    label: text(def.label, 'label', 60),
    icon: optionalText(def.icon, MAX_ICON),
    run,
  };
}

export function cleanThreadBadge(input: unknown): ModThreadBadgeInput {
  const badge = record(input);

  return {
    label: text(badge.label, 'label', 24),
    icon: optionalText(badge.icon, MAX_ICON),
    tone: tone(badge.tone),
    tooltip: optionalText(badge.tooltip, 200),
  };
}

export function cleanStatusPill(input: unknown): ModStatusPillInput {
  const pill = record(input);
  const slot = ModStatusPillSlot.safeParse(pill.slot);

  if (!slot.success) {
    throw new Error(
      `"slot" must be one of ${ModStatusPillSlot.options.join(', ')}`,
    );
  }

  return {
    slot: slot.data,
    label: text(pill.label, 'label', 40),
    detail: optionalText(pill.detail, 120),
    icon: optionalText(pill.icon, MAX_ICON),
    tone: tone(pill.tone),
    // Refused when wrong, not ignored: a pill for one workspace mustn't end up in all of them.
    ...(pill.workspaceId === undefined
      ? {}
      : {workspaceId: modUiId(pill.workspaceId, 'workspaceId', 120)}),
    ...(pill.rpcMethod === undefined
      ? {}
      : {
          rpcMethod: modUiId(pill.rpcMethod, 'rpcMethod'),
          rpcPayload: payload(pill.rpcPayload),
        }),
  };
}

export function cleanComposerBanner(input: unknown): ModComposerBannerInput {
  const banner = record(input);
  const action =
    banner.action === undefined ? undefined : record(banner.action);

  return {
    text: text(banner.text, 'text', 80),
    detail: optionalText(banner.detail, 120),
    icon: optionalText(banner.icon, MAX_ICON),
    tone: tone(banner.tone),
    // Refused when wrong, not ignored: a banner for one thread or workspace mustn't end up in all of them.
    threadId:
      banner.threadId === undefined
        ? undefined
        : modUiId(banner.threadId, 'threadId'),
    ...(banner.workspaceId === undefined
      ? {}
      : {workspaceId: modUiId(banner.workspaceId, 'workspaceId', 120)}),
    action: action && {
      label: text(action.label, 'action.label', 24),
      rpcMethod: modUiId(action.rpcMethod, 'action.rpcMethod'),
      rpcPayload: payload(action.rpcPayload),
    },
  };
}

/** A copy that is known to reach the window, which can't receive functions or endless data. */
function payload(value: unknown): unknown {
  if (value === undefined) return undefined;

  let copy: unknown;
  let size: number;

  try {
    copy = structuredClone(value);
    size = JSON.stringify(copy)?.length ?? 0;
  } catch {
    throw new Error('"rpcPayload" must be plain data');
  }

  if (size > MAX_PAYLOAD_CHARS) throw new Error('"rpcPayload" is too large');

  return copy;
}
