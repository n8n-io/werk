import type {FlowItemView} from '@n8n-werk/protocol/host-api/flows';

export interface FlowDecisionState {
  view: FlowItemView | null;
  /** The evidence the person opened (or last reloaded) on. */
  openedOn: string | undefined;
  /** A newer view whose evidence replaced what the person was reading; held until they reload from the top. */
  pendingView: FlowItemView | null;
  reason: string;
  error: string | null;
  decided: string | null;
}

export const initialFlowDecisionState = (): FlowDecisionState => ({
  view: null,
  openedOn: undefined,
  pendingView: null,
  reason: '',
  error: null,
  decided: null,
});

/**
 * Applies a fresh item view without silently swapping replacement evidence under an open approval dialog.
 * Once the person has loaded evidence for an open request, any different evidence id is held in `pendingView`
 * and any reason typed for the previous evidence is cleared until they reload from the top.
 */
export function receiveFlowView(
  state: FlowDecisionState,
  next: FlowItemView,
): FlowDecisionState {
  const base =
    state.view && state.view.item.id !== next.item.id
      ? initialFlowDecisionState()
      : state;

  if (base.decided !== null || !next.item.request) {
    return {
      ...base,
      view: next,
      ...(!next.item.request && {openedOn: undefined, reason: ''}),
      pendingView: null,
    };
  }

  if (base.openedOn === undefined) {
    return {
      ...base,
      view: next,
      openedOn: next.evidence?.id,
      pendingView: null,
    };
  }

  if (next.evidence?.id !== base.openedOn) {
    return {
      ...base,
      pendingView: next,
      reason: '',
    };
  }

  return {...base, view: next, pendingView: null};
}

/** Switches the dialog to the held replacement evidence and clears any stale reason or error. */
export function reloadFlowEvidence(
  state: FlowDecisionState,
): FlowDecisionState {
  if (!state.pendingView) return state;

  return {
    view: state.pendingView,
    openedOn: state.pendingView.evidence?.id,
    pendingView: null,
    reason: '',
    error: null,
    decided: state.decided,
  };
}
