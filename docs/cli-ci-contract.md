# RFC: One unattended Loop turn for CI

**Proposal:** extend the shared host’s existing `loop -p` command. Conveyor can ask a pre-flight question without standing up a server. A longer [cat-bot job](https://github.com/n8n-io/cat-bot/pull/207) can also keep a desktop-importable thread and a cost ledger without a save dialog. No separate runner or HTTP API.

```sh
loop --local --data-dir "$(mktemp -d)" --cwd ./checkout \
  --model bifrost/vertex/claude-opus-5-5 --effort high --policy read-only \
  --one-shot --max-steps 30 --output json \
  --export-session run.loopthread --usage-file calls.jsonl < prompt.txt
```

Use an isolated data folder in CI. The host still saves a real thread, settings and credentials. For pre-flight, choose a fast model, send the evidence on stdin and omit both artifacts if not needed. A sub-five-second response is a target, not a measured guarantee.

`--one-shot` skips the title and final memory observation for the initial turn only. It keeps mid-turn compaction and waits for an in-flight observation on normal completion. [One reported Poke](https://github.com/n8n-io/cat-bot/actions/runs/49414455590) spent $0.51 and ~16 seconds on a final observation with no next turn. Ordinary runs and resumed turns retain the host defaults. `--max-steps` limits parent steps for this turn, not retries or child calls.

## Result v1

`--output json` writes one object; `stream-json` ends with `cli.result`. Read `schemaVersion`, `sessionId`, `model`, `status`, final `text`, `usage`, `durationMs` (turn only), `artifacts` and nullable `error`. Ignore extra fields. JSON retains `events`; stdout and host data are **not redacted**.

- **0** completed; **1** failed; **2** invalid configuration or setup (null IDs); **3** step or context limit; **130** cancelled or interrupted. Previously all failures returned 1. Check nonzero, not equality with 1.
- Paths resolve from the invoking directory. After a terminal event, try both files independently even on failure or graceful cancellation. Only successful paths appear in `artifacts.session` and `artifacts.usage`. A write error fails an otherwise successful run. A hard kill cannot guarantee output.
- Session export uses desktop’s secret scrubber and native `.loopthread` format. Review personal data and attachments before sharing. The local CLI writes the file, never a remote caller.
- Usage JSONL is the host’s v1 ledger, one row per recorded provider attempt for this thread through the terminal event, including memory and subagents. `usage` separates uncached input, cache reads/writes and output (including reasoning). `price` lists USD per million tokens and any tiers; `cost.total` is USD, `cost.estimated` flags fallback rates. Null cost means unknown. The result sums known rows in `usage.knownCostUsd`; `usage.costUsd` is null if any cost is unknown. Use `--one-shot` to avoid background work after the result.

**Review:** accept the differentiated exits and failure on requested artifact errors? Keep one-shot opt-in for resumable `-p` threads? An older attached host rejects the new run options; use a matching host or a fresh data folder.
