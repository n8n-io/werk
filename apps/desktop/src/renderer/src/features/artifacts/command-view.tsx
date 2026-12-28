import {XIcon} from 'lucide-react';
import {useEffect, useRef} from 'react';

import {SpinnerIcon} from '@/components/icons';
import {CommandTerminal} from '@/features/terminal';
import {useCommandDetail} from '@/features/transcript/tool-detail';
import {focusPaneElement} from '@/lib/focus';
import {host} from '@/lib/host';

import {ArtifactIcon, IconButton, KindTag} from './parts';
import type {CommandTab} from './use-command-tabs';

/** The run_command call a command tab shows, as the transcript has it now. */
export interface CommandCall {
  command: string;
  cwd?: string;
  output: string;
  /** How many characters streamed in all while it runs, so the terminal writes only what's new. */
  streamed?: number;
  status: 'running' | 'ok' | 'error';
  /** Set while it runs in the background, so it can be stopped from here. */
  jobId?: string;
  /** Thread owning the call, used to lazily hydrate omitted output on tab open. */
  threadId?: string;
  detailsOmitted?: boolean;
  detailSeqs?: number[];
}

/**
 * A command's output full size in its own tab, laid out like every artifact: the header names it, and the same
 * view-only terminal as the transcript's row fills the page, following the output while the command runs.
 */
export function CommandView({
  tab,
  call,
  active,
  focused,
  onBack,
  onClose,
}: {
  tab: CommandTab;
  /** Absent when the call is no longer in the thread's transcript. */
  call: CommandCall | undefined;
  active: boolean;
  /** It has the keyboard too. */
  focused: boolean;
  /** Brings the conversation to the front, leaving the tab open. */
  onBack: () => void;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused && !root.current?.contains(document.activeElement))
      focusPaneElement(root.current);
  }, [focused]);

  const hydrated = useCommandDetail(
    call?.threadId,
    tab.callId,
    call?.detailSeqs,
    Boolean(active && call?.detailsOmitted),
  );

  const resolvedOutput = hydrated?.output ?? call?.output ?? '';

  return (
    <div
      ref={root}
      tabIndex={-1}
      role="tabpanel"
      aria-label={tab.title}
      onKeyDown={e => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        onBack();
      }}
      className="absolute inset-0 flex flex-col bg-surface-soft outline-none"
    >
      <div className="flex items-center gap-3 px-4 py-2">
        <ArtifactIcon kind="command" className="text-muted-ink" />
        <span
          className="min-w-0 truncate font-mono type-small font-medium text-ink"
          title={call?.command ?? tab.title}
        >
          {tab.title}
        </span>
        <KindTag kind="command" />
        {call?.cwd && (
          <span className="shrink-0 font-mono type-caption text-muted-soft">
            {call.cwd}
          </span>
        )}
        <span className="flex-1" />
        {call?.status === 'running' && (
          <span className="inline-flex shrink-0 items-center gap-1.5 type-caption text-muted-soft">
            <SpinnerIcon size={12} />
            Running
          </span>
        )}
        {call?.jobId && (
          <button
            type="button"
            onClick={() =>
              void host.send({type: 'job.stop', jobId: call.jobId!})
            }
            className="shrink-0 cursor-pointer rounded-(--radius-sm) border border-hairline px-2 py-0.5 type-caption text-muted-ink transition-colors hover:border-danger hover:text-danger"
          >
            Stop
          </button>
        )}
        <IconButton label="Close tab" onClick={onClose} className="size-7">
          <XIcon size={15} />
        </IconButton>
      </div>
      <div className="relative min-h-0 flex-1 px-4 pb-4">
        {call ? (
          // Only mounted while in front: the terminal sizes itself to the area, which a hidden tab doesn't have.
          active && (
            <CommandTerminal
              command={call.command}
              cwd={call.cwd}
              output={resolvedOutput}
              streamed={call.streamed}
              running={call.status === 'running'}
              failed={call.status === 'error'}
              fill
            />
          )
        ) : (
          <div className="flex size-full items-center justify-center text-center type-small text-muted-ink">
            This command's output is no longer in the thread.
          </div>
        )}
      </div>
    </div>
  );
}
