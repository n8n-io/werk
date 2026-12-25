import type {FeatureFlagId} from '@n8n-werk/protocol';

/**
 * The Settings tabs to offer, in the sidebar, the palette and the page itself: one behind a feature flag (or any of
 * `flags`) shows only while a matching flag is on, and a `localOnly` tab shows only on the desktop app. A phone using
 * the desktop app (`onPhone`) gets the `perDevice` ones: the rest is changed on the computer.
 */
export function shownTabs<T extends {id: string}>(
  tabs: readonly T[],
  on: (flag: FeatureFlagId) => boolean,
  isLocal = true,
  onPhone = false,
): T[] {
  return tabs.filter(t => {
    if (onPhone && !('perDevice' in t && t.perDevice)) return false;
    if ('localOnly' in t && t.localOnly && !isLocal) return false;
    if ('flag' in t && t.flag) return on(t.flag as FeatureFlagId);

    if ('flags' in t && Array.isArray(t.flags)) {
      return (t.flags as readonly FeatureFlagId[]).some(on);
    }

    return true;
  });
}

/**
 * The tab to open: the saved one while it's offered, else `fallback`. A tab whose flag is off (e.g. Cloud, opened from
 * an old error) opens Feature flags instead, where it's turned on.
 */
export function tabToOpen<Id extends string>(
  saved: Id,
  shown: readonly {id: string}[],
  fallback: Id,
): Id {
  return shown.some(t => t.id === saved) ? saved : fallback;
}
