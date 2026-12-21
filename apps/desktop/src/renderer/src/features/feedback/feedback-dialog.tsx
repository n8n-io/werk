import {
  type FeedbackCategory,
  type FeedbackReceipt,
  MAX_FEEDBACK_CHARS,
} from '@n8n-werk/protocol/host-api/feedback';
import {
  BugIcon,
  CheckCircle2Icon,
  CircleAlertIcon,
  ExternalLinkIcon,
  LifeBuoyIcon,
  LightbulbIcon,
} from 'lucide-react';
import {useRef, useState} from 'react';

import {SpinnerIcon} from '@/components/icons';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';
import {isShortcut, shortcutHint} from '@/lib/shortcuts';
import {cn} from '@/lib/utils';

import {closeFeedback, useFeedbackDialog} from './feedback-store';

interface CategoryMeta {
  id: FeedbackCategory;
  label: string;
  icon: typeof BugIcon;
  title: string;
  description: string;
  prompt: string;
  placeholder: string;
  submitLabel: string;
}

const CATEGORY_META: Record<FeedbackCategory, CategoryMeta> = {
  bug: {
    id: 'bug',
    label: 'Report a bug',
    icon: BugIcon,
    title: 'Report a bug',
    description:
      'Tell us what went wrong. Your app version and platform are included automatically—never prompts, code, or secrets.',
    prompt: 'What went wrong?',
    placeholder:
      'Describe what happened, what you expected, and how to reproduce it…',
    submitLabel: 'Send bug report',
  },
  idea: {
    id: 'idea',
    label: 'Suggest an idea',
    icon: LightbulbIcon,
    title: 'Suggest an idea',
    description:
      'Share a feature request or workflow improvement. Your app version and platform are included automatically.',
    prompt: 'What would you like to see?',
    placeholder: 'Describe your idea and how it would help your workflow…',
    submitLabel: 'Send idea',
  },
};

const CATEGORIES: readonly CategoryMeta[] = [
  CATEGORY_META.bug,
  CATEGORY_META.idea,
];

/** Global dialog for reporting a bug or suggesting an idea via the configured n8n feedback webhook. */
export function FeedbackDialog({
  onReportProblem,
}: {
  /** Optional shortcut to the thread-scoped diagnostic export when a local thread is open. */
  onReportProblem?: () => void;
}) {
  const {open, category, nonce} = useFeedbackDialog();

  return (
    <Dialog open={open} onOpenChange={next => !next && closeFeedback()}>
      {open && (
        <FeedbackForm
          key={nonce}
          nonce={nonce}
          initialCategory={category}
          onReportProblem={onReportProblem}
        />
      )}
    </Dialog>
  );
}

function FeedbackForm({
  nonce,
  initialCategory,
  onReportProblem,
}: {
  nonce: number;
  initialCategory: FeedbackCategory;
  onReportProblem?: () => void;
}) {
  const [category, setCategory] = useState<FeedbackCategory>(initialCategory);
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<FeedbackReceipt | null>(null);
  // Keep one submissionId across retries of the same draft so the webhook can deduplicate.
  const submissionIdRef = useRef<string | null>(null);

  const meta = CATEGORY_META[category];
  const trimmed = text.trim();

  const updateCategory = (next: FeedbackCategory) => {
    if (next === category) return;
    setCategory(next);
    setError(null);
    submissionIdRef.current = null;
  };

  const updateText = (next: string) => {
    setText(next);
    if (error) setError(null);
    submissionIdRef.current = null;
  };

  const submit = async () => {
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setError(null);

    if (!submissionIdRef.current) {
      submissionIdRef.current = crypto.randomUUID();
    }

    try {
      const result = await host.submitFeedback({
        category,
        feedback: trimmed,
        submissionId: submissionIdRef.current,
      });

      if (result.status === 'submitted' || result.status === 'partial') {
        if (result.issueUrl) {
          setReceipt(result);
        } else {
          notify(
            category === 'bug'
              ? 'Bug report sent — thank you!'
              : 'Idea sent — thank you!',
          );

          closeFeedback(nonce);
        }

        return;
      }

      if (result.status === 'rejected') {
        setError(
          result.message ??
            'The feedback service rejected this submission. Please try again.',
        );

        return;
      }

      setError(
        result.message ??
          "Couldn't reach the feedback service. Check your connection and try again.",
      );
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (receipt) {
    return (
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CheckCircle2Icon className="size-4 text-[#2f7346] dark:text-[#3c8f55]" />
            {category === 'bug' ? 'Bug report sent' : 'Idea sent'}
          </DialogTitle>
          <DialogDescription>
            {receipt.message ??
              'Thanks for the feedback — it has been logged for the team.'}
          </DialogDescription>
        </DialogHeader>

        {receipt.issueUrl && (
          <a
            href={receipt.issueUrl}
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-between gap-2 rounded-(--radius-control) border border-hairline-soft bg-surface-card px-3 py-2 type-small text-ink transition-colors hover:bg-floor-hover"
          >
            <span className="truncate font-medium">{receipt.issueUrl}</span>
            <ExternalLinkIcon className="size-3.5 shrink-0 text-muted-ink" />
          </a>
        )}

        <DialogFooter>
          <Button size="sm" onClick={() => closeFeedback()}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    );
  }

  return (
    <DialogContent className="sm:max-w-lg">
      <form
        className="contents"
        onSubmit={e => {
          e.preventDefault();
          void submit();
        }}
      >
        <DialogHeader>
          <DialogTitle>{meta.title}</DialogTitle>
          <DialogDescription>{meta.description}</DialogDescription>
        </DialogHeader>

        <div
          role="tablist"
          aria-label="Feedback type"
          className="grid grid-cols-2 gap-1 rounded-(--radius-control) border border-hairline-soft bg-floor p-1"
        >
          {CATEGORIES.map(item => {
            const selected = item.id === category;
            const Icon = item.icon;

            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => updateCategory(item.id)}
                className={cn(
                  'flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-[6px] type-small font-medium transition-[background-color,color,box-shadow] duration-(--duration-fast)',
                  selected
                    ? 'bg-surface text-ink shadow-(--shadow-card-edge)'
                    : 'text-muted-ink hover:text-ink',
                )}
              >
                <Icon size={13} />
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="grid gap-1.5">
          <Label
            htmlFor="feedback-message"
            className="type-caption font-medium text-muted-ink"
          >
            {meta.prompt}
          </Label>
          <Textarea
            id="feedback-message"
            rows={5}
            autoFocus
            maxLength={MAX_FEEDBACK_CHARS}
            placeholder={meta.placeholder}
            value={text}
            onChange={e => updateText(e.target.value)}
            onKeyDown={e => {
              if (isShortcut('submit-field', e)) {
                e.preventDefault();
                void submit();
              }
            }}
          />
        </div>

        {category === 'bug' && onReportProblem && (
          <div className="flex items-center justify-between gap-2 rounded-(--radius-control) border border-hairline-soft bg-surface-card px-2.5 py-2 type-caption text-muted-ink">
            <span>Need to share full thread logs instead?</span>
            <button
              type="button"
              onClick={() => {
                closeFeedback();
                onReportProblem();
              }}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-ink hover:underline"
            >
              <LifeBuoyIcon size={12} />
              Export problem report…
            </button>
          </div>
        )}

        {error && (
          <Alert variant="destructive">
            <CircleAlertIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <DialogFooter
          keys={[
            [shortcutHint('submit-field', '↵') ?? '↵', 'Send'],
            ['esc', 'Cancel'],
          ]}
        >
          <Button variant="ghost" size="sm" onClick={() => closeFeedback()}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!trimmed || submitting}>
            {submitting && <SpinnerIcon size={13} />}
            {meta.submitLabel}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
