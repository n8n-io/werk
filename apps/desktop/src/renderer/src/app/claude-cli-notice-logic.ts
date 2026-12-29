export const SNOOZE_7_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
export const SNOOZE_30_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export interface ClaudeCliNoticePreference {
  /** Version dismissed via "Dismiss" / close button (re-notifies when a newer version ships). */
  dismissedVersion?: string;
  /** Epoch ms until which Claude CLI update notices are hidden. */
  snoozeUntil?: number;
  /** Permanently hides Claude CLI update notices. */
  neverShow?: boolean;
}

/**
 * Parses stored notice preference from localStorage.
 * Also supports legacy plain version strings (e.g. "2.1.358") from earlier builds.
 */
export function parseClaudeCliNoticePreference(
  raw: string | null,
): ClaudeCliNoticePreference {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};

  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return {dismissedVersion: trimmed};
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    const record = parsed as Record<string, unknown>;
    const pref: ClaudeCliNoticePreference = {};

    if (
      typeof record.dismissedVersion === 'string' &&
      record.dismissedVersion.trim().length > 0
    ) {
      pref.dismissedVersion = record.dismissedVersion.trim();
    }

    if (
      typeof record.snoozeUntil === 'number' &&
      Number.isFinite(record.snoozeUntil) &&
      record.snoozeUntil > 0
    ) {
      pref.snoozeUntil = record.snoozeUntil;
    }

    if (record.neverShow === true) {
      pref.neverShow = true;
    }

    return pref;
  } catch {
    return {};
  }
}

export function serializeClaudeCliNoticePreference(
  preference: ClaudeCliNoticePreference,
): string {
  return JSON.stringify(preference);
}

/** Pure decision helper for whether to show the Claude CLI update notice. */
export function shouldShowClaudeCliNotice(args: {
  updateAvailable: boolean;
  latestVersion: string | null;
  preference: ClaudeCliNoticePreference;
  offeredVersion: string | undefined;
  now?: number;
}): args is {
  updateAvailable: true;
  latestVersion: string;
  preference: ClaudeCliNoticePreference;
  offeredVersion: string | undefined;
  now?: number;
} {
  if (!args.updateAvailable || !args.latestVersion) return false;
  if (args.preference.neverShow) return false;

  const now = args.now ?? Date.now();

  if (
    typeof args.preference.snoozeUntil === 'number' &&
    now < args.preference.snoozeUntil
  ) {
    return false;
  }

  if (args.preference.dismissedVersion === args.latestVersion) return false;
  if (args.offeredVersion === args.latestVersion) return false;

  return true;
}
