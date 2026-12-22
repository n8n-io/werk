import type {Project, Worktree} from '@n8n-werk/protocol/host-api/types';
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useRef,
  useState,
} from 'react';
import {createPortal, flushSync} from 'react-dom';

import {assignWorktree, defaultGroup} from '@/features/workspace-groups/state';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {dismissNotice, showNotice} from '@/lib/notify';

import {ProjectDrag} from './project-drag';

interface Drag {
  tree: Worktree;
  from: string;
  x: number;
  y: number;
  pointer: number;
}

export function ProjectDropZone({
  project,
  onReveal,
  children,
}: {
  project: Project;
  onReveal: (id: string) => void;
  children: ReactNode;
}) {
  const start = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const multiple = project.groups?.some(g => g.id !== 'default');

  const target = (e: ReactPointerEvent) => {
    const hit = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>('[data-project-group]');

    return hit && root.current?.contains(hit)
      ? hit.dataset.projectGroup
      : undefined;
  };

  function begin(e: ReactPointerEvent, tree: Worktree, from: string) {
    if (e.button !== 0 || !e.isPrimary || e.pointerType === 'touch') return;
    start.current = {
      tree,
      from,
      x: e.clientX,
      y: e.clientY,
      pointer: e.pointerId,
    };
  }

  function reset() {
    start.current = null;
    setDrag(null);
    setOver(undefined);
  }

  function move(e: ReactPointerEvent<HTMLDivElement>) {
    const initial = start.current;
    if (!initial || initial.pointer !== e.pointerId || !(e.buttons & 1)) return;

    if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
      if (Math.hypot(e.clientX - initial.x, e.clientY - initial.y) < 5) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.focus({preventScroll: true});
      // Commit the temporary fold before hit-testing, even for a fast drag.
      flushSync(() => setDrag(initial));
    }

    const nav = e.currentTarget.closest('nav');

    if (nav) {
      const bounds = nav.getBoundingClientRect();
      if (e.clientY < bounds.top + 28) nav.scrollTop -= 16;
      else if (e.clientY > bounds.bottom - 28) nav.scrollTop += 16;
    }

    setDrag({...initial, x: e.clientX, y: e.clientY});
    setOver(target(e));
  }

  async function drop({tree, from}: Drag, id: string) {
    const dest =
      id === 'default' ? defaultGroup : project.groups?.find(g => g.id === id);

    if (!dest || id === from) return;

    try {
      await assignWorktree(project.id, id, tree.id);
      onReveal(id);
      const notice = showNotice({
        id: 'project-move:' + tree.id,
        tone: 'done',
        title: 'Moved to ' + dest.name,
        actions: [
          {
            label: 'Undo',
            onClick: () => {
              dismissNotice(notice);
              void assignWorktree(project.id, from, tree.id)
                .then(() => onReveal(from))
                .catch(report);
            },
          },
        ],
      });
    } catch (error) {
      report(error);
    }
  }

  const destination =
    over === 'default'
      ? defaultGroup
      : project.groups?.find(g => g.id === over);

  return (
    <ProjectDrag.Provider value={multiple ? begin : null}>
      <div
        ref={root}
        tabIndex={-1}
        className={
          drag
            ? 'cursor-grabbing select-none [&_[data-project-contents]]:hidden outline-none'
            : 'outline-none'
        }
        onPointerMove={move}
        onPointerUp={e => {
          const initial = start.current;
          if (!initial || initial.pointer !== e.pointerId) return;

          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            const id = target(e);
            if (id) void drop(initial, id);
          }

          reset();
        }}
        onLostPointerCapture={reset}
        onPointerCancel={reset}
        onPointerLeave={() => {
          if (!drag) start.current = null;
        }}
        onBlur={e => {
          if (e.target === e.currentTarget) reset();
        }}
        onKeyDown={e => {
          if (e.key === 'Escape') reset();
        }}
      >
        {children}
        {drag &&
          createPortal(
            <div
              className="pointer-events-none fixed z-[100] rounded-md border border-hairline-soft bg-canvas px-2 py-1 type-small text-ink shadow-lg"
              style={{left: drag.x + 14, top: drag.y + 12}}
            >
              {destination && destination.id !== drag.from
                ? 'Move to ' + destination.name
                : drag.tree.name}
            </div>,
            document.body,
          )}
      </div>
    </ProjectDrag.Provider>
  );
}

function report(error: unknown) {
  showNotice({tone: 'error', title: ipcErrorMessage(error)});
}
