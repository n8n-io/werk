import {type ReactNode, useEffect, useRef, useState} from 'react';

import {Button} from '@/components/ui/button';
import {isSubmitEnter, useEnterSubmits} from '@/lib/send-key';

import {QuoteExcerpt} from './quote-excerpt';

/**
 * The box a comment is written in, the same wherever Loop takes comments: what it's about, quiet above, then the
 * text. Enter adds it (on touch it starts a new line), Shift+Enter starts a new line, Escape cancels. `footer` takes the place of the keys hint, for
 * a choice that goes with the comment.
 */
export function CommentEditor({
  quote,
  code,
  placeholder = 'Add a comment…',
  submitLabel = 'Add',
  secondaryAction,
  footer,
  onSave,
  onCancel,
}: {
  quote?: string;
  code?: {text: string};
  placeholder?: string;
  submitLabel?: string;
  /** Optional second submit action rendered next to submitLabel as the primary CTA (e.g. "Send to agent"). */
  secondaryAction?: {label: string; onSubmit: (text: string) => void};
  footer?: ReactNode;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const enterSubmits = useEnterSubmits();
  const area = useRef<HTMLTextAreaElement>(null);
  // Not autoFocus: the box can sit over a scrolled page, and focusing must not scroll it.
  useEffect(() => {
    area.current?.focus({preventScroll: true});
  }, []);

  const submit = () => {
    if (!text.trim()) return;
    onSave(text.trim());
    setText('');
  };

  const submitSecondary = () => {
    if (!secondaryAction || !text.trim()) return;
    secondaryAction.onSubmit(text.trim());
    setText('');
  };

  return (
    <>
      {(quote || code) && <QuoteExcerpt quote={quote ?? ''} code={code} />}
      <textarea
        ref={area}
        dir="auto"
        value={text}
        rows={2}
        aria-label={placeholder}
        placeholder={placeholder}
        className="block min-h-[44px] w-full resize-none bg-transparent text-ink outline-none placeholder:text-muted-soft [field-sizing:content]"
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          // Keys typed here are for the box, not for shortcuts of what it sits on.
          e.stopPropagation();

          if (isSubmitEnter(e)) {
            e.preventDefault();
            submit();
          }

          if (e.key === 'Escape') onCancel();
        }}
      />
      <div className="flex items-center gap-1.5">
        {footer ?? (
          <span className="type-caption text-muted-soft">
            {enterSubmits && '↵ to add · Esc to cancel'}
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto rounded-full text-muted-ink"
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          variant={secondaryAction ? 'outline' : 'default'}
          size="sm"
          className="rounded-full px-3"
          disabled={!text.trim()}
          onClick={submit}
        >
          {submitLabel}
        </Button>
        {secondaryAction && (
          <Button
            size="sm"
            className="rounded-full px-3.5"
            disabled={!text.trim()}
            onClick={submitSecondary}
          >
            {secondaryAction.label}
          </Button>
        )}
      </div>
    </>
  );
}
