# Comparing script runtimes

Use **turn_completed** for outcomes and **tool_called** for how the work was done. These are existing analytics events, subject to the same telemetry settings. Dev builds default to no analytics export. The new fields contain counts, sizes, timings, flags and language choices, not scripts, paths or results.

## Turn cohorts

- Group by `script_runtime_selected` at turn start. Include turns with zero scripts. Compare like models, effort, app versions, platforms and workloads. Keep failures and cancellations visible.
- Compare against `script_runtime_offered` (the preferred language in the loaded script tool). A missing value means no script tool was observed. Restrictions or missing dependencies can leave only JavaScript available. An offered alternative still allows JavaScript.
- The three language call counts cover foreground scripts with execution metadata, not background launches, validation failures or subagents. A JavaScript call under Python or Luau is not necessarily a failed fallback: edits, shell and service calls need JavaScript.
- Compare median and p95 duration, total active time per comparable workload, cost and tokens. Active duration removes the union of approval intervals, including open approvals at cancellation. It still includes external waits, and concurrent work can happen during approval. First tool time is the first tool-start announcement, not completion.
- Model call count covers main-loop generation attempts including retries, not auxiliary or subagent requests. Script errors and outer script deadlines are separate: a deadline can return useful partial logs with a successful tool outcome. Interpreter errors count as errors.

## Per-call diagnostics

Filter tool_called to run_script with script_runtime present. Split by is_subagent. Script bytes are UTF-8 source bytes excluding file payloads. Output bytes measure the formatted tool output before runner truncation. Read, list and search counts are attempts. Host lookup milliseconds sum those calls, including waits and overlaps. Do not subtract them from wall time to infer CPU time.

Cold start means a new JavaScript VM context, Luau worker or Python pool, not necessarily a new Python process. Setup time includes VM preparation or pool checkout and restoration where applicable. State restored means a previous snapshot loaded, not that the script used it. State bytes are saved snapshot size, not memory consumption. Missing measurements are unknown, not zero.

Local thread history stores the preference on changed turn runtime stamps, the offered language and model count on turn finish, and script metrics on tool finish. Older records lack these fields. Product telemetry does not establish task correctness or causal speedups: use matched benchmarks with independent correctness checks.
