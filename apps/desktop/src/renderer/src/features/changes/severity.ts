import type {FindingSeverity} from '@n8n-werk/protocol/host-api/review';

/** How an agent review's finding looks, by how much it matters. */
export const SEVERITY: Record<
  FindingSeverity,
  {label: string; dot: string; pill: string}
> = {
  must: {
    label: 'Must fix',
    dot: 'bg-error-ink',
    pill: 'bg-error-soft text-error-ink',
  },
  should: {
    label: 'Should fix',
    dot: 'bg-warning-ink',
    pill: 'bg-warning-soft text-warning-ink',
  },
  nit: {
    label: 'Nit',
    dot: 'bg-muted-soft',
    pill: 'border border-hairline text-muted-ink',
  },
  good: {
    label: 'Looks good',
    dot: 'bg-success-ink',
    pill: 'bg-success-soft text-success-ink',
  },
};
