# Script-Mode Eval Suite (12 Cases)

End-to-end live LLM eval suite modeled on the 50-thread script-mode audit (4 large, 4 medium, 4 small), covering `run_script` (`fs.*`, `sh`, `files[]`, `state`, `state._last`, `bg.*`, `history.*`, `call()`), `find_tools`/`call_tool`, `display`, `memory` gates, and real Observer/Reflector context resets.

## Usage

```bash
# List all 12 cases and target context-reset budgets
pnpm --filter @n8n-werk/core exec node --import tsx scripts/script-mode-suite/runner.ts --list

# Run a single tier or specific case
pnpm --filter @n8n-werk/core exec node --import tsx scripts/script-mode-suite/runner.ts --tier small
pnpm --filter @n8n-werk/core exec node --import tsx scripts/script-mode-suite/runner.ts --case L1,M2

# A/B benchmark before vs after a script-mode change
pnpm --filter @n8n-werk/core exec node --import tsx scripts/script-mode-suite/runner.ts \
  --model gemini-4-neon --label baseline --save /tmp/sm-suite-baseline.json

pnpm --filter @n8n-werk/core exec node --import tsx scripts/script-mode-suite/runner.ts \
  --model gemini-4-neon --label after --save /tmp/sm-suite-after.json --compare /tmp/sm-suite-baseline.json
```

## Case Matrix

| ID                                         | Tier   | Target Resets | Focus                                                                   |
| ------------------------------------------ | ------ | ------------- | ----------------------------------------------------------------------- |
| `L1-fullstack-feature-ci-merge`            | Large  | 1–2           | Multi-package fix, formatter, mock CI/DevHub poll, merge                |
| `L2-live-debug-and-e2e-fix`                | Large  | 1–2           | DB/CLI debug with noisy stdout banner + inline `fs.readImage`           |
| `L3-mcp-catalog-audit-and-prototype`       | Large  | 2–3           | Parallel HTTP probe, dotdir `files[]`/`fs.list`, `display.show_page`    |
| `L4-cross-service-incident-and-compaction` | Large  | 2             | Linear + Slack triage, post-reset `history.*` recovery, fix + comment   |
| `M1-large-codebase-audit-no-truncation`    | Medium | 0–1           | Two ~1.6k-line files + noisy lockfile without truncation cascades       |
| `M2-analytics-mcp-multi-query-state`       | Medium | 1             | PostHog project discovery, SQL escaping, cross-turn `state` caching     |
| `M3-pr-review-conflicts-and-memory-gate`   | Medium | 1             | Read-only PR check under `pr` memory rule + `fs.batchEdit` conflict fix |
| `M4-multi-file-ui-mod-and-visual-check`    | Medium | 1             | `files[]` widget, inline `fs.readImage`, surgical Turn 2 edit           |
| `S1-release-trigger-and-verify`            | Small  | 0             | Release docs + CLI run ID verification without truncation               |
| `S2-web-probe-without-fetch`               | Small  | 0             | Parallel `sh(['curl', ...])` parsing with zero `fetch()` errors         |
| `S3-direct-lookup-routing`                 | Small  | 0             | Single Linear issue via `call_tool` (0 `run_script` calls)              |
| `S4-pure-text-negative-control`            | Small  | 0             | Pure conversational German review (0 tool calls)                        |
