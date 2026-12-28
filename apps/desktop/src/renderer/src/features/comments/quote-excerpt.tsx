import {cn} from '@/lib/utils';

/** The quoted text, quiet, behind a rule; code in mono. Shared by the comment box, the tray and the sent card. */
export function QuoteExcerpt({
  quote,
  code,
  clamp = true,
}: {
  quote: string;
  code?: {text: string};
  /** Two lines at most, as in the tray. */
  clamp?: boolean;
}) {
  return (
    <p
      dir={code ? 'ltr' : 'auto'}
      className={cn(
        'border-s-2 border-hairline ps-2.5 whitespace-pre-wrap wrap-break-word text-muted-ink',
        code ? 'font-mono text-[12px] leading-[1.5]' : 'type-small',
        clamp && 'line-clamp-2',
      )}
    >
      {code ? code.text : quote}
    </p>
  );
}
