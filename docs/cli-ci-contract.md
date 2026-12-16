# RFC: One unattended Loop turn for CI

**Proposal:** extend the shared host’s existing `loop -p` command. Conveyor can ask a pre-flight question without standing up a server. A longer [cat-bot job](https://github.com/n8n-io/cat-bot/pull/207) can also keep a desktop-importable thread and a cost ledger without a save dialog. No separate runner or HTTP API.

```sh
loop --ephemeral --cwd ./checkout \
  --model bifrost/vertex/claude-opus-5-5 --effort high --policy read-only \
  --max-steps 30 --output json \
  --export-session run.loopthread --usage-file calls.jsonl < prompt.txt
```

`--ephemeral` implies `--local --one-shot`. Pass a prompt with `-p` or on stdin. The temporary project disables long-term memory. Workspace instructions such as `AGENTS.md` and mid-turn context compaction still apply. It boots a private host without a socket, ignores `LOOP_DATA_DIR` and rejects `--data-dir`. Supply model configuration and credentials at invocation; saved connections and settings are not loaded. Thread state stays in memory; temporary host files (including blobs) are removed on graceful exit, not guaranteed after a hard kill. Only an exported bundle can be resumed by importing it. This is not a sandbox: workspace edits and requested files survive. Omit `--ephemeral` to keep a resumable thread, settings and credentials.

For pre-flight, choose a fast model, send the evidence on stdin and omit both artifacts if not needed. A sub-five-second response is a target, not a measured guarantee.

`--one-shot` skips the title and final memory observation for the initial turn only. It keeps mid-turn compaction and waits for an in-flight observation on normal completion. [One reported Poke](https://github.com/n8n-io/cat-bot/actions/runs/49414455590) spent $0.51 and ~16 seconds on a final observation with no next turn. Ordinary runs and resumed turns retain the host defaults. `--max-steps` limits parent steps for this turn, not retries or child calls.

With `--local --one-shot`, a newly booted host uses the `on-demand` catalog policy: bundled rates when it has no cache and knows the price, existing caches with normal expiry, and one network lookup only if the requested model is unpriced. These bundled rates can lag models.dev. Attached hosts keep their own catalog policy.

## Offline benchmark

```sh
pnpm --filter @n8n-loop/cli build && node --import tsx scripts/bench-one-shot.mjs
```

Seven alternating trials each for persistent and ephemeral one-shot runs, fresh processes, isolated homes, one localhost SSE response each. The script validates the native session and ledger and reports median time from launch to request, first answer on stdout, `cli.result` with both files, and exit. `shutdown` measures result to exit. The catalog fixture returns HTTP 503 after 200 ms, not real network latency. Set `CATALOG_MS=0` for immediate failure or `BASELINE` to the absolute path of another built `loop.mjs` to alternate builds.

## Result v1

`--output json` writes one object; `stream-json` ends with `cli.result`. Read `schemaVersion`, `sessionId`, `model`, `status`, final `text`, `usage`, `durationMs` (turn only), `artifacts` and nullable `error`. Ignore extra fields. JSON retains `events`; stdout and host data are **not redacted**.

- **0** completed; **1** failed; **2** invalid configuration or setup (null IDs); **3** step or context limit; **130** cancelled or interrupted. Previously all failures returned 1. Check nonzero, not equality with 1.
- Paths resolve from the invoking directory. After a terminal event, try both files independently even on failure or graceful cancellation. Only successful paths appear in `artifacts.session` and `artifacts.usage`. A write error fails an otherwise successful run. A hard kill cannot guarantee output.
- Session export uses desktop’s secret scrubber and native `.loopthread` format. Review personal data and attachments before sharing. The local CLI writes the file, never a remote caller.
- Usage JSONL is the host’s v1 ledger, one row per recorded provider attempt for this thread through the terminal event, including memory and subagents. `usage` separates uncached input, cache reads/writes and output (including reasoning). `price` lists USD per million tokens and any tiers; `cost.total` is USD, `cost.estimated` flags fallback rates. Null cost means unknown. The result sums known rows in `usage.knownCostUsd`; `usage.costUsd` is null if any cost is unknown. Use `--one-shot` to avoid background work after the result.

**Review:** accept the differentiated exits and failure on requested artifact errors? Keep one-shot opt-in for resumable `-p` threads? An older attached host rejects the new run options; use a matching host or a fresh data folder.
