import type {Handlers} from '@n8n-werk/host';

import type {AppFind} from '../find';

type FindHandlers = Pick<
  Handlers,
  | 'findOpen'
  | 'findQuery'
  | 'findStep'
  | 'findClose'
  | 'findRefresh'
  | 'findEditorResult'
>;

/** Find in page: only on the computer showing the window. */
export function findHandlers(find: AppFind): FindHandlers {
  return {
    findOpen: (target, seed, editor) => find.show(target, seed, editor),
    findQuery: (query, matchCase) => find.search(query, matchCase),
    findStep: forward => find.step(forward),
    findClose: () => find.close(),
    findRefresh: () => find.refresh(),
    findEditorResult: (active, matches) => find.editorResult({active, matches}),
  };
}
