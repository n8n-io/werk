import type {AppProposal} from '@n8n-werk/protocol';
import {z} from 'zod';

import {errorMessage} from '../../../shared/errors.ts';
import {appActionTool} from '../tools/action-tool.ts';
import {fail, ok} from '../tools/define-tool.ts';

type Proposal = Extract<AppProposal, {domain: 'worktree'}>;

/** What a move would be, worked out by the host before the user is asked. */
export type WorktreePlan = Omit<Proposal, 'domain' | 'carry' | 'reason'>;

/** Where the host keeps worktrees; the tool reads and moves the thread only through it. */
export interface WorktreeHost {
  /** Where this thread works, its branch, and the project's other places, as text for the agent. */
  show(): Promise<string>;
  /** The move a call would make; throws, saying why, when it can't be made. */
  plan(
    input:
      | {action: 'create'; branch?: string; from?: string; existing?: boolean}
      | {action: 'switch'; to: string},
  ): Promise<WorktreePlan>;
  /** Makes the move the user approved and moves this thread, mid-turn; returns what the agent should know after. */
  apply(proposal: Proposal): Promise<string>;
}

const Input = z.object({
  action: z.enum(['show', 'create', 'switch']),
  branch: z
    .string()
    .optional()
    .describe(
      "create: the new branch's name. Pick one from what you know, e.g. a ticket id and a few words: 'riqwan/ast-1974-fix-login'. With existing, a branch that already exists.",
    ),
  from: z
    .string()
    .optional()
    .describe(
      'create: the branch to start from; the current branch when absent.',
    ),
  existing: z
    .boolean()
    .optional()
    .describe(
      'create: open branch as it is (local or remote) instead of cutting a new one.',
    ),
  to: z
    .string()
    .optional()
    .describe(
      "switch: a worktree by name or branch, or 'main' for the main checkout.",
    ),
  reason: z
    .string()
    .max(500)
    .optional()
    .describe(
      "create, switch: one sentence for the user on why, e.g. 'To work on AST-1974 without touching your checkout.'",
    ),
});

const DESCRIPTION = `Moves this thread into a git worktree, so its work happens on its own branch in its own folder and the user's checkout stays as it is. Never run git worktree add yourself: the app doesn't know about worktrees made that way, and the sandbox blocks them.
- show: where this thread works now, its branch, and the project's worktrees. Runs right away.
- create: makes a worktree on a new branch (or an existing one with existing) and moves this thread into it.
- switch: moves this thread to another worktree, or back to the main checkout with to: 'main'.
create and switch are shown to the user as a card, unless they chose to allow moves without asking; you get the outcome once they answer. If there are uncommitted changes, the card always asks the user whether to bring them; don't decide that for them.
After a move, every path and command in this thread is in the new folder, right away and in later turns. Paths you used before the move into the old folder are refused; use the new ones the result gives.`;

export interface WorktreeToolOptions {
  /** Whether the user lets moves run without a card. Moves that would leave uncommitted changes behind always ask. */
  autoApprove?: () => boolean;
}

export function worktreeAppTool(
  host: WorktreeHost,
  opts: WorktreeToolOptions = {},
) {
  return appActionTool({
    domain: 'worktree',
    needs: {switch: [{field: 'to', as: "to: a worktree, or 'main'"}]},
    description: DESCRIPTION,
    schema: Input,
    autoApprove: p => p.changes.length === 0 && Boolean(opts.autoApprove?.()),
    async propose(input) {
      if (input.action === 'show') return null;
      if (input.existing && !input.branch)
        throw new Error('existing needs the branch to open.');
      const plan = await host.plan(
        input.action === 'create'
          ? {
              action: 'create',
              ...(input.branch && {branch: input.branch}),
              ...(input.from && {from: input.from}),
              ...(input.existing && {existing: true}),
            }
          : {action: 'switch', to: input.to!},
      );

      return {
        domain: 'worktree',
        ...plan,
        // Never carried unless the user ticks it on the card.
        carry: false,
        ...(input.reason && {reason: input.reason}),
      };
    },
    revise(proposed, revised) {
      // The user may only choose whether to bring the changes along, and rename a new branch.
      const branch =
        proposed.action === 'create' && !proposed.existing
          ? revised.branch.trim() || proposed.branch
          : proposed.branch;

      return {
        ...proposed,
        branch,
        carry: proposed.changes.length > 0 && revised.carry,
      };
    },
    async run(input, approved) {
      if (!approved) return ok(await host.show(), 'Checked worktrees');

      try {
        const text = await host.apply(approved.proposal);
        const p = approved.proposal;
        const renamed =
          approved.edited && p.branch !== input.branch && input.branch
            ? ` The user named the branch ${p.branch}.`
            : '';

        return ok(
          `${text}${renamed}`,
          p.action === 'create'
            ? `Moved to a worktree on ${p.branch}`
            : `Moved to ${p.to}`,
        );
      } catch (err) {
        return fail(errorMessage(err));
      }
    },
  });
}
