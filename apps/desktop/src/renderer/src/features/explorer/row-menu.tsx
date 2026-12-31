import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {type Edge, SplitContextSubmenu} from '@/features/panes';

/** A tree row's right-click menu: open or split, new entries beside it, copy its path, reveal it, and (for an item) rename or delete it. */
export function RowMenuContent({
  canReveal,
  onOpen,
  onOpenAsText,
  onSplit,
  onNewFile,
  onNewFolder,
  onCopyPath,
  onCopyRelativePath,
  onReveal,
  onRename,
  onDuplicate,
  onDelete,
}: {
  canReveal: boolean;
  onOpen?: () => void;
  onOpenAsText?: () => void;
  onSplit?: (edge: Edge) => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  onCopyPath?: () => void;
  onCopyRelativePath?: () => void;
  onReveal?: () => void;
  onRename?: () => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
}) {
  const hasOpenActions = Boolean(onOpen) || Boolean(onSplit);
  const hasPathActions =
    Boolean(onCopyPath) ||
    Boolean(onCopyRelativePath) ||
    (canReveal && Boolean(onReveal));

  const hasEditActions =
    Boolean(onRename) || Boolean(onDuplicate) || Boolean(onDelete);

  return (
    <>
      {hasOpenActions && (
        <>
          {onOpen && <DropdownMenuItem onClick={onOpen}>Open</DropdownMenuItem>}
          {onOpenAsText && (
            <DropdownMenuItem onClick={onOpenAsText}>
              Open as Text
            </DropdownMenuItem>
          )}
          {onSplit && <SplitContextSubmenu onSplit={onSplit} />}
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem onClick={onNewFile}>New File</DropdownMenuItem>
      <DropdownMenuItem onClick={onNewFolder}>New Folder</DropdownMenuItem>
      {hasPathActions && (
        <>
          <DropdownMenuSeparator />
          {onCopyPath && (
            <DropdownMenuItem onClick={onCopyPath}>Copy Path</DropdownMenuItem>
          )}
          {onCopyRelativePath && (
            <DropdownMenuItem onClick={onCopyRelativePath}>
              Copy Relative Path
            </DropdownMenuItem>
          )}
          {canReveal && onReveal && (
            <DropdownMenuItem onClick={onReveal}>
              Reveal in Finder
            </DropdownMenuItem>
          )}
        </>
      )}
      {hasEditActions && (
        <>
          <DropdownMenuSeparator />
          {onRename && (
            <DropdownMenuItem onClick={onRename}>Rename</DropdownMenuItem>
          )}
          {onDuplicate && (
            <DropdownMenuItem onClick={onDuplicate}>Duplicate</DropdownMenuItem>
          )}
          {onDelete && (
            <DropdownMenuItem variant="destructive" onClick={onDelete}>
              Delete
            </DropdownMenuItem>
          )}
        </>
      )}
    </>
  );
}
