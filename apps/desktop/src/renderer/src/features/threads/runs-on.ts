import type {AppProposal} from '@n8n-werk/protocol';

type ThreadProposal = Extract<AppProposal, {domain: 'thread'}>;

/**
 * The model a new thread runs on, with its effort and context window, e.g. "Claude Opus 5.5 · High · 200K"; undefined
 * for messages and updates, and for start proposals from builds before they named a model.
 */
export function runsOn(p: ThreadProposal): string | undefined {
  // Start proposals usually come without an action; only message and update ones set it.
  if ((p.action && p.action !== 'start') || !p.modelId) return undefined;
  const effort =
    p.effort && p.effort.charAt(0).toUpperCase() + p.effort.slice(1);

  const window =
    p.contextLimit &&
    (p.contextLimit >= 1_000_000
      ? `${+(p.contextLimit / 1_000_000).toFixed(1)}M`
      : `${Math.round(p.contextLimit / 1000)}K`);

  return [p.modelName ?? p.modelId, effort, window].filter(Boolean).join(' · ');
}
