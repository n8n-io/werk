import {BlocksIcon, LayoutDashboardIcon, UserRoundIcon} from 'lucide-react';
import type {ReactNode} from 'react';

import {ProjectGlyph} from '@/features/projects';
import {SidebarNav, SidebarSection} from '@/features/sidebar/sidebar-parts';
import {cn} from '@/lib/utils';

import {type MemoryData, type MemoryView, placeView} from './use-memory';

/** The Memory page's sidebar: what needs you, then every place memory is kept. */
export function MemoryNav({
  data,
  view,
  onView,
}: {
  data: MemoryData;
  view: MemoryView;
  onView: (view: MemoryView) => void;
}): ReactNode {
  const item = (
    target: MemoryView,
    icon: ReactNode,
    label: string,
    count?: number,
    attention = false,
  ) => (
    <SidebarNav
      key={target}
      active={view === target}
      aria-current={view === target ? 'page' : undefined}
      onClick={() => onView(target)}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && count > 0 && (
        <span
          className={cn(
            'shrink-0 type-caption text-muted-soft tabular-nums',
            attention &&
              'inline-flex h-5 min-w-5 items-center justify-center rounded-(--radius-pill) bg-primary px-1.5 font-medium text-primary-foreground',
          )}
        >
          {count}
        </span>
      )}
    </SidebarNav>
  );

  return (
    <>
      <SidebarSection>Memory</SidebarSection>
      <div className="flex flex-col gap-0.5">
        {item(
          'pending',
          <LayoutDashboardIcon size={14} />,
          'Overview',
          data.pending.length,
          true,
        )}
      </div>

      <SidebarSection className="mt-5">Remembered</SidebarSection>
      <div className="flex flex-col gap-0.5">
        {data.places.map(p =>
          item(
            placeView(p.key),
            p.project ? (
              <ProjectGlyph icon={p.project.icon} size={14} />
            ) : p.scope.kind === 'system' ? (
              <BlocksIcon size={14} />
            ) : (
              <UserRoundIcon size={14} />
            ),
            p.name,
            data.counts.get(p.key) ?? 0,
          ),
        )}
      </div>
    </>
  );
}
