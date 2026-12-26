import {ChevronDownIcon} from 'lucide-react';
import type {ComponentProps, ReactElement, ReactNode} from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {cn} from '@/lib/utils';

export interface SplitMenuItem {
  label: string;
  /** What choosing it does, under the label. */
  detail?: string;
  /** Leading icon beside the label. */
  icon?: ReactNode;
  onClick: () => void;
}

/** The chevron half of a split button: other ways to do what the button beside it does. */
export function SplitMenu({
  items,
  trigger,
  sideOffset = 5,
  className,
  ...content
}: {
  items: SplitMenuItem[];
  /** The chevron's button, styled to join the one beside it. */
  trigger: ReactElement;
} & Pick<
  ComponentProps<typeof DropdownMenuContent>,
  'align' | 'anchor' | 'className' | 'positionerClassName' | 'sideOffset'
>) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger aria-label="More options" render={trigger}>
        <ChevronDownIcon className="transition-transform duration-150 group-data-popup-open/split-trigger:rotate-180" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        sideOffset={sideOffset}
        className={cn(
          'min-w-0 max-w-60 rounded-xl p-1 shadow-(--shadow-md)',
          className,
        )}
        {...content}
      >
        {items.map(item => (
          <DropdownMenuItem
            key={item.label}
            className="h-auto cursor-pointer items-start gap-2 rounded-lg px-2.5 py-1.5"
            onClick={item.onClick}
          >
            {item.icon && (
              <span className="mt-0.5 flex shrink-0 items-center text-muted-ink group-data-highlighted/dropdown-menu-item:text-ink [&_svg]:size-3">
                {item.icon}
              </span>
            )}
            <span className="flex min-w-0 flex-col">
              <span className="text-[11.5px] font-medium leading-tight text-ink">
                {item.label}
              </span>
              {item.detail && (
                <span className="mt-0.5 whitespace-normal text-[11px] leading-[1.35] text-muted-soft">
                  {item.detail}
                </span>
              )}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
