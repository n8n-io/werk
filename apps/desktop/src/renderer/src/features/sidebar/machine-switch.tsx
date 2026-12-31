import type {Placement, ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {CheckIcon, ChevronDownIcon, CloudIcon, LaptopIcon} from 'lucide-react';
import type {ReactNode} from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import {sideNeed} from './thread-needs';

const SIDES = [
  {id: 'local', label: 'Local', Icon: LaptopIcon},
  {id: 'cloud', label: 'Cloud', Icon: CloudIcon},
] as const;

/**
 * Switches a project between this computer's places and Cloud's via a compact dropdown, keeping an indicator dot on the
 * trigger when the other side has threads that need attention. Shown only while the `cloud` feature flag is on.
 */
export function MachineSwitch({
  value,
  onChange,
  threads,
}: {
  value: Placement;
  onChange: (side: Placement) => void;
  /** The project's threads, for the other side's dot. */
  threads: ThreadSummary[];
}): ReactNode {
  const active = value === 'cloud' ? SIDES[1] : SIDES[0];
  const other = value === 'cloud' ? SIDES[0] : SIDES[1];
  const otherNeed = sideNeed(
    threads.filter(t =>
      other.id === 'cloud' ? t.placement === 'cloud' : t.placement !== 'cloud',
    ),
  );

  const ActiveIcon = active.Icon;
  const label = otherNeed
    ? `${active.label} (${other.label}: ${otherNeed.text})`
    : `Machine: ${active.label}`;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label={label}
            title={label}
            onClick={e => e.stopPropagation()}
            onPointerDown={e => e.stopPropagation()}
            className="relative flex h-6 cursor-pointer items-center gap-1.5 rounded-(--radius-xs) px-2 text-[11px] font-medium text-ink transition-colors duration-(--duration-fast) hover:bg-floor-hover"
          />
        }
      >
        <ActiveIcon size={12} className="text-muted-ink" />
        <span>{active.label}</span>
        {otherNeed && <span className={otherNeed.dot} />}
        <ChevronDownIcon size={10} className="text-muted-soft" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6} className="min-w-40">
        {SIDES.map(({id, label: name, Icon}) => {
          const selected = value === id;

          return (
            <DropdownMenuItem
              key={id}
              icon={<Icon size={13} />}
              rightContent={
                <>
                  {!selected && otherNeed && <span className={otherNeed.dot} />}
                  {selected && (
                    <CheckIcon size={12} className="text-muted-soft" />
                  )}
                </>
              }
              onClick={() => onChange(id)}
            >
              <span className="flex-1">{name}</span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
