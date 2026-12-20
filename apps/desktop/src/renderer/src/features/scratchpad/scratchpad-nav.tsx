import type {ScratchpadPad} from '@n8n-werk/protocol';
import {
  ActivityIcon,
  FileTextIcon,
  PlusIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import type {ReactNode} from 'react';

import {SidebarNav, SidebarSection} from '@/features/sidebar/sidebar-parts';

import type {ScratchpadState} from './use-scratchpad';

function padIcon(pad: ScratchpadPad): ReactNode {
  switch (pad.kind) {
    case 'status-ledger':
      return <ActivityIcon size={14} />;
    case 'trace-audit':
      return <ShieldCheckIcon size={14} />;
    default:
      return <FileTextIcon size={14} />;
  }
}

/** The Scratchpad page's sidebar: well-known shared ledgers, custom pads, and a button to create a new pad. */
export function ScratchpadNav({data}: {data: ScratchpadState}): ReactNode {
  const renderItem = (pad: ScratchpadPad) => {
    const active = data.selectedPad.id === pad.id;

    return (
      <SidebarNav
        key={pad.id}
        active={active}
        aria-current={active ? 'page' : undefined}
        onClick={() => data.selectPad(pad.id)}
      >
        {padIcon(pad)}
        <span className="min-w-0 flex-1 truncate">{pad.title}</span>
        {pad.entryCount > 0 && (
          <span className="shrink-0 type-caption text-muted-soft tabular-nums">
            {pad.entryCount}
          </span>
        )}
      </SidebarNav>
    );
  };

  return (
    <>
      <SidebarSection>Ledgers</SidebarSection>
      <div className="flex flex-col gap-0.5">
        {data.wellKnownPads.map(renderItem)}
      </div>

      <SidebarSection className="mt-5">Pads</SidebarSection>
      <div className="flex flex-col gap-0.5">
        {data.customPads.map(renderItem)}
        <SidebarNav active={false} onClick={() => data.setNewPadOpen(true)}>
          <PlusIcon size={14} />
          <span className="min-w-0 flex-1 truncate">New pad</span>
        </SidebarNav>
      </div>
    </>
  );
}
