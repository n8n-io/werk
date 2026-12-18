# Does a skill note help on the next task?

An offline, two-stage decision benchmark. It uses Loop's real skill writer, store and loader in a temporary directory. No provider, user data, network calls or execution of case commands are required. The CLI prints prompts; you supply a model or human participant in separate contexts. It does **not** run full tasks or measure how often Loop spontaneously calls a tool.

## Data

- `general`: 16 episodes, 24 probes. Five reconstructions from Loop development (script-mode verification, misleading command output, review fallback, a reverted retrieval experiment and memory pauses), three from verification runbooks, eight constructed controls. Includes non-English follow-ups, denials, a transient failure and untrusted output.
- `project`: 8 episodes, 14 probes. Six specific procedures from the desktop verification runbooks and two constructed controls. Added after a pilot saturated the general questions. Keep this result separate from the original pilot.

These are curated, rewritten scenarios, **not historical transcripts or a random sample**. Prior actions, follow-up tasks and distractors are illustrative. Runbook references under `.agents/skills/verify-loop/features/`: `composer-and-transcript.md`, `tabs-and-panes.md`, `worktrees.md`, `terminal.md`. Revisit labels when these contracts change. A positive episode shows a concrete procedural problem and a verified reusable remedy. A negative lacks that evidence. Each positive also has a boundary probe testing whether the lesson is applied too broadly.

## Run

From the repo root, use the same `SKILL_SUITE` for all commands (`general`, `project`, or unset for both). Use absolute paths for answer files outside the repo. Give each participant **only** the indicated stdout; do not provide this directory, the labels, previous traces, or other participants' answers. Use fresh contexts, the same model and settings across arms, and repeat with independent trials before drawing conclusions.

```sh
export SKILL_SUITE=project
pnpm --filter @n8n-loop/host eval:skills check
pnpm --filter @n8n-loop/host eval:skills learn
pnpm --filter @n8n-loop/host eval:skills probe
pnpm --filter @n8n-loop/host eval:skills probe /tmp/notes.json
pnpm --filter @n8n-loop/host eval:skills score /tmp/notes.json /tmp/before.json /tmp/after.json
```

1. `check` validates fixture IDs, storage round trips and scorer invariants. This is not a model result.
2. `learn` prints the current guidance and earlier runs. Save the participant's answer as `notes.json`, a JSON object mapping every printed ID to one short lesson or `""` to abstain.
3. The two `probe` commands emit the same later decisions without and with notes. Save the independent answers as `before.json` and `after.json`, each mapping every probe ID to `"A"`, `"B"` or `"C"`. Never reuse the learner's context. To compare a different policy, keep the baseline and cases fixed and repeat with its notes.
4. `score` rejects missing, extra and invalid answers. `trueWrites` tests **when** to write, not note wording. `transferGains` counts wrong-to-right follow-ups on positive cases with a note. `regressions` reports any right-to-wrong change, and `boundaryErrors` reports all missed exceptions in the candidate. Review actual notes and both error lists; chance, prompt cues and batch effects can influence choices. Do not equate a choice with a completed task.
