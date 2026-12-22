import type {TodoItem} from '@n8n-werk/protocol/host-api/todos';

export type TodoDateView =
  | 'today'
  | 'tomorrow'
  | 'week'
  | 'last-week'
  | 'nodate';

const DAY_MS = 86_400_000;

function localIsoDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * DAY_MS);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');

  return `${y}-${m}-${day}`;
}

/** Parses YYYY-MM-DD or short dates like "Dec 19" into YYYY-MM-DD when possible. */
function normalizeDueIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return null;
  const d = new Date(parsed);
  if (d.getFullYear() < 2005) d.setFullYear(new Date().getFullYear());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');

  return `${y}-${m}-${day}`;
}

export function taskNeedsAttention(task: TodoItem): boolean {
  return (
    task.thread?.state === 'needs-input' ||
    task.thread?.state === 'review' ||
    task.thread?.state === 'failed'
  );
}

export function matchesDateView(task: TodoItem, view: TodoDateView): boolean {
  const today = localIsoDate(0);
  const tomorrow = localIsoDate(1);
  const nextWeek = localIsoDate(7);
  const prevWeek = localIsoDate(-7);
  const due = normalizeDueIso(task.remoteDue);
  const plannedIso =
    task.plannedFor &&
    task.plannedFor !== 'today' &&
    task.plannedFor !== 'tomorrow'
      ? normalizeDueIso(task.plannedFor)
      : null;

  switch (view) {
    case 'today':
      return (
        task.plannedFor === 'today' ||
        plannedIso === today ||
        (due !== null && due <= today) ||
        taskNeedsAttention(task)
      );
    case 'tomorrow':
      return (
        task.plannedFor === 'tomorrow' ||
        plannedIso === tomorrow ||
        due === tomorrow
      );
    case 'week':
      return (
        task.plannedFor === 'today' ||
        task.plannedFor === 'tomorrow' ||
        (plannedIso !== null &&
          plannedIso >= today &&
          plannedIso <= nextWeek) ||
        (due !== null && due >= today && due <= nextWeek) ||
        taskNeedsAttention(task)
      );

    case 'last-week': {
      const age = Date.now() - task.createdAt;
      if (age >= 7 * DAY_MS && age < 14 * DAY_MS) return true;

      return due !== null && due >= prevWeek && due < today;
    }

    case 'nodate':
      return !task.plannedFor && !task.remoteDue;
  }
}

export function formatRelativeUpdated(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;

  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}
