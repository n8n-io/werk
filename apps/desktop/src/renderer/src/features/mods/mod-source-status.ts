import type {ModSourceView} from '@n8n-werk/protocol/host-api/mods';

import {relativeTime} from '../../lib/relative-time';

function ago(time: string): string {
  const age = relativeTime(Date.parse(time));
  if (age === 'now') return 'just now';

  return /^\d+[mhd]$/.test(age) ? `${age} ago` : `on ${age}`;
}

/** One line on how an installed mod stands to its repository. */
export function sourceStatus(source: ModSourceView): string {
  if (source.problem) return `Couldn’t check. ${source.problem}`;
  if (source.update) return `${source.update} is available.`;
  if (source.follows === 'fixed')
    return 'Stays at this version, as you chose it when you added it.';

  return source.checkedAt
    ? `Up to date, checked ${ago(source.checkedAt)}.`
    : 'Not checked yet.';
}
