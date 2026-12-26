/**
 * Slice a paged list to its current limit, keeping any items that must always stay visible (e.g. pinned or active).
 * `fewer` is only true when collapsing back to the first page would actually hide at least one item.
 */
export function pageSlice<T>(
  items: readonly T[],
  limit: number,
  page: number,
  keep?: (item: T) => boolean,
): {firstPage: T[]; shown: T[]; more: number; fewer: boolean} {
  const within = (n: number): T[] => {
    if (items.length <= n) return [...items];
    if (keep) return items.filter((item, i) => i < n || keep(item));

    return items.slice(0, n);
  };

  const firstPage = within(page);
  const shown = limit > page ? within(limit) : firstPage;

  return {
    firstPage,
    shown,
    more: Math.min(page, items.length - shown.length),
    fewer: shown.length > firstPage.length,
  };
}
