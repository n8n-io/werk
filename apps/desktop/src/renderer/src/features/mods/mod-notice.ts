import type {ModStatus, ModView} from '@n8n-werk/protocol/host-api/mods';

/** The notice about a mod, so that the mod's own page can take it away. */
export const modNoticeId = (modId: string): string => `mod-stopped:${modId}`;

/**
 * What to tell the user about a mod that has stopped or waits for them, if anything. `before` is its status when last
 * looked at; `first` is the look as the app opens, when only a mod that ran until it changed is news.
 */
export function modNotice(
  mod: ModView,
  before: ModStatus | undefined,
  first: boolean,
): {title: string; line: string} | null {
  if (before === 'active' && mod.status === 'error')
    return {
      title: `${mod.name} was turned off`,
      line: 'It kept failing. The rest of the app is not affected.',
    };

  if (
    mod.status !== 'needs-review' ||
    before === 'needs-review' ||
    !mod.review?.on
  )
    return null;

  if (mod.newAsks)
    return {
      title: `${mod.name} asks for something new`,
      line: 'It stopped until you agree.',
    };

  if (mod.review.changed)
    return {
      title: `${mod.name} changed`,
      line: 'It stopped until you approve what it is now.',
    };

  return first
    ? null
    : {
        title: `${mod.name} is a new mod`,
        line: 'It stays off until you approve it.',
      };
}
