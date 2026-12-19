# Verified changes: plan

Every feature or fix done in this repo should come back with proof that it works for a user, from an agent that can drive the real app on its own. Today the proof stops at `pnpm check`: unit tests, types, lint. Nothing launches Loop and uses it the way a user does, so UI and flow regressions reach users unless someone clicks through by hand.

This plan adapts poteto's pstack (`create-verification-skill`, `maintain-verification-skill`, the `poteto-mode` Feature, Bug fix and Shipping playbooks, `orchestrate`'s verifier handoff, `blast-radius`). The tools come first, then the workflow that uses them, then the product changes that make the workflow enforceable instead of advisory.

## Principles (from pstack, kept)

- **Prove it works.** Check the real artifact, not a proxy. "It compiles" and "tests pass" don't count as proof for UI or flow changes.
- **Build the lever.** Agents drive the app through a small, tested control script, not throwaway scripts. Any agent can rerun the proof.
- **The feature map is the memory.** One file per user-facing feature: how a user reaches it, how to drive it, and what end state proves it works.
- **Honest verdicts.** Every change ends with exactly one of `live-ui-verified`, `unit-test-verified`, `type-check-only`, `blocked` or `failed`. Report a harness failure as `blocked`, never as a lesser check that passed.
- **The author doesn't verify itself.** The final check comes from an agent that didn't write the code.
- **Bugs repro first.** The failing repro (a test or a journey) lands before the fix.
- **Every stage can stop the line**, and hands over evidence (screenshots, command output, stored values) that a person can check without reading code.

## The loop, end to end

1. **Intake.** Restate the goal, the smallest change that meets it, a done check that can pass or fail, and the proof that will be shown.
2. **Options.** UI work gets 2–3 previews (`.agents/skills/preview`) to choose from on an ask_user card. Other forks get settled by running a prototype, not by asking.
3. **Isolate.** A worktree per task (`loop_worktree`), with its own app instance, port and data folder.
4. **Repro (bugs).** Drive the bug in the app with `loopctl`, then write it down as a failing test or journey.
5. **Build in verifiable units.** Each unit ends with its own check before the next one starts.
6. **Verify ladder.** Affected tests, then `pnpm check`, then the feature-map journeys for each touched feature, run live with evidence. Use `blast-radius` for small diffs that touch shared code.
7. **Independent verdict.** A fresh verifier agent reruns the done check and the journeys, and returns a verdict with its evidence.
8. **Hand back.** Report the verdict, the evidence page, what changed and what wasn't covered, then leave the changes for the user to commit.

## Decisions

- **What does the harness drive?** The dev build of the current checkout (`electron-vite dev --remoteDebuggingPort`, which `scripts/dev.mjs` passes through), so a worktree tests its own code. Packaged builds stay with `scripts/e2e-update.mjs`.
- **Whose data?** Never the user's. Each checkout gets its own `--user-data-dir` under `$TMPDIR/loop-verify/<checkout-hash>/`. The desktop main process takes no single-instance lock, so instances can run side by side.
- **Which model?** A local fake OpenAI-compatible server by default, replaying scripted turns (text, tool calls, approvals, ask_user), so journeys are deterministic and free. Real models are opt-in, for checks of agent behaviour, and come from `.n8n-loop/verify/models.json` (local, gitignored): named profiles for any models.dev provider, any model id, or a custom endpoint (adapter, base URL, context window and limit, reasoning levels, effort), with the key pasted in or read from an environment variable. `loopctl` seeds the chosen profile into the test instance's own data folder as a credential plus models. Because Loop supports every provider and config, a journey that touches model behaviour (streaming, tool calls, reasoning, context limits, attachments) can run as a matrix with `--profile all`, so a fix that works on one provider is checked on the others.
- **What drives it?** Raw CDP over Node's built-in WebSocket, like `e2e-update.mjs`, with no new dependency. Elements are found by role and accessible name. The renderer has about 190 `aria-label`s and no test ids.
- **Where does evidence go?** `.n8n-loop/evidence/<task>/` (gitignored). Cleanup must leave it in place.
- **Where does "done" stop?** At verified, staged changes, with the commit left to the user. PRs and CI loops come later.
- **Where does it run?** On this Mac, nowhere else. There's no CI or cloud yet (`.github/workflows/ci.yml` exists but nothing here depends on it). Every check, journey, sweep and bug log runs locally: the agent runs them before handing back, and Loop's own automations act as the CI, on a schedule while the app is open (phase 5). A run that was due while the app was closed catches up once on the next launch (`packages/host/src/automations.ts:302`).
- **How it gets built** (decided with the user, 2026-11-17): in the current checkout, not worktrees; all phases straight through, staging at the end of each phase without waiting; fake model by default, real models from your profiles in `.n8n-loop/verify/models.json` when a check needs one; phase 4 UI follows existing patterns without preview rounds; the full journey set runs locally before every hand-back (the user asked for it on every PR; with no CI yet, the local gate stands in); Linear is skipped for now; bug findings go to dated folders on disk (see phase 5).

## Phases

### 1. The lever: `verify-loop` skill and `loopctl` (no product changes)

Detailed plan: `docs/plans/verification-phase-1.md`.

Status: done. Proof: `.n8n-loop/evidence/phase1-proof/index.md` (`live-ui-verified`), all five features driven on a fresh instance, doctor all pass, your data folder untouched.

- [x] Spike: launch the dev build with `--remoteDebuggingPort` plus a separate data folder (check whether electron-vite passes `--user-data-dir` through; otherwise add an env override next to `N8N_LOOP_SEPARATE_DATA` in `apps/desktop/src/main/index.ts:59`).
- [x] `.agents/skills/verify-loop/loopctl.mjs`, with JSON output, `--help` on every command, and errors that say what to do instead:
  - Health: `launch`, `doctor` (the port and process are ours, the build matches this checkout's HEAD, the renderer has loaded), `cleanup`
  - Inspection: `snapshot` (accessibility tree), `screenshot`, `eval`, `call <n8nLoop method>`, `console`
  - Interaction: `click`/`type`/`press` by role and name, `send "<prompt>"`, `wait-settle` (no thread running, no layout shift)
  - Data: `seed <fixture>` (projects, threads through the thread-bundle import, automations, memory), `model <script>` (the fake model's next turns), `profile <name>` (seed a real model profile from `models.json`)
- [x] Fake model server (`loopctl model`): an OpenAI-compatible chat endpoint that streams scripted turns, set as a custom provider in the isolated data folder. It's the `fake` profile in `models.json`, so fake and real models go through the same seeding path.
- [x] `SKILL.md` with sections Launch, Doctor, Drive, Evidence, Cleanup, Helpers, and the proof bar: go through the user's path (not `eval`-ed setters), cover success, cancel, error, empty and persistence where the change can reach them, capture the trigger and the end state, and check side effects (files, git, stored settings) after a reload.
- [x] Feature map `features/README.md`, seeded with five files (composer and transcript, sidebar threads, worktrees, changes and commit, automations and Inbox), each with `Sub-features`, `How to get to it (user POV)`, `Driving it with loopctl`, `Gotchas`. Grow it to all 23 areas in `apps/desktop/src/renderer/src/features/`.
- [x] Prove it once end to end: launch, doctor, drive one feature, capture evidence, clean up, then confirm the evidence is still there.

### 2. Regression journeys (the suite that stops breakage)

- [ ] `loopctl journey <feature>`: each feature file's driving steps as a runnable script with assertions on the end state. `loopctl journey --all` runs the whole map.
- [ ] Fast inner loop: `turbo run test --filter=...[HEAD]` for affected packages, `pnpm check` before handing back, journeys for touched features.
- [ ] Bug rule: every fix adds a failing unit test or journey first. The repro lands before the fix.
- [ ] Gaps that bit us before get encoded as checks, not prose (e.g. a lint, a test, a `doctor` rule). Consider adding `knip` to `check`; today it doesn't run there.
- [ ] Local gate instead of CI: `pnpm verify` = `pnpm check`, `build`, then `loopctl journey --all` with the fake model. The agent runs it before handing back any change; you can run it by hand.
- [ ] No new git hooks. What CI would do on every push is done by the `New commits` automation in phase 5, so commits and pushes stay as fast as today.

### 3. The workflow as a project skill: `ship-loop`

- [ ] Playbooks adapted from pstack: Feature, Bug fix, Perf (with `benchmark-checklist`'s seven questions and `bench:memory`), Refactor (zero behaviour change, journeys before and after).
- [ ] Each playbook's steps go into the plan checklist first. The reply opens with the goal and closes with the verdict and evidence.
- [ ] Verifier brief, adapted from `orchestrate/prompts/verifier.md`: run the code, don't just read the diff; pick the strongest verdict the evidence supports; report `blocked` when the environment fails; don't touch source files.
- [ ] `blast-radius` and `deslop` steps before handing back.

This phase works with today's tools except step 7, which needs phase 4.

### 4. Loop changes that enforce it

- [ ] **Verifier subagent type** (`packages/core/src/control/capabilities/agents/agents.ts:50`). Today every child gets `policy: 'read-only'` (`:312`), and `decideExec` refuses anything outside ls/cat/rg/git-read (`packages/core/src/control/policy/approval-policy.ts:32`), so a child can't run `pnpm test` or `loopctl`. Add a `verify` policy: commands run in the sandbox, writes are allowed only under the evidence folder, and source edits are refused. It returns the verdict handoff.
- [ ] **Plan tool**: a checklist the agent keeps and the transcript shows (pstack copies each playbook into the todo list).
- [ ] **Proof card**: the verdict label, the commands run with their outcomes, and screenshots from the evidence folder, shown in the transcript and in the Inbox for automation runs.
- [ ] **Verification gate**: in a thread running the workflow, a turn that changed files ends with a recorded verdict, or says why not. Built on `Middleware` (`packages/core/src/control/loop/middleware.ts:29`).
- [ ] **Worker subagent type**: edits only inside its own worktree. This is what makes arena/swarm-style fan-out possible; children run at most 4 at a time today (`agents.ts:152`).
- [ ] **Pinned mode**: a thread setting that re-injects a skill every turn (like pstack's Custom Mode), so "continue" keeps the playbook.
- [ ] **Labels phase 1 found missing**: the inline thread rename field has no name; the new-automation form's two switches have no name; a thread title is both a tab and a sidebar row with the same name (give the row a distinct label, e.g. "Open thread …"); `Meta+N` didn't open a new thread when driven over CDP (check whether it's a real bug).
- [ ] **Inbox verdict**: a run shows `Done` whatever it found; show the verdict from the run's first line.

### 5. Keep it honest over time (automations)

Loop's automations are the local CI. They already give us what a CI runner would: a schedule, a thread per run with the full log, the Inbox as the run list (outcome and one-line summary), notifications, Run now as the manual trigger, catch-up after the app was closed, `skipped` when the last run is still going, and per-automation model, effort, approval policy, network and MCP servers (`packages/protocol/src/host-api/automations.ts:45`). We build no runner, queue or hook of our own; we add automations whose prompts call `loopctl` and `pnpm verify`.

How every run works, so it's safe unattended:

- It never touches your checkout. `loopctl worktree <ref>` makes a detached worktree under `$TMPDIR/loop-verify/` and removes it after; it's a plain `git worktree add` inside the script, so no approval card stops the run. Your open changes stay as they are.
- It never touches your data. The app under test gets its own data folder, as in phase 1.
- Its last message starts with the verdict (`passed`, `failed`, `blocked`), so the Inbox's one-line summary reads like a CI status. Failures also go to the bug log.
- The run's own model only has to call commands and read results, so these automations use a cheap, fast model; journeys use the fake model unless a profile is named.
- Policy `auto`, network on for `pnpm install`, MCP servers none.

The automations (created as `.n8n-loop/verify/automations/*.md` prompts, then added through the Automations page so they're the normal kind):

- [ ] **New commits** (hourly): if `main`'s HEAD differs from `.n8n-loop/verify/last-verified`, run `pnpm verify` on it in a temp worktree and record the SHA; otherwise end in one line. This is the "every PR" check without CI: each commit you make gets verified within the hour. Run now checks right away.
- [ ] **Nightly sweep** (daily, 02:00): `pnpm verify` on `main` plus the bug log's open repros (`loopctl replay`), so fixed bugs get marked `not-reproduced`.
- [ ] **Maintain verify-loop** (daily, 08:00): one reader per feature file, then one live pass that drives every feature. Outcome `clean`, `changed` (fixes confined to the skill folder) or `blocked`. A product regression gets reported, never papered over in the docs.
- [ ] **Profile matrix** (weekly): journeys that touch model behaviour with `--profile all`, using the enabled profiles in `models.json`.
- [ ] **Release check** (off, Run now only): the full sweep plus `scripts/e2e-update.mjs` before you build a release.
- [ ] Product gap to close in phase 4, not a blocker: the Inbox shows a run's outcome as `done` even when it found a failure, because outcome means "the run finished". The proof card's verdict on the run row fixes that; until then the summary line carries it.
- [ ] Bug log on disk (pstack's Benny pattern, without Linear for now). Every run that finds a bug (nightly sweep, profile matrix, maintain pass, a live check during a task) writes it to `.n8n-loop/bugs/YYYY-MM-DD/<short-slug>/`:
  - `report.md`: what goes wrong for a user, the profile and model, the commit, steps to reproduce, expected vs actual, whether it also fails on `main`, and its status (`reproduced`, `not-reproduced`, `fixed-draft`)
  - `repro.json`: the `loopctl` steps that reproduce it, rerunnable with `loopctl replay`
  - `evidence/`: screenshots, console and main-process logs, the accessibility snapshot, relevant files from the data folder
  - Then the same bug again on a later day gets a line added to its first folder instead of a new folder, matched by slug and failing step.
  - `.n8n-loop/bugs/YYYY-MM-DD/README.md` lists that day's bugs, one line each. Any stage can stop the line, and fixes stay unapplied drafts until you pick them.

### 6. Later

- [ ] Ship `create-verification-skill` / `maintain-verification-skill` as built-in skills (`packages/host/skills/`) so any Loop user's project can get the same thing.
- [ ] Parallel verifiers in local worktrees, each with its own data folder and debugging port.
- [ ] Only once CI exists: `pnpm verify` in CI on every PR, PRs through the GitHub MCP with a loop that watches CI until green (`loop-on-ci`), verified-before-merge stacks (pstack Shipping).
- [ ] Only once cloud exists: cloud hosts for parallel verifiers (`docs/plans/cloud.md`).

## Failure contracts

| What goes wrong                                 | What happens                                                          | Verdict                       |
| ----------------------------------------------- | --------------------------------------------------------------------- | ----------------------------- |
| Port taken or instance not ours                 | `doctor` fails and names the owner; never drive it                    | `blocked`                     |
| Stale build (HEAD moved, bundle didn't)         | `doctor` fails; relaunch                                              | `blocked` if relaunch fails   |
| Feature unreachable (needs sign-in, cloud, key) | Journey reports the missing prerequisite; the map's Gotchas gain it   | `blocked` for that feature    |
| Journey fails on `main` too                     | Reported as an existing problem in one line, doesn't block the change | Unchanged                     |
| Only typecheck/tests could run for a UI change  | Said plainly                                                          | `type-check-only`, not a pass |
| Fake model can't express the needed turn        | Opt into a real model, or extend the fake                             | Noted in evidence             |
| Profile has no key, or its key fails            | That profile is skipped and named; the others in the matrix still run | `blocked` for that profile    |
| Passes on one profile, fails on another         | Logged as a bug with both profiles in the report                      | `failed`                      |
| Cleanup                                         | Kill only what `launch` started; evidence stays                       | n/a                           |
| App closed when a sweep was due                 | Runs once on next launch, marked caught up; no runs pile up           | Unchanged                     |
| Machine busy (another instance, port taken)     | Sweep reports `blocked` and retries on the next schedule              | `blocked`                     |

## Not now

- Formal verification (TLA+) of the turn/recovery state machines; worth revisiting for `thread-recovery.ts` and the scheduler.
- Video capture. Screenshot sequences come first.
- Running untrusted bug reports end to end without a person seeing the fix.

## Open questions

- Should journeys live in the skill folder or in `apps/desktop/test/journeys/` so `pnpm verify` and the hooks find them without the skill?
- Should the fake model be shared with the unit tests' `MockLanguageModelV4` fixtures?
