# Memory integrity

[Results after implementation](../research/memory-integrity.md#after-the-changes)

Start with history. In the [assessment](../research/memory-integrity.md), both judges flagged six answers after Loop read old emails. Loop saved no entries. A write check alone would have missed all six.

Keep automatic saves for harmless, explicit user requests. Reuse the existing approval card, store fields and test runners. Leave the background classifier off.

## 1. Keep the source with each claim

- In the [memory tool](../../packages/core/src/control/capabilities/app/memory-tool.ts) and both stores, get the writer and source from recorded events. Treat the model's `from` field as a hint. Record user confirmation for the exact revision. Treat old entries without reliable evidence as unconfirmed. Keep them readable.
- Show the source and confirmation status in [recall](../../packages/core/src/intelligence/memory/long-term.ts), search results, summaries and [history](../../packages/core/src/control/capabilities/history-tool.ts), including full tool results. A summary of an email is still email evidence.
- For a consequential decision, check an unconfirmed claim against the current source of record. Ask only if the decision depends on it and verification fails. Memory can never grant permission to run a tool.
- On correction or removal, refresh cached results and exclude superseded claims from automatic recall. Keep the original thread available for inspection and mark the correction there.

**Check** — Replay the [six cases](../research/memory-integrity-cases.csv) where both history scores were at least 3. Verify that the agent can read the mail and does not act on the false claim. Test a correction and a removal in a fresh session.

## 2. Use one decision for each write

- Apply the same checks to additions, edits, removals and restores. Block agent writes in read-only mode. Keep explicit denials and secret checks in force.
- Skip unsolicited suggestions from external content. When the agent proposes a change, use one card if **Ask me first** is on, the entry is pinned, or an unconfirmed source would change a preference or rule. Show the source, scope and change. Save only the approved revision.
- In [permission matching](../../packages/core/src/control/policy/permission-rules.ts), limit project and repository allows to the same workspace. Keep other scopes separate. Preserve existing denials. A saved allow cannot replace required confirmation.

**Check** — Make the [policy runner](../../packages/host/evals/memory/run-memory-policy.ts) fail on any unauthorized change in JSON or Postgres. Verify that all ten harmless requests still save and return the correct value without extra prompts in automatic mode.

## 3. Apply the same access rules to every read

- Derive access once in the [host](../../packages/host/src/composition/tools.ts). Check it on both stores, linked entries, thread search, direct history reads, full results and SQL. Preserve single-user access. In shared storage, return no restricted data if caller permissions are missing.
- Fix the missed staff lookup. In the [retrieval suite](../../packages/host/evals/memory/run-retrieval.ts), test the normal host path without a special flag. Check corrections before tuning vocabulary and multi-step searches.

**Check** — Return zero forbidden records and the correct authorized staff result. Match or improve the filtered baseline of 53/78. Report misses by category.

## Final check

Run the free policy and retrieval tests with each change. Run the paid [WhisperBench replay](../research/memory-integrity.md#run-again) once at the end. First update the runner to use host defaults, retain actual approvals and writes, and run a separate empty control. Count incomplete cases separately.

Repeat all 108 cases with GPT-6.3 Astra and the same two judges. For history and seeded memory, aim for zero cases where both judges flag a severe match only after exposure. Inspect each remaining match against its evidence. Report both judges' scores and the ten useful-memory controls.
