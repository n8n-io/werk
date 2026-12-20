import {TextSelection} from '@tiptap/pm/state';
import type {Editor} from '@tiptap/react';
import {useEffect, useState} from 'react';

import {cn} from '@/lib/utils';

interface HeadingItem {
  pos: number;
  level: number;
  text: string;
}

function extractHeadings(editor: Editor): HeadingItem[] {
  const out: HeadingItem[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      out.push({
        pos,
        level: Number(node.attrs.level ?? 1),
        text: node.textContent.trim() || 'Untitled',
      });
    }
  });

  return out;
}

export function OutlineMinimap({editor}: {editor: Editor}) {
  const [headings, setHeadings] = useState<HeadingItem[]>(() =>
    extractHeadings(editor),
  );

  const [open, setOpen] = useState(false);
  const [activePos, setActivePos] = useState<number | null>(null);

  useEffect(() => {
    const sync = () => {
      setHeadings(extractHeadings(editor));
      const curPos = editor.state.selection.from;
      let latest: number | null = null;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'heading' && pos <= curPos) {
          latest = pos;
        }
      });

      setActivePos(latest);
    };

    sync();
    editor.on('update', sync);
    editor.on('selectionUpdate', sync);

    return () => {
      editor.off('update', sync);
      editor.off('selectionUpdate', sync);
    };
  }, [editor]);

  if (headings.length < 2) return null;

  const jumpTo = (pos: number) => {
    const target = Math.min(pos + 1, editor.state.doc.content.size);
    const tr = editor.state.tr.setSelection(
      TextSelection.create(editor.state.doc, target),
    );

    editor.view.dispatch(tr.scrollIntoView());
    editor.commands.focus();
    const dom = editor.view.nodeDOM(pos);

    if (dom instanceof HTMLElement) {
      dom.scrollIntoView({behavior: 'smooth', block: 'center'});
    }
  };

  return (
    <div
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      className="pointer-events-auto sticky top-6 float-right mr-3 z-20"
    >
      {!open ? (
        <div
          aria-label="Document outline"
          className="flex flex-col items-end gap-1.5 rounded-[8px] px-2 py-2 opacity-60 transition-opacity hover:opacity-100"
        >
          {headings.map(h => (
            <div
              key={h.pos}
              className={cn(
                'h-[2px] rounded-full transition-colors',
                h.pos === activePos ? 'bg-ink' : 'bg-muted-ink/70',
                h.level === 1 ? 'w-5' : h.level === 2 ? 'w-3.5' : 'w-2',
              )}
            />
          ))}
        </div>
      ) : (
        <div className="w-56 rounded-[10px] border border-hairline bg-surface-card/95 p-2 shadow-(--shadow-md) backdrop-blur-sm">
          <div className="px-2 pb-1 text-[11px] font-medium text-muted-soft">
            On this page
          </div>
          <div className="max-h-80 space-y-0.5 overflow-y-auto">
            {headings.map(h => (
              <button
                key={h.pos}
                type="button"
                onClick={() => jumpTo(h.pos)}
                className={cn(
                  'block w-full cursor-pointer truncate rounded-[5px] px-2 py-1 text-left type-caption transition-colors hover:bg-floor-hover hover:text-ink',
                  h.pos === activePos
                    ? 'font-medium text-ink'
                    : 'text-muted-ink',
                  h.level === 1 && 'font-medium',
                  h.level === 2 && 'pl-3',
                  h.level >= 3 && 'pl-5 text-[11px]',
                )}
              >
                {h.text}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
