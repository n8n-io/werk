import type {GoalUpdate} from '@n8n-werk/protocol';
import {CircleCheckIcon, PauseIcon, TargetIcon} from 'lucide-react';
import {useState} from 'react';

import {cn} from '@/lib/utils';

import {goalLine} from './goal-text';

/** What happened to the thread's goal, as a quiet line like a routine's; how it ended is said in full. */
export function GoalLine({update}: {update: GoalUpdate}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const met = update.change === 'met';
  const ended = met || update.change === 'impossible';
  const {title, detail} = goalLine(update);
  const shown = Boolean(detail) && (ended || open);
  const Icon = met
    ? CircleCheckIcon
    : update.change === 'paused'
      ? PauseIcon
      : TargetIcon;

  const line = (
    <>
      <Icon size={13} className={cn('shrink-0', met && 'text-success-ink')} />
      <span className={cn('min-w-0 truncate', ended && 'font-medium text-ink')}>
        {title}
      </span>
    </>
  );

  return (
    <div className="my-1 flex flex-col gap-1 type-small text-muted-soft">
      <div className="flex items-center gap-2">
        {detail && !ended ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(o => !o)}
            className="flex min-w-0 cursor-pointer items-center gap-2 text-left hover:text-ink"
          >
            {line}
          </button>
        ) : (
          <div className="flex min-w-0 items-center gap-2">{line}</div>
        )}
        <span className="h-px min-w-4 flex-1 border-t border-hairline" />
      </div>
      {shown && (
        <p className="pl-[21px] break-words whitespace-pre-wrap text-muted-ink">
          {detail}
        </p>
      )}
    </div>
  );
}
