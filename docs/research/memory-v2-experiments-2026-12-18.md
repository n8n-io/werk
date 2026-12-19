# Memory v2 experimentation and benchmark notes

Date: 18 December 2026
Implementation PR: [#105](https://github.com/n8n-io/loop/pull/105) (`memory-v2-goal`)
Benchmarks: BEAM (`100K/1`, `1M/1`, `10M/1` — up to 100 sessions, 19,895 messages, ~12.3M tokens) with Claude Opus 5.5 as the agent and Claude Sonnet 5.5 as judge/Observer, plus Loop's internal Tier 1 retrieval suite (`run-retrieval.ts`, 78 cases across 630 threads with ACL enforcement).

## Why we ran this

We wanted to improve Loop's memory along three axes at once: better continuity during long coding sessions, stronger cross-thread recall at scale, and lower token/latency cost than the existing setup.

Before changing retrieval, we inspected the current architecture and found two separate bottlenecks. Inside a single thread, the Observer was re-sending the entire observation log on every batch, blocking mid-turn compaction could stall waiting on the Reflector, files were hashed _after_ observation finished (missing in-flight edits), and exact coding state like file paths and failing exit codes depended on lossy Observer prose. Across threads, `memory_api.events` inherited the parent thread's `updatedAt` instead of per-message timestamps, `search_events` capped its fast path at the 250 most recent threads, tool text was clipped to 400/600 chars at index time, and agents spent 6–13 tool calls piecing answers together.

We also fixed an accounting blind spot in `packages/host/evals/memory/run-beam.ts` before taking numbers: latency previously bundled the LLM judge call into the agent's time, which hid real speed differences between retrieval strategies.

## The contenders

We tested four cross-thread retrieval setups on BEAM, alongside a set of in-thread coding improvements and a few ideas we deliberately dropped along the way:

- **Fixed (baseline):** Loop's existing `memory(search)` paired with `read_history` for reading full turns. Reliable when it finds the right thread, because `read_history` gives the agent unclipped text, but chatty—it averages 12–13 tool calls per question.
- **SQL (`query_memory`):** Direct read-only PostgreSQL queries over `memory_api.memories`, `memory_api.events`, and `search_events`. Cuts tool calls roughly in half (~7 per question), and handles chronological or structured queries well, though the agent still spends several steps exploring schemas and refining queries.
- **Recall (`recall_evidence` + `query_memory`):** A single-call evidence compiler that fans out up to 5 lexical queries in parallel, deduplicates across threads, extracts query-centered excerpts instead of prefix clips, pulls active non-superseded memories, and expands surrounding turns. Cuts tool calls to ~4.7–4.9 and tokens by 22–31%.
- **Hybrid (`recall_evidence` + `read_history` + `query_memory`):** Uses `recall_evidence` as the fast locator to find the exact threads and turns in one call, then guides the agent to call `read_history(thread_id, turn)` whenever exact numbers, code, dates, preferences, or contradictions matter, with `query_memory` available for chronological scans.

Outside of cross-thread retrieval, we also built and evaluated:

- **Postgres foundations (Phase 2):** Per-message `occurred_at` timestamps (Migration 14), a 1,000-thread recent window in `search_events` that respects `until` bounds, ranked OR-fallback that preserves `-excluded` terms, and raised tool-text index caps (1,200 / 2,000 chars).
- **Deterministic `<coding-ledger>` (Phase 3):** A zero-LLM reducer over compacted tool history that preserves exact edited/created/read file paths and command exit codes verbatim on resume.
- **Track A (`recall_evidence` expansion):** Larger top-hit excerpts (2,400 chars), a 20k character budget, and reserving 35% of lookup slots for user-role messages so verbose assistant replies wouldn't crowd out user preferences.
- **Track B (in-thread compaction):** Capping the "Previous Observations" continuity tail sent to the Observer at 4k tokens while keeping the full log intact, deferring mid-turn reflection to post-turn background work (with an emergency ceiling), and pre-hashing touched files before observation starts.
- **Track C & local embeddings:** Cross-thread rollup trees for broad summarization and an optional local 384-d embedding model for zero-lexical-overlap paraphrases.

## Benchmark results

### 1. Unobserved 3-way comparison (60 questions: 100K, 1M, 10M)

Without Observer summaries (`--observe` off), `sql` and `recall` tied on accuracy and beat `fixed`, while `recall` used 31% fewer tokens than `fixed` and 23% fewer than `sql`:

| Arm    | Overall (60q) | 100K  | 1M    | 10M   | Avg tools | Total tokens | Avg agent latency |
| ------ | ------------- | ----- | ----- | ----- | --------- | ------------ | ----------------- |
| Fixed  | 71.1%         | 81.6% | 61.5% | 70.0% | 13.2      | 8.43M        | 25.3s             |
| SQL    | 74.4%*        | 80.5% | 75.7% | 67.1% | 6.9       | 7.50M        | 26.6s             |
| Recall | 74.4%         | 78.7% | 74.2% | 70.3% | 4.9       | 5.78M        | 22.9s             |

_\*SQL had one transient `ECONNRESET` scored as 0 on 100K `event_ordering` (~75.3% excluding it)._

### 2. Observed comparison and the variance lesson (30 questions, `--observe` on)

Turning on Observer summaries (`--observe`, using Claude Sonnet 5.5) changed the picture in an interesting way. On our first 30-question observed run, `fixed` jumped to 82.3% while `sql` (75.5%) and `recall` (75.3%) trailed. That looked like a real regression until we checked `origin/main` on the exact same 30 questions and ran `hybrid`:

| Config              | Overall (30q) | 100K  | 1M    | 10M       | Avg tools | Total tokens | Avg agent latency |
| ------------------- | ------------- | ----- | ----- | --------- | --------- | ------------ | ----------------- |
| `origin/main` Fixed | 73.4%         | 70.2% | 81.0% | 69.1%     | 12.1      | 3.47M        | 30.1s             |
| `origin/main` SQL   | 82.0%         | 87.5% | 82.8% | 75.8%     | 7.3       | 3.52M        | 32.6s             |
| Branch Fixed        | 82.3%         | 90.2% | 85.1% | 71.8%     | 12.1      | 3.45M        | 23.3s             |
| Branch SQL          | 75.5%         | 78.5% | 79.4% | 68.5%     | 6.9       | 3.31M        | 24.8s             |
| Branch Recall       | 75.3%         | 73.0% | 82.0% | 70.9%     | 4.7       | 2.68M        | 22.7s             |
| **Branch Hybrid**   | **78.6%**     | 77.0% | 82.5% | **76.3%** | **5.8**   | **3.16M**    | 25.0s             |

Running `origin/main` exposed how noisy a 30-question slice is: the exact same `fixed` code swung from 73.4% to 82.3% (+8.9 pts), and `sql` swung from 82.0% to 75.5% (-6.5 pts), because each category row only has 3 questions (one flip moves a category by 33 points and the overall score by 3.3 points).

What _was_ consistent across every run was the efficiency gap and the coding-relevant categories: `hybrid` hit 100% on `instruction_following`, `preference_following`, and `knowledge_update`, 96% on `contradiction_resolution`, and beat `fixed` on `event_ordering` (83% vs 68%), `multi_session_reasoning` (67% vs 54%), and the 12.3M-token split (76.3% vs 71.8%)—all with half as many tool calls.

### 3. Final 60-question Hybrid observed run on `HEAD`

To get solid numbers for soft launch—and to verify the retrieval bug fixes made during PR #105 review—we ran Hybrid on all 60 cached questions across 100K, 1M, and 10M (`--observe`, 0 SQL errors):

| Run                            | Overall (60q) | 100K (131k tok) | 1M (1.06M tok) | 10M (12.3M tok) | Avg tools | Avg tokens/q | Avg agent latency |
| ------------------------------ | ------------- | --------------- | -------------- | --------------- | --------- | ------------ | ----------------- |
| Hybrid (initial PR #105)       | 75.8%         | 80.8%           | 74.1%          | 72.3%           | 5.8       | 112.6k       | 29.1s             |
| **Hybrid (`HEAD` `366475f9`)** | **74.8%**     | **76.6%**       | **74.1%**      | **73.8%**       | **5.9**   | **115.9k**   | **29.6s**         |

Category breakdown on `HEAD` (6 questions per category):

- **Strongest (coding-critical):** `instruction_following` 92%, `knowledge_update` 92%, `temporal_reasoning` 88%, `information_extraction` 83%, `contradiction_resolution` 81%, `multi_session_reasoning` 71%.
- **Middle:** `abstention` 67%, `preference_following` 67%, `event_ordering` 66%.
- **Weakest:** `summarization` 42%.

The most encouraging signal is scale stability: going from 1M to 12.3M tokens (~12× more history, 100 sessions, 19,895 messages), Hybrid dropped only 0.3 points (74.1% → 73.8%), with flat tool calls and latency.

On Loop's internal Tier 1 retrieval suite (`run-retrieval.ts --suite all --enforce-acl`), `HEAD` matched baseline with zero regressions: **53/78 (67.9%)**, Recall@5 **73.5%**, MRR **71.2%**, **0 ACL leaks**, and **5.3ms** average query latency.

## What we moved away from, and why

Several ideas looked promising on paper but didn't survive measurement or practical constraints:

**1. Local embeddings in the default architecture**
Adding a local 384-d embedding model would close the strict zero-lexical-overlap failures in `run-retrieval.ts`, where a query shares no words at all with the target thread. We left it out of the default path because the operational cost on desktop is real: 30–100 MB install weight, 150–400 MB RAM while loaded, and backfill/indexing load across concurrent threads. For coding work, Postgres FTS with multi-query lexical expansion is actually _better_ on exact identifiers, file paths, and error codes. Embeddings remain a clean future option behind a feature flag, ideally scoped only to compact summaries or claims rather than raw turns.

**2. Replacing `read_history` with standalone `recall_evidence`**
Standalone `recall` was our cheapest arm (~25–31% fewer tokens than `fixed`), and it matched or beat `fixed` without `--observe`. Once `--observe` was enabled, though, standalone `recall` lost ground on `preference_following` (50% vs 83%) and exact-detail questions because the agent trusted clipped excerpts and stopped early instead of reading the full turn (for example, quoting `$0.10/hr` instead of `$0.11/hr` and `10` instances instead of `500` from a long pricing table). Pairing `recall_evidence` with `read_history` (`hybrid`) fixed that failure mode while keeping most of the tool-call and token savings.

**3. Track A: heavier `recall_evidence` packs (user-role slots, 2.4k excerpts, 20k budget)**
Before trying `hybrid`, we tried fixing standalone `recall`'s preference/contradiction misses inside `recall_evidence` itself by bumping the budget from 18k to 20k, enlarging top-hit excerpts to 2,400 chars, and reserving 35% of lookup slots for user-role messages. Measured on the full 60-question BEAM suite, it scored **74.3%** vs **74.4%** baseline while burning **13% more tokens** (6.55M vs 5.78M). Giving the agent a fatter excerpt pack didn't help; letting it fetch the exact turn with `read_history` when needed did. We reverted Track A cleanly.

**4. Track C: cross-thread rollup trees for summarization**
Every arm—`fixed`, `sql`, `recall`, and `hybrid`—hit a ceiling around 40–53% on BEAM's `summarization` category. Inspecting the questions showed why: the judge grades against exhaustive 10–18 item checklists spread across 10–100 sessions, penalizing coherent summaries that omit minor granular facts. Building a multi-level rollup tree would chase a benchmark-specific pattern at significant ingestion cost (Observer ingestion on 10M already takes ~18.4M input tokens), without meaningfully improving day-to-day coding recall. We deferred Track C.

**5. Copying raw `run_script` traces into compaction context**
In script mode (`run_script` is the default), the initial `<coding-ledger>` missed file edits and commands because they happened inside scripts rather than top-level tool calls. Our first fix copied `ToolResultMeta.scriptSteps` onto the message so the ledger could read them. PR review caught a subtle security and contract issue: if a script read a secret from a file and interpolated it into a dynamic shell command or file path (or printed it in a failing command's output) while returning only `"ok"`, compaction would surface it in the resumed prompt. We stripped step output and filtered `scriptSteps` so only subjects already visible verbatim (handling clipped `…` prefixes and JS/JSON string escapes) in the model's own `code` input or returned `output` ever enter the ledger.

## Where we landed, and what's still open

PR #105 ships the combination that earned its keep: **Hybrid cross-thread retrieval** (`recall_evidence` + `read_history` + `query_memory`), **Phase 2 Postgres fixes** (per-message `occurred_at`, 1,000-thread `until`-aware search window, exclusion-safe OR fallback, wider tool search text), **deterministic `<coding-ledger>`**, and **Track B in-thread compaction** (bounded 4k Observer tail, deferred mid-turn reflection, pre-hashed files).

Two honest caveats remain:

- **Track B isn't activated by BEAM.** Even on the 1M split, each BEAM session fits inside a single Observer batch, so Track B's 4k continuity tail and deferred mid-turn reflection are currently verified by unit and session tests (79/79 passing) rather than a live multi-hundred-turn coding longevity benchmark (10 / 100 / 500 turns).
- **Zero-lexical-overlap queries remain unsolved by design.** The 25 remaining failures in `run-retrieval.ts` are predominantly strict zero-lexical-overlap cases and multi-hop/giant-thread needles—consciously left out until we decide whether an optional flagged embedding layer is worth the footprint.
