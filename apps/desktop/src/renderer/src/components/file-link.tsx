import {
  CopyIcon,
  ExternalLinkIcon,
  FileIcon,
  FolderTreeIcon,
  GlobeIcon,
  PanelTopIcon,
} from 'lucide-react';
import {type ReactNode, useEffect, useMemo, useState} from 'react';

import {FileThemeIcon} from '@/components/file-theme-icon';
import {FolderIcon} from '@/components/icons';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {useArtifacts} from '@/features/artifacts/context';
import {SplitContextSubmenu, SplitDropdownSubmenu} from '@/features/panes';
import {host, local as localApi} from '@/lib/host';
import {cn} from '@/lib/utils';

import {
  type FindFilesBatchFn,
  type FoundFile,
  isActiveFileScope,
  peekFileCandidates,
  resolveFileCandidates,
  sameFoundFile,
} from './file-link-cache';
import {
  parseLocationLine,
  revealLabel,
  splitFilePath,
  stripLocation,
} from './file-paths';

const CHIP_TRIGGER =
  'mx-px inline cursor-pointer rounded-[6px] box-decoration-clone bg-ink/6 py-px pr-1.5 pl-1 align-baseline font-mono text-[0.86em] whitespace-normal wrap-anywhere text-ink no-underline transition-colors duration-(--duration-fast) hover:bg-ink/11 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent data-popup-open:bg-ink/11';

const INLINE_TRIGGER =
  'cursor-pointer wrap-anywhere underline decoration-link-underline/40 decoration-dotted underline-offset-3 hover:decoration-current hover:decoration-solid focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent data-popup-open:decoration-current';

const SCOPE_MISMATCH_RE = /active checkout/i;

/**
 * Batches lookups over `host.findFiles` bound to `scope`. Scope-mismatch errors propagate so stale responses are
 * dropped; older remote hosts without `findFiles` fall back to per-path `host.findFile` marked `cacheable: false`
 * so unscoped responses are never stored in the checkout cache.
 */
const findFilesBatch: FindFilesBatchFn = (paths, scope) =>
  host.findFiles(paths, scope).catch(async err => {
    if (err instanceof Error && SCOPE_MISMATCH_RE.test(err.message)) {
      throw err;
    }

    if (!isActiveFileScope(scope)) {
      throw new Error(
        'File lookup scope no longer matches the active checkout.',
      );
    }

    const hits = await Promise.all(
      paths.map(path => host.findFile(path).catch(() => null)),
    );

    if (!isActiveFileScope(scope)) {
      throw new Error(
        'File lookup scope no longer matches the active checkout.',
      );
    }

    return {hits, cacheable: false};
  });

function FileLinkChip({
  rawPath,
  found,
  label,
  loc,
}: {
  rawPath: string;
  found: FoundFile;
  label: string;
  loc: string;
}) {
  const fallbackIcon = found.dir ? (
    <FolderIcon size={12} className="opacity-75" />
  ) : (
    <FileIcon size={12} className="opacity-75" />
  );

  return (
    <code dir="ltr" data-file-path={rawPath} className="font-mono text-inherit">
      <span className="mr-1 inline-flex -translate-y-px items-center align-middle text-muted-ink">
        <FileThemeIcon
          name={found.relative}
          dir={found.dir}
          size={12}
          fallback={fallbackIcon}
        />
      </span>
      <span>{label}</span>
      {loc && <span className="text-muted-ink">{loc}</span>}
    </code>
  );
}

function FileLinkTooltip({found, loc}: {found: FoundFile; loc: string}) {
  const fullPath =
    found.dir && !found.relative.endsWith('/')
      ? `${found.relative}/`
      : found.relative;

  const {dir, name} = splitFilePath(fullPath);

  return (
    <TooltipContent className="max-w-md font-mono text-[11px] font-normal break-all">
      <span dir="ltr">
        {dir && <span className="text-muted-soft">{dir}</span>}
        <span className="text-ink">{name}</span>
        {loc && <span className="text-muted-ink">{loc}</span>}
      </span>
    </TooltipContent>
  );
}

function FileMenuBody({
  found,
  line,
  openFile,
  canSplit,
  local,
  onOpen,
  mode,
}: {
  found: FoundFile;
  line?: number;
  openFile?: (
    target: string,
    split?: 'left' | 'right' | 'top' | 'bottom',
    line?: number,
  ) => void;
  canSplit?: boolean;
  local: ReturnType<typeof localApi>;
  onOpen: (action: 'reveal' | 'browser' | 'default') => void;
  mode: 'context' | 'dropdown';
}) {
  const Group = mode === 'context' ? ContextMenuGroup : DropdownMenuGroup;
  const Label = mode === 'context' ? ContextMenuLabel : DropdownMenuLabel;
  const Item = mode === 'context' ? ContextMenuItem : DropdownMenuItem;
  const Separator =
    mode === 'context' ? ContextMenuSeparator : DropdownMenuSeparator;

  const SplitSubmenu =
    mode === 'context' ? SplitContextSubmenu : SplitDropdownSubmenu;

  return (
    <>
      <Group>
        <Label className="max-w-80 truncate font-mono">{found.relative}</Label>
        {openFile && (
          <Item
            icon={found.dir ? <FolderTreeIcon /> : <PanelTopIcon />}
            onClick={() =>
              openFile(found.target, undefined, found.dir ? undefined : line)
            }
          >
            {found.dir ? 'Show in Files' : 'Open as artifact'}
          </Item>
        )}
        {openFile && canSplit && !found.dir && (
          <SplitSubmenu onSplit={edge => openFile(found.target, edge, line)} />
        )}
        {local && (
          <>
            {!found.dir && (
              <Item icon={<GlobeIcon />} onClick={() => onOpen('browser')}>
                Open in browser
              </Item>
            )}
            <Item icon={<FolderIcon />} onClick={() => onOpen('reveal')}>
              {revealLabel(host.platform)}
            </Item>
            <Item icon={<ExternalLinkIcon />} onClick={() => onOpen('default')}>
              Open in default app
            </Item>
          </>
        )}
      </Group>
      <Separator />
      <Item
        icon={<CopyIcon />}
        onClick={() => void navigator.clipboard.writeText(found.relative)}
      >
        Copy path
      </Item>
      {!found.dir && line !== undefined && (
        <Item
          icon={<CopyIcon />}
          onClick={() =>
            void navigator.clipboard.writeText(`${found.relative}:${line}`)
          }
        >
          Copy path with line
        </Item>
      )}
    </>
  );
}

export function FileLink({
  path,
  fallbackPaths,
  fallback,
  children,
  className,
  variant = 'inline',
  shortLabel,
}: {
  /** The path as the agent wrote it, possibly with a line number. */
  path: string;
  /** Additional candidate paths to try if `path` isn't found (e.g. folder-root fallback for Markdown links). */
  fallbackPaths?: string[];
  fallback: ReactNode;
  children?: ReactNode;
  className?: string;
  /** `chip` renders a soft-tinted short filename with a file icon; `inline` keeps `children` underlined. */
  variant?: 'inline' | 'chip';
  /** Disambiguated short label for `variant="chip"` (defaults to the filename). */
  shortLabel?: string;
}): ReactNode {
  const primary = stripLocation(path.trim());
  const extrasKey =
    fallbackPaths?.map(p => stripLocation(p.trim())).join('\0') ?? '';

  const {openFile, canSplit, fileScope, threadId} = useArtifacts();
  // Opening, revealing and the browser all hand the file to an app on the host's machine.
  const local = localApi();
  const scope = fileScope === undefined ? (threadId ?? 'default') : fileScope;
  const candidates = useMemo(
    () =>
      [primary, ...(extrasKey ? extrasKey.split('\0') : [])].filter(Boolean),
    [primary, extrasKey],
  );

  const lookupKey =
    scope === null || candidates.length === 0
      ? null
      : `${scope}\0${primary}\0${extrasKey}`;

  // Read the cache synchronously so switching back to a thread renders chips on the first paint without flashing
  // the raw full path first. Stale entries still render their cached match while revalidating quietly in the effect.
  const peek =
    scope === null || candidates.length === 0
      ? {found: null, fresh: true}
      : peekFileCandidates(scope, candidates);

  const [resolved, setResolved] = useState<{
    key: string;
    found: FoundFile | null;
  } | null>(null);

  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);

  const found = resolved?.key === lookupKey ? resolved.found : peek.found;

  useEffect(() => {
    if (scope === null || lookupKey === null || peek.fresh) return;
    const controller = new AbortController();

    void resolveFileCandidates(scope, candidates, findFilesBatch, {
      signal: controller.signal,
    }).then(hit => {
      if (controller.signal.aborted) return;
      setResolved(prev => {
        const current = prev?.key === lookupKey ? prev.found : peek.found;
        if (prev?.key === lookupKey && sameFoundFile(current, hit)) return prev;
        if (prev === null && sameFoundFile(peek.found, hit)) return prev;

        return {key: lookupKey, found: hit};
      });
    });

    return () => {
      controller.abort();
    };
  }, [scope, lookupKey, candidates, peek.fresh, peek.found]);

  if (!found) return <>{fallback}</>;

  const open = (action: 'reveal' | 'browser' | 'default') =>
    void local
      ?.openFile(found.target, action)
      .catch((err: Error) => console.error(err.message));

  const rawTrimmed = path.trim();
  const {name: rawName, loc} = splitFilePath(rawTrimmed);
  const line = parseLocationLine(rawTrimmed);
  const displayLabel = shortLabel ?? rawName;

  const isChip = variant === 'chip';
  const menuOpen = dropdownOpen || contextOpen;
  const triggerClass = cn(isChip ? CHIP_TRIGGER : INLINE_TRIGGER, className);

  const content = isChip ? (
    <FileLinkChip
      rawPath={rawTrimmed}
      found={found}
      label={displayLabel}
      loc={loc}
    />
  ) : (
    children
  );

  return (
    <DropdownMenu open={dropdownOpen} onOpenChange={setDropdownOpen}>
      {/*
        A span, not a <button>: Chromium lays a button out as an inline-block box, so a path longer than the rest of
        the line drops below the sentence as a centred block. A span wraps with the text around it; Base UI still gives
        it the button role, focus and Enter/Space.
      */}
      <ContextMenu open={contextOpen} onOpenChange={setContextOpen}>
        <Tooltip
          open={tooltipOpen && !menuOpen}
          onOpenChange={next => setTooltipOpen(menuOpen ? false : next)}
        >
          <TooltipTrigger
            render={
              <ContextMenuTrigger
                render={
                  <DropdownMenuTrigger
                    nativeButton={false}
                    render={<span className={triggerClass} />}
                  />
                }
              />
            }
          >
            {content}
          </TooltipTrigger>
          <FileLinkTooltip found={found} loc={loc} />
        </Tooltip>
        <ContextMenuContent className="w-auto min-w-52">
          <FileMenuBody
            found={found}
            line={line}
            openFile={openFile}
            canSplit={canSplit}
            local={local}
            onOpen={open}
            mode="context"
          />
        </ContextMenuContent>
      </ContextMenu>
      <DropdownMenuContent align="start" className="w-auto min-w-52">
        <FileMenuBody
          found={found}
          line={line}
          openFile={openFile}
          canSplit={canSplit}
          local={local}
          onOpen={open}
          mode="dropdown"
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
