/** Pure decision helper for whether to show the Claude CLI update notice. */
export function shouldShowClaudeCliNotice(args: {
  updateAvailable: boolean;
  latestVersion: string | null;
  dismissedVersion: string | null;
  offeredVersion: string | undefined;
}): args is {
  updateAvailable: true;
  latestVersion: string;
  dismissedVersion: string | null;
  offeredVersion: string | undefined;
} {
  if (!args.updateAvailable || !args.latestVersion) return false;
  if (args.dismissedVersion === args.latestVersion) return false;
  if (args.offeredVersion === args.latestVersion) return false;

  return true;
}
