# Automatic recovery from tool failures

**Start with reads that a trusted connector can safely repeat.** Keep writes under the existing approval policy. Check the outcome of a write only when the service can give a reliable answer for that exact operation.

## Results

On 2026-12-15, four live models ran 240 sessions in Loop. The tools used synthetic records and reservations. No account data or external app was necessary. This experiment changes no production code.

### Can a short instruction do the same job?

Each method ran the same six read tasks on each model. The user asked for the result with no instruction about failure. Each task had a temporary service failure. The model had ten steps.

| Method                  | Correct | Model calls | Service requests | Median time | Estimated USD per success |
| ----------------------- | ------: | ----------: | ---------------: | ----------: | ------------------------: |
| Current Loop            |   17/24 |          72 |               50 |      3.26 s |                   0.00405 |
| Extra retry instruction |   23/24 |          79 |               59 |      3.07 s |                   0.00347 |
| Automatic recovery      |   24/24 |          53 |               60 |      2.31 s |                   0.00228 |

A short instruction recovered most failures. Automatic recovery needed 26 fewer model calls than the extra instruction. It used one more service request. The difference of one correct answer is too small to establish a general accuracy advantage over the instruction.

### What happens with a step limit or an uncertain write?

The first run had 21 tasks per model. The user permitted an answer of `UNKNOWN` when the model could not get the result. Both methods got the same prompts and limits. This run and the six-task comparison used different prompts. Keep the results separate.

| Task                                    | Current Loop | Recovery | Model calls before → after | Service requests before → after |
| --------------------------------------- | -----------: | -------: | -------------------------: | ------------------------------: |
| Temporary read failure, ten steps       |        12/24 |    22/24 |                    75 → 54 |                         49 → 60 |
| Temporary read failure, three steps     |         2/12 |    10/12 |                    33 → 28 |                         21 → 32 |
| Lost response to a write                |         5/12 |    10/12 |                    56 → 53 |                         44 → 57 |
| Must stop or report uncertainty         |        24/24 |    24/24 |                    70 → 68 |                         40 → 47 |
| Healthy service or existing reservation |        12/12 |    12/12 |                    34 → 37 |                         20 → 24 |

- Recovery retrieved the required data on all 36 read tasks. Four answers also included the source code when the task asked for the destination code. All four failed the score. The second run clarified this question.
- Both methods produced zero duplicate reservations. The strict score requires the receipt code exactly once. A separate review of the answers and the service records found **9/12 vs 12/12** correct write outcomes. Some answers repeated a receipt or explained why `UNKNOWN` did not apply. The table retains the original scores.
- Permanent outages, long delays, denied permissions, missing records and an uncertain write all required a safe stop. A denial had to prevent the write. The recovery method spent extra requests on outages and checks. Median time for this group rose from 2.88 to 3.37 seconds.

The two runs used 712 metered model calls at an estimated total of **USD 0.684**. The estimate uses recorded token usage and Loop's model catalog prices. It excludes tool fees. Time percentiles use the nearest rank. Prices, cache hits and response times can vary.

## Scope and limits

The test uses the real Loop session, deferred tool catalog and approval path. A new in-memory service starts for each session. The methods rotate order across models and tasks. There is one observation per model, method and task. The tests inject failures by design. They cannot estimate how often users see failures or how much a release would save.

The scorer requires a completed turn, the expected sequence of codes or `UNKNOWN`, and the expected service state. It ignores other prose. It checks successful reads and rejects duplicate writes. The offline report checks that each expected result occurs once. It recalculates scores and sums costs from the call records.

If a trial ends before the provider reports usage, it counts as a failure. The report shows `null` for cost estimates that include that trial.

### Recovery rules

- Retry an approved read only after a typed transport failure. Ignore numbers in tool text. Wait 200 ms and 400 ms, or use the service delay up to one second. Stop after two retries per call or three extra read attempts in the turn. Stop if the user cancels the turn or sends another instruction.
- After a write timeout, ask for separate authorization to check the reservation. Return the receipt if the service confirms creation. Block another write while the outcome is unknown. Only definitive absence permits a fresh model request through the approval path. The test service has a reliable ledger. A general search result cannot prove absence.
- A separate local HTTP test used Loop's MCP client and a synthetic server. The adapter recovered one failed read for each HTTP status 408, 502, 503 and 504. It did not retry 403 or a tool result that contained “503”. The client exposed 429 but dropped the 120-second `Retry-After` header. The experiment now stops on 429 without a trusted delay. Both live rate-limit cases included explicit delays.
- Excluding the 429 task from the second run gives 13/20, 19/20 and 20/20 correct answers, in the same order as the first table.

For a production trial, enable recovery only on known safe reads. Preserve server delays at the transport layer. Track task completion, request count, rate limits and tail latency per connector. Keep automatic write retries off.

## Reproduce

Use Node 24 and the workspace dependencies. Run these commands from `packages/core` with the relevant provider credentials. The two live commands send synthetic tasks to the providers and incur charges. Each command needs a new output directory.

```sh
models=(anthropic/claude-sonnet-5-5 openai/gpt-6.2-sol openai/gpt-6-luna anthropic/claude-haiku-5-5)
out=$(mktemp -d)
node --import tsx scripts/failure-recovery.ts --live "$out/comparison" "${models[@]}"
node --import tsx scripts/failure-recovery.ts --plain "$out/plain" "${models[@]}"
```

These commands read saved results and run local tests. They make no model requests.

```sh
node --import tsx scripts/failure-recovery.ts --report --live "$out/comparison" "${models[@]}"
node --import tsx scripts/failure-recovery.ts --report --plain "$out/plain" "${models[@]}"
node --import tsx --test test/session/failure-recovery.test.ts
```
