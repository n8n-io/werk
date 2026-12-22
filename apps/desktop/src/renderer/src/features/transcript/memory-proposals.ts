import type {Grouped} from './group-items';

/**
 * The memory proposals a turn's tool calls made, in order and once each, wherever the calls ended up: in the
 * running turn's activity or folded into a finished turn's work.
 */
export function memoryProposalsIn(items: readonly Grouped[]): string[] {
  const ids: string[] = [];

  const visit = (rows: readonly Grouped[]) => {
    for (const row of rows) {
      if (row.kind === 'worked') visit(row.items);
      else if (row.kind === 'activity')
        for (const item of row.items)
          if (
            item.kind === 'tool' &&
            item.memoryProposal &&
            !ids.includes(item.memoryProposal.id)
          )
            ids.push(item.memoryProposal.id);
    }
  };

  visit(items);

  return ids;
}
