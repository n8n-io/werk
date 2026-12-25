# RFC: Agent orchestration and progressive delegation in n8n Werk

- **Status:** Draft for discussion · 25 December 2026 · steps 1 and 2 of the delivery plan are built, behind an opt-in
- **First surface:** Desktop Board, opt-in per project, one local host
- **Decision requested:** Build a versioned flow engine in the host and test it at one existing human decision before delegating any new action.

A user should be able to hand over an outcome without handing over every decision. Start with a process they can inspect, let them see how an agent would have decided, and give them control over which decisions to delegate. They can take any of them back.

**The flow describes how work gets done. A policy says who may decide. A work item records what actually happened.** Changing who decides should not require rebuilding the flow.

## Start with one moment: “Is this ready for a PR?”

Today, the default Board pauses after Proof, before Prepare PR. Keep that pause. For an opted-in item, show the person the change, acceptance criteria, evidence and unresolved findings. Ask the same question they already own.

> **Calendar export drops events across midnight** · Proof, attempt 2
>
> The original failure now passes. The UTC export also passes. The timezone regression check could not run.
>
> **What changed since your last review:** the date boundary now uses the calendar timezone.
>
> **Decide:** Continue to Prepare PR · Send back to Build · Request more evidence

In the background, an independent evaluator sees the same frozen evidence, without the person's answer. It records a recommendation but cannot move the card, contact the worker or publish anything. Reveal the comparison only once the person has decided. Never make them wait for it.

Suppose the person and the evaluator both request more evidence. After similar cases accumulate, Werk could propose **one** change: “When a required check has no result, request that evidence once before asking me.” Show the affected cases and counterexamples. The person can enable that rule, keep watching or dismiss it. None of those choices authorizes publishing a PR.

This is the first useful product, even if the user never delegates another decision.

## Why a flow, not a manager bot?

A manager bot can investigate an exception. It should not have to remember whether a review is mandatory, which revision a person approved, or whether a retry already opened a PR. Those are host responsibilities. A predefined flow makes the same process repeatable across agents, models and restarts.

The Imprint setup that motivated this proposal illustrates three requirements:

- **Delegate a decision selectively.** The Werk line evolved from human triage after Check to an independent Decide step. Routine reports can proceed or be dismissed; ambiguity still reaches a person. Switching the evaluator did not require redesigning the process.
- **Distinguish approval from escalation.** In [Werk #220](https://github.com/n8n-io/werk/pull/220), human review received both a normal handoff and a later request to resolve a review that was no longer converging. A column name alone cannot explain what the user needs to do.
- **Distinguish skipped from passed.** In [Nod #2524](https://github.com/n8n-io/nod/pull/2524), a second reviewer sent the change back twice and was skipped on the final round. The timeline must preserve all three outcomes, not report three approvals.

These are design examples, not evidence that a particular gate is safe to remove. Werk should run without an Imprint account or service dependency.

## The experience

**Start from a thread or the Board.** Choose a project flow, review the objective, acceptance criteria, expected human decisions and limits, then start. Keep the existing thread and worktree when possible. One card represents the entire piece of work, not every conversation it produces.

**Follow the work.** The card shows the current stage, who is acting, elapsed time and the next expected decision. Opening it shows the latest evidence, the changes since the last attempt and a timeline. Each run links to its thread or result. A skipped review says which rule skipped it.

**Open Needs you.** Group by the question, not just the stage: approve a result, resolve disagreement, provide missing information or unblock a failed run. Show permitted choices and their consequences. “Continue to Prepare PR” is clearer than “Approve.” Keep tool permission requests distinct from flow decisions.

**Intervene.** Pause dispatch for an item or flow, stop an active attempt, or take over the worktree. Pause prevents new starts; it does not undo an operation already in flight. Takeover waits for the writer to stop before transferring control. On handback, inspect the new revision and invalidate stale evidence before resuming. Keep manual overrides visible with actor and reason.

**Improve the process.** Compare versions, inspect disagreements and propose a narrow policy change. Later, a user could turn a successful thread into a draft flow through conversation. Review the draft before activation; no graph editor is required for the pilot.

## What a flow can express

A stage declares a job, the evidence it must produce, the outcomes it can report and any limits. A transition maps an outcome to a destination and a decision policy. Column order is presentation, not routing. A flow can branch, return work for correction, park it or finish with different outcomes.

### Reference flow: triage a reported bug

This is the target after the Proof pilot. It describes what the engine must eventually express, not a second MVP.

| Stage                    | Result or condition                                        | Next action                                                                                                     |
| ------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Scan                     | Candidate bug report                                       | Propose one deduplicated item per report for Check. Completing a scan does not complete its items.              |
| Check                    | Reproduction attempted                                     | Attach steps, baseline, evidence and gaps. Move to Decide. Failure to reproduce is not evidence of a duplicate. |
| Decide                   | Confirmed, bounded fix                                     | Route to Spec only if this outcome is delegated. Otherwise ask in Triage.                                       |
| Decide                   | Duplicate or already fixed                                 | Require a linked matching issue or fix. Dismiss only under a separately enabled policy.                         |
| Decide                   | Uncertain, product intent, sensitive area or outside scope | Ask a specific question in Triage. A person can accept, dismiss or request another Check.                       |
| Spec and Implement       | Acceptance criteria and a candidate change                 | Run required checks and submit findings to independent review.                                                  |
| Review                   | Blocking finding                                           | Return to Implement with the finding. Escalate if the configured round limit is reached.                        |
| Verify and second review | Evidence complete, or optional review skipped by rule      | Record each result separately. Protected paths can require an additional review.                                |
| Human review             | Ready, disputed or blocked                                 | Explain which. A person can approve, send back or park. Approval is not a merge.                                |

A user might delegate **Fix** for reproducible, bounded issues while retaining **Dismiss** for every report. One autonomy slider for the whole stage cannot express that distinction.

### Delegation modes per decision

| Mode        | Who decides?                                                         | What the user sees                                                                              |
| ----------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Human       | Person                                                               | Evidence and choices. No extra model call.                                                      |
| Shadow      | Person                                                               | Same choice, then an independent comparison. No workflow effects from the prediction.           |
| Assisted    | Person                                                               | Recommendation and rationale before choosing. Keep this cohort separate from blind comparisons. |
| Conditional | Host applies an explicitly enabled rule                              | Routine cases proceed; unmatched, conflicting or incomplete cases ask a person.                 |
| Delegated   | Host accepts a valid outcome from the authorized actor within policy | Exceptions, an audit trail, and optional sampled review.                                        |

Modes are choices, not a progression everyone must finish. A project can keep a decision human forever. Users explicitly authorize any expansion. A pause, revocation or stricter safety rule takes effect immediately, including for older items. A more permissive version never silently applies to work in flight.

## Fit with the current code

The Board already handles project navigation, worktrees, staged prompts, bot check-ins, send-backs and a human gate. Keep those investments. Separate the authority to decide from the mechanics of running a turn.

| Existing code                                                                                                                                    | Change                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Board protocol](../../packages/protocol/src/host-api/board.ts)                                                                                  | Keep legacy ordered stages and thread summaries. Add flow contracts beside them; do not encode branching as extra columns or another gate flag.             |
| [Board service](../../packages/host/src/board/board-service.ts)                                                                                  | Reuse worktree setup and stage prompt delivery. For flow items, replace index comparisons and forced moves with validated decisions.                        |
| [Board handlers](../../packages/host/src/handlers/board-handlers.ts) and [agent tool](../../packages/host/src/board/board-tool.ts)               | Route both through the same host checks. Workers submit outcomes for their own attempts, not arbitrary destinations. Human overrides are separate commands. |
| [Turn completion](../../packages/host/src/app-context.ts) and [Board triggers](../../packages/host/src/triggers/loop-source.ts)                  | Correlate completion with the active run. Keep triggers for notifications and optional feedback; completing a turn is not passing a stage.                  |
| [Structured review](../../packages/core/src/intelligence/models/review-guide.ts) and [review context](../../packages/host/src/threads/review.ts) | Reuse the structured model-call pattern and scoped diff collection. Give the shadow evaluator a separate schema and no tools.                               |
| [Storage](../../packages/host/src/data/storage.ts) and [message queue](../../packages/host/src/threads/message-queue.ts)                         | Add a durable work-item store. Use the existing in-memory queue for delivery, not as the only record that work remains.                                     |
| [Board page](../../apps/desktop/src/renderer/src/features/board/board-page.tsx)                                                                  | Render item summaries alongside legacy cards. Preserve the primary thread link. Show one item only once.                                                    |

### Ownership and contracts

Keep policies and routing in the host, not in prompts, the renderer or the core agent loop. Proposed locations:

- `packages/protocol/src/host-api/flows.ts`: definitions, commands, decisions and summaries shared with clients.
- `packages/host/src/flows/engine.ts`: deterministic transition validation. Given a pinned definition, the current state, applicable restrictions and a command, it returns the decision and any pending actions, or refuses. No model calls or writes here.
- `packages/host/src/flows/store.ts`: one append-only log per item. Everything a command changes is a single entry, so a crash keeps all of it or none.
- `packages/host/src/flows/flows.ts`: commits decisions, sends pending actions, recovers after interruption, and projects the item onto its Board card. The card is a picture of the item, never a second source.
- `packages/host/src/flows/evidence.ts`: freezes what a question is about once the agent's turn ends, as git trees, hashes and a turn's number. Code, proof and conversation are never copied into the record.
- `packages/host/src/flows/shadow.ts` and `comparisons.ts`: put the same evidence to an evaluator and compare its answer once the person has decided. An evaluation is written beside the item, with no way to change it. Add insights only once there is history to analyze.

The opt-in and the flow version live with the project's board settings. A message or trigger names its attempt in its intent, which only the host sets, so a result can be tied to an attempt without trusting its text.

| Record          | Minimum information and invariant                                                                                                                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flow version    | Project, stable flow ID, immutable version, entry stage, named outcomes, allowed actors, rules, stage configuration and limits. Validate destinations and bounded loops before activation.                        |
| Work item       | Stable ID, project, objective, acceptance criteria, pinned flow version, current stage, status, monotonic revision, primary thread/worktree and optional source key. Archiving a thread must not resolve an item. |
| Attempt         | Item, stage, attempt ID, run ID, worker, actual model and instruction version, input revision, start/end, outcome, cost if known. Every retry gets a new attempt.                                                 |
| Evidence bundle | Immutable manifest of acceptance criteria, artifact references, check results and a content fingerprint, including actual working changes, not just the Git commit. Mark missing or truncated inputs.             |
| Decision        | ID, item revision, attempt, evidence fingerprint, policy version, available outcomes, chosen outcome, actor, rationale and timestamp. Retain recommendations separately from binding decisions.                   |
| Pending action  | Stable action ID, originating decision, intended effect, claim state, retry count and known external result. A retry must not invent a new logical action.                                                        |

### From a result to the next attempt

1. The host gives a worker a scoped attempt ID. The worker submits a named outcome, rationale and evidence references. The host derives identity from the authenticated session, not a field supplied by the worker.
2. Verify item ownership, active attempt, expected revision, allowed outcome and current evidence. Reject stale or duplicate results before doing work. A reviewer check-in must identify this attempt, not just mention the thread in text.
3. Apply mandatory restrictions, evidence requirements and budgets before delegation rules. Unknown inputs never satisfy a pass rule. If human judgment is needed, persist a decision request with only the legal choices.
4. A human response names that request and expected revision. Recheck the evidence and current restrictions. If the change has moved on, show what changed and request a fresh decision. A repeated command ID returns the prior result; a competing choice cannot win twice.
5. Atomically persist the new item revision, decision and any pending action before acknowledging it. Dispatch after commit. Publish Board events from committed state, with stable IDs for deduplication.
6. On restart, reconcile pending and interrupted actions against existing runs and external results. If a PR may already exist, check before retrying. If the effect cannot be determined, park and ask rather than repeat it. The local host resumes on restart; it does not execute while shut down.

A shadow result follows a separate path: append the prediction to the original evidence bundle's evaluation history. It cannot update the active decision, increment its revision, wake a bot or enqueue work. A delayed result can be compared only with a human choice on that same bundle. Never feed the human answer into a retry.

### Failure and permission boundaries

- **No automatic permission escalation.** Flow authority is not tool authority. Restrict each worker to the intersection of project, user and stage permissions. Preserve required tool approvals. Treat reports, comments and artifacts as untrusted input.
- **Independent checks.** Required reviewers inspect the submitted revision in fresh context. Keep one writer per worktree. A reviewer that fails, times out or returns an invalid result leaves the requirement unresolved. Only an explicit policy can skip an optional check.
- **Bound the work.** Separate infrastructure retries from changes requested by a reviewer. Cap elapsed time, spend, attempts and concurrency. Park with a specific reason when a limit is reached. Count shadow evaluations against their own opt-in budget; their failure never blocks a human decision.
- **Keep evidence private.** Store references under project access controls rather than copying raw transcripts into metrics. Send only permitted evidence to the configured evaluator. If evidence expires or is deleted, mark the comparison unavailable rather than reconstructing it from the latest state.

## Learning without moving the goalposts

Optimize for **successful outcomes per minute of human attention**, not the percentage of decisions automated. Start with measurable proxies: decisions requested per completed item, elapsed wait, rework rounds, downstream corrections, escaped defects, cost and time to completion. Waiting overnight is not eight hours of review effort. Do not claim time saved without measuring active effort.

For each decision, group results by flow version, evaluator configuration and risk category. Show counts and denominators: eligible cases, comparable blind predictions, missing evidence, disagreements by outcome, later reversals and unresolved outcomes. Agreement with a person is not proof of correctness. In particular, inspect cases where the evaluator would have advanced work that the person sent back.

A proposed policy change must show the rule, scope, affected historical cases, counterexamples and unknowns. Replay deterministic conditions against saved inputs, not today's repository. Say “would have routed differently,” not “would have succeeded.” A changed model or prompt starts a new comparison cohort. Reverting a policy creates a new version and preserves the history behind the old one.

## Delivery plan and release checks

1. **Foundation, behind an opt-in.** Implement one fixed flow matching the current Board preset, one primary worker and a durable item history. Leave existing projects and in-flight legacy cards on the old path. A flow card has one routing authority; legacy move and remove commands cannot bypass it. Prove parity for stage prompts, bot feedback, approval, send-back and completion. Cloud threads and other computers on the account stay out: an item is run by the computer that started it.
2. **First user release: Proof in shadow.** Add the decision card, evidence snapshot, optional blind evaluator and comparison history. Existing publication permissions and gates stay intact. Verify that a disabled evaluator costs nothing and a slow or failed evaluator cannot hold up a person.
3. **First delegated rule.** Offer one bounded request for missing evidence, only after explicit opt-in. A repeated gap escalates. Compare unnecessary requests and corrections with the human baseline. Revoke the rule without losing history.
   - _As built, for this step to start from:_ reasons are optional; the evaluator is off by default and limited to 20 questions a day; it runs on the card's own model unless another is picked; it reads text proof but can't open images or recordings, and is told so.
4. **Reference flow.** Add Check / Decide / Triage, named terminal outcomes, conditional second review and bounded rework. Demonstrate that Fix and Dismiss can be delegated independently. Add new intake sources only after deduplication and pause behavior are proven.
5. **Later, if justified.** Conversational authoring, richer historical comparisons, reusable templates, parallel workers, non-code stages and remote execution. No general workflow editor, distributed scheduler, automatic policy promotion or autonomous merge in the first release.

### Tests that must pass before automatic routing

Extend the [Board tests](../../packages/host/test/board.test.ts) and add engine and storage tests with deterministic fake workers. Exercise the desktop path in a disposable project with the scripted model.

| Scenario                                                                                   | Required result                                                                                            |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| A person sends work back, then an old reviewer reports success                             | The old verdict remains historical; the new attempt does not advance.                                      |
| The diff changes without a new commit while approval is open                               | The old approval is refused and the new evidence is shown.                                                 |
| Two clients approve, or one retries after a timeout                                        | One binding decision and one logical next action.                                                          |
| The host stops after committing a move, or after an external write but before recording it | Recover the pending action or reconcile the effect. Never blindly repeat the write.                        |
| The evaluator disagrees, fails, or finishes after the person                               | No change to the human route, no early disclosure and no duplicate turn.                                   |
| A flow is edited, paused or revoked mid-run                                                | Preserve the pinned definition, honor stricter current restrictions and prevent new dispatch while paused. |
| Verification is skipped, incomplete or blocked                                             | Show the actual state and reason. Never count it as a successful check.                                    |

## Questions for design review

- Should the pilot ask for a reason on every send-back, or offer optional reason chips and measure how often they help explain disagreements?
- Which artifacts can be retained for comparison, for how long, and what should be excluded from model evaluation by default?
- Once the pilot is useful, should the next investment be delegated bug triage or a broader set of decision points on the existing Board?
