import type {SkillInfo} from '@n8n-werk/protocol';
import {SparklesIcon} from 'lucide-react';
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
import {McpLogo} from '@/features/mcp';

/**
 * The skills list a `/` in the composer opens. The search is what's typed after the `/` in the composer itself, which
 * keeps focus and drives the keys (arrows to move, Enter or Tab to pick, Esc to keep typing); this only shows matches.
 */
export function SkillPicker({
  anchor,
  side = 'top',
  skills,
  matches,
  active,
  onActive,
  onPick,
  onDismiss,
}: {
  /** What it opens next to: the composer box, or the caret in focus mode. */
  anchor: React.ComponentProps<typeof PopoverContent>['anchor'];
  side?: 'top' | 'bottom';
  skills: SkillInfo[];
  matches: SkillInfo[];
  active: number;
  onActive: (index: number) => void;
  onPick: (skill: SkillInfo) => void;
  onDismiss: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const selected = matches[active];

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
        aria-label="Skills"
        anchor={anchor}
        side={side}
        align="start"
        sideOffset={6}
        // Focus stays in the composer, where the search is typed.
        initialFocus={false}
        finalFocus={false}
        className={commandPanelClass}
        // Clicking in the list mustn't take focus from the composer.
        onMouseDown={e => e.preventDefault()}
      >
        <div ref={listRef} className="p-1">
          {/* A fixed height whatever the query matches, so the popover doesn't jump as you type. */}
          <div className="h-44 overflow-y-auto">
            {matches.length === 0 ? (
              <CommandNote>
                {skills.length ? 'No matching skills' : 'No skills yet'}
              </CommandNote>
            ) : (
              <CommandLabel>Skills</CommandLabel>
            )}
            {matches.map((s, i) => {
              const colon = s.scope === 'mcp' ? s.name.indexOf(':') : -1;
              const mcpServer = colon > 0 ? s.name.slice(0, colon) : null;
              const displayName =
                mcpServer !== null ? s.name.slice(colon + 1) : s.name;

              return (
                <CommandItem
                  key={`${s.scope}:${s.name}`}
                  data-item={i}
                  active={i === active}
                  onMouseMove={() => i !== active && onActive(i)}
                  onClick={() => onPick(s)}
                  title={s.file}
                  // The same highlight as the ⌘K palette and quick open, which the faint menu tint is too quiet beside.
                  className={paletteItemClass}
                >
                  <SparklesIcon size={14} className="shrink-0 text-muted-ink" />
                  <span className="min-w-0 flex-1 truncate">{displayName}</span>
                  {s.scope === 'global' && <CommandMeta>global</CommandMeta>}
                  {s.scope === 'app' && <CommandMeta>built in</CommandMeta>}
                  {s.scope === 'learned' && <CommandMeta>learned</CommandMeta>}
                  {s.scope === 'mcp' && (
                    <CommandMeta className="inline-flex items-center gap-1">
                      <McpLogo server={mcpServer ?? ''} size={12} />
                      <span>{mcpServer ?? 'mcp'}</span>
                    </CommandMeta>
                  )}
                </CommandItem>
              );
            })}
          </div>
        </div>
        {selected && (
          // The clamp sits on an inner element: on the padded box itself, the 4th line shows half-cut in the padding.
          <div className="shrink-0 border-t border-hairline-soft px-3 py-2 type-caption text-muted-ink">
            <p className="line-clamp-3">{selected.description}</p>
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
