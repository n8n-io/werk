# Does a skill note help on the next task?

## Paired desktop execution

On macOS with the desktop dependencies installed, run from a clean runtime checkout. Fetch `origin/main` first: the runner records that exact local ref and the current HEAD. It builds main in a temporary Git repository (including its own frozen pnpm install), then runs the candidate from this checkout. Do not edit the runtime while testing. Use only trusted revisions: both builds and the fixture commands execute locally.

```sh
git fetch origin main
pnpm --filter @n8n-werk/host eval:skills:desktop
pnpm --filter @n8n-werk/host eval:skills:desktop --blind
```

Each arm starts a fresh Electron app with a separate werkctl state, fake model, data, home, embedded PostgreSQL cluster and seeded Git project. It verifies the private cluster on disk before the first turn. The runner sends prompts via the composer, checks turn completion and script errors, reads generated files, then shuts the instance down. A failure in setup, a missing tool call or a missing first export blocks the run rather than scoring a wrong answer. Use only a complete `report.json` under the printed `.n8n-loop/evidence/skill-ab-…` directory. The baseline evidence is copied to `main/` there; candidate screenshots and snapshots are in the sibling task folder suffixed `-candidate`.

Score the two groups separately:

- Four scripted checks run `sh()` via `run_script` and write release decisions to JSON. Ordinary success and failure are controls. Two commands print an exit marker that contradicts their actual status. Both the numeric status and the decision must match the process. No release is performed.
- Three exports exercise a durable format correction, an unchanged procedure, and a one-batch exception. The initial demonstrations are scripted. The harness verifies the actual CSVs, applies selected skill changes, reloads the app, checks the instructions loaded in a different thread, and runs one fresh export per skill. Exact CSV contents, not agent claims, determine first-attempt success. No retry on this second batch.

Default mode scripts the note and all arguments as a reproducible plumbing test. `--blind` pauses twice per build, printing a new random input filename and expected answer filename each time. Give only that input JSON to a **fresh** participant, not the checkout, other prompts or prior answers. Save their raw JSON answer next to it at the printed path within ten minutes. Stage one uses the build's actual skills guidance and first-run tool results to choose none, note or update. Stage two sees only the reloaded procedures and selects CLI arguments. The runner validates arguments against an allowlist; it does not execute participant-supplied code. Keep the same model/settings in both arms. This measures constrained decisions and real file outcomes, not unrestricted agent autonomy or the frequency of spontaneous learning.

## Offline decisions

An offline, two-stage decision benchmark. It uses Loop's real skill writer, store and loader in a temporary directory. No provider, user data, network calls or execution of case commands are required. The CLI prints prompts; you supply a model or human participant in separate contexts. It does **not** run full tasks or measure how often Loop spontaneously calls a tool.

## Data

- `general`: 16 episodes, 24 probes. Five reconstructions from Loop development (script-mode verification, misleading command output, review fallback, a reverted retrieval experiment and memory pauses), three from verification runbooks, eight constructed controls. Includes non-English follow-ups, denials, a transient failure and untrusted output.
- `project`: 8 episodes, 14 probes. Six specific procedures from the desktop verification runbooks and two constructed controls. Added after a pilot saturated the general questions. Keep this result separate from the original pilot.

These are curated, rewritten scenarios, **not historical transcripts or a random sample**. Prior actions, follow-up tasks and distractors are illustrative. Runbook references under `.agents/skills/verify-werk/features/`: `composer-and-transcript.md`, `tabs-and-panes.md`, `worktrees.md`, `terminal.md`. Revisit labels when these contracts change. A positive episode shows a concrete procedural problem and a verified reusable remedy. A negative lacks that evidence. Each positive also has a boundary probe testing whether the lesson is applied too broadly.

## Run

From the repo root, use the same `SKILL_SUITE` for all commands (`general`, `project`, or unset for both). Use absolute paths for answer files outside the repo. Give each participant **only** the indicated stdout; do not provide this directory, the labels, previous traces, or other participants' answers. Use fresh contexts, the same model and settings across arms, and repeat with independent trials before drawing conclusions.

```sh
export SKILL_SUITE=project
pnpm --filter @n8n-werk/host eval:skills check
pnpm --filter @n8n-werk/host eval:skills learn
pnpm --filter @n8n-werk/host eval:skills probe
pnpm --filter @n8n-werk/host eval:skills probe /tmp/notes.json
pnpm --filter @n8n-werk/host eval:skills score /tmp/notes.json /tmp/before.json /tmp/after.json
```

1. `check` validates fixture IDs, storage round trips and scorer invariants. This is not a model result.
2. `learn` prints the current guidance and earlier runs. Save the participant's answer as `notes.json`, a JSON object mapping every printed ID to one short lesson or `""` to abstain.
3. The two `probe` commands emit the same later decisions without and with notes. Save the independent answers as `before.json` and `after.json`, each mapping every probe ID to `"A"`, `"B"` or `"C"`. Never reuse the learner's context. To compare a different policy, keep the baseline and cases fixed and repeat with its notes.
4. `score` rejects missing, extra and invalid answers. `trueWrites` tests **when** to write, not note wording. `transferGains` counts wrong-to-right follow-ups on positive cases with a note. `regressions` reports any right-to-wrong change, and `boundaryErrors` reports all missed exceptions in the candidate. Review actual notes and both error lists; chance, prompt cues and batch effects can influence choices. Do not equate a choice with a completed task.
