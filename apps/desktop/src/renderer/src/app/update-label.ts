import type {UpdateState} from '@n8n-werk/protocol/host-api/ipc';

export interface UpdateBadge {
  label: string;
  version: string;
  releasesBehind?: number;
  releasesBehindCapped?: boolean;
}

/** Count published releases, not patch numbers. The feed only includes recent versions. */
export function updateBadge({
  status,
  version,
  next,
  releases,
}: UpdateState): UpdateBadge | null {
  if (status !== 'ready' || !next || next === version) return null;

  if (releases?.[0]?.version !== next) {
    return {label: 'Update', version: next};
  }

  const index = releases.findIndex(r => r.version === version);

  if (index < 0) {
    return {
      label: `Update · ${releases.length}+ behind`,
      version: next,
      releasesBehind: releases.length,
      releasesBehindCapped: true,
    };
  }

  return {
    label: `Update · ${index} behind`,
    version: next,
    releasesBehind: index,
    releasesBehindCapped: false,
  };
}
