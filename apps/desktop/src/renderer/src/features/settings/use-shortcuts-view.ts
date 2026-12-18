import {useCallback, useEffect, useMemo, useState} from 'react';

import {useFeatureFlag} from '@/features/feature-flags';
import {useLatest} from '@/lib/hooks';
import {local} from '@/lib/host';
import {useSendKey} from '@/lib/send-key';
import {registerShortcutsCapture} from '@/lib/shortcuts-capture';

import {
  SHORTCUT_CATEGORIES,
  type KeyboardKey,
  type ShortcutCategory,
  type ShortcutEntry,
  type ShortcutFilter,
  activeKeyIdsForShortcut,
  bindingForPlatform,
  boundKeyIdsForShortcut,
  buildKeyboardRows,
  buildShortcutEntries,
  eventToKeyId,
  filterShortcuts,
  matchesAnyShortcut,
  shortcutsForKey,
} from './shortcut-catalog';

function detectMacPlatform(): boolean {
  return (
    typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac')
  );
}

const MODIFIER_KEY_IDS: ReadonlySet<string> = new Set([
  'shift-left',
  'shift-right',
  'ctrl-left',
  'alt-left',
  'alt-right',
  'meta-left',
  'meta-right',
]);

const MODIFIER_MIRRORS: readonly (readonly [string, string])[] = [
  ['shift-left', 'shift-right'],
  ['meta-left', 'meta-right'],
  ['alt-left', 'alt-right'],
];

const INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [role="tab"]';

function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element && Boolean(target.closest(INTERACTIVE_SELECTOR))
  );
}

function collectKeyIds(
  entries: readonly ShortcutEntry[],
  isMac: boolean,
  includeModifierMirrors = false,
  keyIdsOf = activeKeyIdsForShortcut,
): ReadonlySet<string> {
  const ids = new Set<string>();

  for (const entry of entries) {
    for (const keyId of keyIdsOf(entry, isMac)) {
      ids.add(keyId);
    }
  }

  if (includeModifierMirrors) {
    for (const [left, right] of MODIFIER_MIRRORS) {
      if (ids.has(left)) ids.add(right);
    }
  }

  return ids;
}

export interface ShortcutFilterTab {
  readonly id: ShortcutFilter;
  readonly label: string;
  readonly count: number;
}

export interface ShortcutGroup {
  readonly id: ShortcutCategory;
  readonly label: string;
  readonly items: readonly ShortcutEntry[];
}

/** State and live keyboard feedback for the Settings → Shortcuts visual keyboard view. */
export function useShortcutsView() {
  const sendKey = useSendKey();
  const voiceControl = useFeatureFlag('voiceControl');
  const isLocal = Boolean(local());

  const [isMac, setIsMacState] = useState(detectMacPlatform);
  const [filter, setFilter] = useState<ShortcutFilter>('all');
  const [selectedShortcutId, setSelectedShortcutId] = useState<string | null>(
    null,
  );

  const [hoveredShortcutId, setHoveredShortcutId] = useState<string | null>(
    null,
  );

  const [hoveredKeyId, setHoveredKeyId] = useState<string | null>(null);
  const [selectedKeyId, setSelectedKeyId] = useState<string | null>(null);
  const [pressedKeys, setPressedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const entries = useMemo(
    () => buildShortcutEntries({sendKey, voiceControl, local: isLocal}),
    [isLocal, sendKey, voiceControl],
  );

  const rows = useMemo(() => buildKeyboardRows(isMac), [isMac]);

  const filterTabs = useMemo<readonly ShortcutFilterTab[]>(() => {
    const allPlatform = filterShortcuts(entries, 'all', isMac);
    const tabs: ShortcutFilterTab[] = [
      {id: 'all', label: 'All', count: allPlatform.length},
    ];

    for (const category of SHORTCUT_CATEGORIES) {
      const count = allPlatform.filter(
        entry => entry.category === category.id,
      ).length;

      if (count > 0) {
        tabs.push({id: category.id, label: category.label, count});
      }
    }

    return tabs;
  }, [entries, isMac]);

  const visibleShortcuts = useMemo(
    () => filterShortcuts(entries, filter, isMac),
    [entries, filter, isMac],
  );

  const groupedShortcuts = useMemo<readonly ShortcutGroup[]>(
    () =>
      SHORTCUT_CATEGORIES.map(category => ({
        ...category,
        items: visibleShortcuts.filter(entry => entry.category === category.id),
      })).filter(group => group.items.length > 0),
    [visibleShortcuts],
  );

  const boundKeyIds = useMemo(
    () => collectKeyIds(visibleShortcuts, isMac, true, boundKeyIdsForShortcut),
    [visibleShortcuts, isMac],
  );

  const primaryKeyIds = useMemo(() => {
    const ids = new Set<string>();

    for (const entry of visibleShortcuts) {
      const binding = bindingForPlatform(entry, isMac);
      if (!binding) continue;
      const alternates = isMac ? entry.alternates.mac : entry.alternates.win;

      for (const {keyIds} of [binding, ...alternates]) {
        for (const keyId of keyIds) ids.add(keyId);
      }
    }

    return ids;
  }, [visibleShortcuts, isMac]);

  const inspectedShortcuts = useMemo<readonly ShortcutEntry[]>(() => {
    const shortcutId = hoveredShortcutId ?? selectedShortcutId;

    if (shortcutId) {
      const found = visibleShortcuts.find(entry => entry.id === shortcutId);

      return found ? [found] : [];
    }

    const keyId = hoveredKeyId ?? selectedKeyId;

    return keyId ? shortcutsForKey(entries, keyId, isMac, filter) : [];
  }, [
    entries,
    filter,
    hoveredKeyId,
    hoveredShortcutId,
    isMac,
    selectedKeyId,
    selectedShortcutId,
    visibleShortcuts,
  ]);

  const highlightedKeyIds = useMemo(
    () => collectKeyIds(inspectedShortcuts, isMac),
    [inspectedShortcuts, isMac],
  );

  const activeShortcutIds = useMemo(
    () => new Set(inspectedShortcuts.map(entry => entry.id)),
    [inspectedShortcuts],
  );

  const hostIsMac = detectMacPlatform();
  const hostShortcuts = useMemo(
    () => filterShortcuts(entries, 'all', hostIsMac),
    [entries, hostIsMac],
  );

  const viewStateRef = useLatest({boundKeyIds, hostShortcuts, hostIsMac});

  useEffect(() => {
    const unregisterCapture = registerShortcutsCapture(keyId => {
      if (viewStateRef.current.boundKeyIds.has(keyId)) {
        setSelectedShortcutId(null);
        setSelectedKeyId(keyId);
      }
    });

    const onKeydown = (event: KeyboardEvent) => {
      const hasModifier = event.metaKey || event.ctrlKey || event.altKey;

      if (
        !hasModifier &&
        isInteractiveTarget(event.target) &&
        (event.key === 'Enter' || event.key === ' ' || event.key === 'Tab')
      ) {
        return;
      }

      if (!hasModifier && event.key === 'Tab') return;

      const id = eventToKeyId(event);
      if (!id) return;

      const {
        boundKeyIds: currentBoundKeyIds,
        hostShortcuts: currentHostShortcuts,
        hostIsMac: currentHostIsMac,
      } = viewStateRef.current;

      const isBound = currentBoundKeyIds.has(id);

      setPressedKeys(prev => {
        if (prev.has(id)) return prev;
        const next = new Set(prev);
        next.add(id);

        return next;
      });

      if (isBound) {
        setSelectedShortcutId(null);
        setSelectedKeyId(id);
      }

      if (event.key === 'Escape') return;
      // Selected text keeps its keys (Cmd+C copies it), as in the image viewer.
      if (window.getSelection()?.toString()) return;

      if (matchesAnyShortcut(event, currentHostShortcuts, currentHostIsMac)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    const onKeyup = (event: KeyboardEvent) => {
      const id = eventToKeyId(event);
      if (!id) return;
      const releasingMeta = id === 'meta-left' || id === 'meta-right';

      setPressedKeys(prev => {
        if (!prev.has(id) && !releasingMeta) return prev;
        const next = new Set(prev);
        next.delete(id);

        if (releasingMeta) {
          for (const key of next) {
            if (!MODIFIER_KEY_IDS.has(key)) next.delete(key);
          }
        }

        return next.size === prev.size ? prev : next;
      });
    };

    const clear = () => {
      setPressedKeys(prev => (prev.size > 0 ? new Set() : prev));
    };

    window.addEventListener('keydown', onKeydown, true);
    window.addEventListener('keyup', onKeyup);
    window.addEventListener('blur', clear);

    return () => {
      unregisterCapture();
      window.removeEventListener('keydown', onKeydown, true);
      window.removeEventListener('keyup', onKeyup);
      window.removeEventListener('blur', clear);
    };
  }, [viewStateRef]);

  const setIsMac = useCallback((next: boolean) => {
    setIsMacState(next);
    setSelectedShortcutId(null);
    setSelectedKeyId(null);
    setHoveredShortcutId(null);
    setHoveredKeyId(null);
  }, []);

  const selectFilter = useCallback((next: ShortcutFilter) => {
    setFilter(next);
    setSelectedShortcutId(null);
    setSelectedKeyId(null);
  }, []);

  const toggleKey = useCallback(
    (key: KeyboardKey) => {
      if (!boundKeyIds.has(key.id)) return;
      setSelectedShortcutId(null);
      setSelectedKeyId(prev => (prev === key.id ? null : key.id));
    },
    [boundKeyIds],
  );

  const toggleShortcut = useCallback((entry: ShortcutEntry) => {
    setSelectedKeyId(null);
    setSelectedShortcutId(prev => (prev === entry.id ? null : entry.id));
  }, []);

  return {
    entries,
    isMac,
    setIsMac,
    filter,
    rows,
    filterTabs,
    groupedShortcuts,
    boundKeyIds,
    primaryKeyIds,
    highlightedKeyIds,
    pressedKeys,
    selectedKeyId,
    inspectedShortcuts,
    activeShortcutIds,
    setHoveredKeyId,
    setHoveredShortcutId,
    selectFilter,
    toggleKey,
    toggleShortcut,
  };
}
