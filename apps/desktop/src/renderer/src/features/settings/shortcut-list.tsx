import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  Columns2Icon,
  CopyIcon,
  CornerDownLeftIcon,
  EraserIcon,
  FileSearchIcon,
  FolderIcon,
  GitBranchIcon,
  HashIcon,
  Maximize2Icon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  MessagesSquareIcon,
  MicIcon,
  PanelRightIcon,
  PlusIcon,
  QuoteIcon,
  RadioIcon,
  Redo2Icon,
  RotateCcwIcon,
  Rows2Icon,
  SaveIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  SquarePenIcon,
  TerminalIcon,
  Undo2Icon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
  type LucideIcon,
} from 'lucide-react';

import {cn} from '@/lib/utils';

import {
  SHORTCUT_CATEGORIES,
  type ShortcutCategory,
  type ShortcutEntry,
  type ShortcutIconName,
  formatAlternateKeys,
  formatShortcutKeys,
} from './shortcut-catalog';
import type {ShortcutGroup} from './use-shortcuts-view';

const SHORTCUT_ICONS: Record<ShortcutIconName, LucideIcon> = {
  search: SearchIcon,
  threads: MessagesSquareIcon,
  'file-search': FileSearchIcon,
  compose: SquarePenIcon,
  settings: SettingsIcon,
  terminal: TerminalIcon,
  'tab-plus': PlusIcon,
  close: XIcon,
  'split-right': Columns2Icon,
  'split-down': Rows2Icon,
  'tab-next': ArrowRightIcon,
  'tab-prev': ArrowLeftIcon,
  hash: HashIcon,
  panel: PanelRightIcon,
  folder: FolderIcon,
  git: GitBranchIcon,
  ports: RadioIcon,
  find: SearchIcon,
  'arrow-down': ArrowDownIcon,
  'arrow-up': ArrowUpIcon,
  'arrow-left': ArrowLeftIcon,
  'arrow-right': ArrowRightIcon,
  send: SendIcon,
  newline: CornerDownLeftIcon,
  expand: Maximize2Icon,
  undo: Undo2Icon,
  redo: Redo2Icon,
  quote: QuoteIcon,
  comment: MessageSquarePlusIcon,
  eraser: EraserIcon,
  save: SaveIcon,
  copy: CopyIcon,
  'zoom-in': ZoomInIcon,
  'zoom-out': ZoomOutIcon,
  'zoom-reset': RotateCcwIcon,
  reorder: ArrowUpDownIcon,
  mic: MicIcon,
};

function ShortcutIcon({name}: {name: ShortcutIconName}) {
  const Icon = SHORTCUT_ICONS[name] ?? MessageSquareIcon;

  return <Icon size={15} />;
}

function categoryLabel(category: ShortcutCategory): string {
  return (
    SHORTCUT_CATEGORIES.find(item => item.id === category)?.label ?? category
  );
}

function Keycaps({tokens}: {tokens: readonly string[]}) {
  return tokens.map((token, i) => (
    <kbd
      key={`${token}-${i}`}
      className="inline-grid h-[26px] min-w-[26px] place-items-center rounded-(--radius-xs) border border-hairline-strong bg-surface-soft px-1.5 font-sans text-[12px] font-medium text-ink shadow-[0_1px_0_var(--color-hairline-strong)]"
    >
      {token}
    </kbd>
  ));
}

function KeyCombo({entry, isMac}: {entry: ShortcutEntry; isMac: boolean}) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <Keycaps tokens={formatShortcutKeys(entry, isMac)} />
      {formatAlternateKeys(entry, isMac).map(tokens => (
        <span key={tokens.join('+')} className="inline-flex items-center gap-1">
          <span className="px-0.5 type-caption text-muted-ink">or</span>
          <Keycaps tokens={tokens} />
        </span>
      ))}
    </span>
  );
}

export function ShortcutList({
  isMac,
  inspected,
  groups,
  activeIds,
  onToggle,
  onHover,
}: {
  isMac: boolean;
  inspected: readonly ShortcutEntry[];
  groups: readonly ShortcutGroup[];
  activeIds: ReadonlySet<string>;
  onToggle: (entry: ShortcutEntry) => void;
  onHover: (shortcutId: string | null) => void;
}) {
  return (
    <>
      <div
        aria-live="polite"
        data-testid="shortcut-inspector"
        className="mt-3.5 flex min-h-[66px] flex-col justify-center gap-2.5 overflow-hidden rounded-(--radius-card) border border-hairline raised px-4 py-3"
      >
        {inspected.length > 0 ? (
          inspected.map(entry => (
            <div key={entry.id} className="flex items-center gap-3">
              <span className="inline-grid size-7 shrink-0 place-items-center rounded-(--radius-xs) bg-[color-mix(in_srgb,var(--color-primary)_14%,var(--color-surface))] text-cta">
                <ShortcutIcon name={entry.icon} />
              </span>
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex items-center gap-2 type-small">
                  <strong className="font-medium text-ink">
                    {entry.label}
                  </strong>
                  <span className="rounded-full bg-surface-soft px-2 py-0.5 text-[11px] text-muted-ink">
                    {categoryLabel(entry.category)}
                  </span>
                </div>
                <p className="m-0 type-small text-muted-ink">
                  {entry.description}
                </p>
              </div>
              <KeyCombo entry={entry} isMac={isMac} />
            </div>
          ))
        ) : (
          <p className="m-0 text-center type-small text-muted-ink">
            Select any highlighted keycap or shortcut below to preview its key
            combination.
          </p>
        )}
      </div>

      <div className="mt-6 flex flex-col gap-5">
        {groups.map(group => (
          <section key={group.id} className="flex flex-col gap-2">
            <h2 className="m-0 type-eyebrow font-semibold tracking-wider text-muted-ink uppercase">
              {group.label}
            </h2>
            <div className="flex flex-col overflow-hidden rounded-(--radius-card) border border-hairline raised">
              {group.items.map(entry => {
                const isActive = activeIds.has(entry.id);

                return (
                  <button
                    key={entry.id}
                    type="button"
                    data-testid={`shortcut-row-${entry.id}`}
                    onClick={() => onToggle(entry)}
                    onMouseEnter={() => onHover(entry.id)}
                    onMouseLeave={() => onHover(null)}
                    onFocus={() => onHover(entry.id)}
                    onBlur={() => onHover(null)}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-3 border-b border-hairline-soft bg-transparent px-4 py-2.5 text-left text-ink transition-colors duration-100 last:border-b-0 hover:bg-floor-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring',
                      isActive &&
                        'bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] hover:bg-[color-mix(in_srgb,var(--color-primary)_12%,var(--color-surface))]',
                    )}
                  >
                    <span
                      className={cn(
                        'inline-grid size-7 shrink-0 place-items-center rounded-(--radius-xs) bg-surface-soft text-muted-ink',
                        isActive &&
                          'bg-[color-mix(in_srgb,var(--color-primary)_14%,var(--color-surface))] text-cta',
                      )}
                    >
                      <ShortcutIcon name={entry.icon} />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="type-small font-medium text-ink">
                        {entry.label}
                      </span>
                      <span className="type-small text-muted-ink">
                        {entry.description}
                      </span>
                    </span>
                    <KeyCombo entry={entry} isMac={isMac} />
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
