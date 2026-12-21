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
  SendIcon,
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
  placeholder: string;
}

const CATEGORY_META: Record<FeedbackCategory, CategoryMeta> = {
  bug: {
    id: 'bug',
    label: 'Bug',
    icon: BugIcon,
    placeholder: 'What were you trying to do? What happened instead?',
  },
  idea: {
    id: 'idea',
    label: 'Idea',
    icon: LightbulbIcon,
    placeholder: 'What would you like to see? How would it help your workflow?',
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
          <DialogTitle>Send feedback</DialogTitle>
        </DialogHeader>

        <div
          role="tablist"
          aria-label="Feedback type"
          className="flex flex-wrap items-center gap-2"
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
                  'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 type-small font-medium transition-[background-color,border-color,color] duration-(--duration-fast)',
                  selected
                    ? 'border-cta/40 bg-cta/10 text-cta'
                    : 'border-hairline bg-surface text-muted-ink hover:border-line hover:text-ink',
                )}
              >
                <Icon size={14} />
                {item.label}
              </button>
            );
          })}
        </div>

        <Textarea
          id="feedback-message"
          aria-label="Feedback message"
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

        {category === 'bug' && onReportProblem && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-hairline-soft bg-surface-card px-3 py-2.5 type-caption text-muted-ink">
            <div>
              <div className="font-medium text-ink">
                Need to share thread diagnostics?
              </div>
              <div>Data is anonymized before exporting.</div>
            </div>
            <button
              type="button"
              onClick={() => {
                closeFeedback();
                onReportProblem();
              }}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-hairline bg-surface px-2.5 py-1 type-caption font-medium text-ink transition-colors hover:bg-floor-hover"
            >
              <LifeBuoyIcon size={12} />
              Export report…
            </button>
          </div>
        )}

        <div className="rounded-lg border border-hairline-soft bg-attention-soft/45 px-3 py-2 type-caption text-muted-ink">
          Sends your feedback along with app version and platform to n8n. Never
          prompts, code, or secrets.
        </div>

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
          <Button
            type="submit"
            size="sm"
            disabled={!trimmed || submitting}
            className="rounded-full bg-cta px-4 text-cta-ink hover:bg-cta/90 hover:text-cta-ink"
          >
            {submitting ? <SpinnerIcon size={13} /> : <SendIcon size={13} />}
            Send feedback
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
