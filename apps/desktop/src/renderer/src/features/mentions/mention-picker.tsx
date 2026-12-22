import {useEffect, useRef} from 'react';

import {
  CommandFooter,
  CommandItem,
  CommandLabel,
  CommandMeta,
  CommandNote,
  commandPanelClass,
} from '@/components/ui/command';
import {Popover, PopoverContent} from '@/components/ui/popover';
import {paletteItemClass} from '@/features/command-palette/command-palette';
import {cn} from '@/lib/utils';

import {type Mention, mentionDoes} from './mention';
import {MentionIcon} from './mention-chip';
import {chipLabel} from './mention-chip-style';
import {useMentionDirectory} from './mention-directory';
import type {MentionSection} from './mention-search';

/**
 * The list an `@` in the composer opens: files, threads, projects, bots and apps, in sections. Like the skills list, the
 * search is what's typed after the `@` in the composer, which keeps focus and drives the keys; this only shows matches.
 */
export function MentionPicker({
  anchor,
  side = 'top',
  sections,
  searching,
  active,
  onActive,
  onPick,
  onDismiss,
}: {
  /** What it opens next to: the composer box, or the caret in focus mode. */
  anchor: React.ComponentProps<typeof PopoverContent>['anchor'];
  side?: 'top' | 'bottom';
  sections: MentionSection[];
  /** Files are still being looked for. */
  searching: boolean;
  active: number;
  onActive: (index: number) => void;
  onPick: (mention: Mention) => void;
  onDismiss: () => void;
}) {
  const dir = useMentionDirectory();
  const listRef = useRef<HTMLDivElement>(null);
  const flat = sections.flatMap(s => s.rows);
  const selected = flat[active]?.mention;

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-item="${active}"]`)
      ?.scrollIntoView({block: 'nearest'});
  }, [active]);

  return (
    <Popover
      open
      onOpenChange={next => {
        if (!next) onDismiss();
      }}
    >
      <PopoverContent
        aria-label="Mentions"
        anchor={anchor}
        side={side}
        align="start"
        sideOffset={6}
        // Focus stays in the composer, where the search is typed.
        initialFocus={false}
        finalFocus={false}
        className={cn(commandPanelClass, 'w-[23rem]')}
        // Clicking in the list mustn't take focus from the composer.
        onMouseDown={e => e.preventDefault()}
      >
        <div ref={listRef} className="p-1">
          {/* A fixed height whatever the query matches, so the popover doesn't jump as you type. */}
          <div className="h-64 overflow-x-hidden overflow-y-auto">
            {flat.length === 0 && (
              <CommandNote>
                {searching ? 'Looking…' : 'Nothing by that name'}
              </CommandNote>
            )}
            {sections.map((s, si) => {
              const offset = sections
                .slice(0, si)
                .reduce((n, prev) => n + prev.rows.length, 0);

              return (
                <div key={s.label}>
                  <CommandLabel>{s.label}</CommandLabel>
                  {s.rows.map((r, ri) => {
                    const at = offset + ri;

                    return (
                      <CommandItem
                        key={`${s.label}:${r.mention.target}`}
                        data-item={at}
                        active={at === active}
                        onMouseMove={() => at !== active && onActive(at)}
                        onClick={() => onPick(r.mention)}
                        title={
                          r.mention.kind === 'file' ||
                          r.mention.kind === 'folder'
                            ? r.mention.target
                            : undefined
                        }
                        // The same highlight as the ⌘K palette and the skills list.
                        className={paletteItemClass}
                      >
                        <span className="flex size-4 shrink-0 items-center justify-center text-muted-ink">
                          <MentionIcon m={r.mention} dir={dir} size={14} />
                        </span>
                        <span
                          className={
                            r.meta
                              ? 'max-w-[60%] shrink-0 truncate'
                              : 'min-w-0 truncate'
                          }
                        >
                          {chipLabel(r.mention)}
                        </span>
                        {r.meta && (
                          <CommandMeta className="ml-auto min-w-0 shrink truncate pl-3">
                            {r.meta}
                          </CommandMeta>
                        )}
                      </CommandItem>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
        {selected && (
          <div className="shrink-0 border-t border-hairline-soft px-3 py-2 type-caption text-muted-ink">
            <p className="line-clamp-2">{mentionDoes(selected)}</p>
          </div>
        )}
        <CommandFooter
          keys={[
            ['↵', 'Insert'],
            ['esc', 'Keep typing'],
          ]}
        />
      </PopoverContent>
    </Popover>
  );
}
