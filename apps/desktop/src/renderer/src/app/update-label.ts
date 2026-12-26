import type {UpdateState} from '@n8n-werk/protocol/host-api/ipc';

/** Count published releases, not patch numbers. The feed only includes recent versions. */
export function updateLabel({status, version, next, releases}: UpdateState) {
  if (status !== 'ready' || !next || next === version) return null;
  if (releases?.[0]?.version !== next) return 'Update';

  const index = releases.findIndex(r => r.version === version);
  const count = index < 0 ? `${releases.length}+` : index;

  return `Update · ${count} behind`;
}
