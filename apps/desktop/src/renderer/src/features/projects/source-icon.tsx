import type {SourceKind} from '@n8n-werk/protocol/host-api/types';

import {BranchIcon, FolderIcon} from '@/components/icons';

export function SourceIcon({
  kind,
  size = 14,
}: {
  kind: SourceKind;
  size?: number;
}) {
  switch (kind) {
    case 'folder':
      return <FolderIcon size={size} />;
    case 'repo':
      return <BranchIcon size={size} />;
  }
}
