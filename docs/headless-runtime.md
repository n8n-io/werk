# Headless Loop for CI (local prototype)

Distribute one **private** GHCR filesystem image per successful `main` revision: `ghcr.io/n8n-io/loop-headless:sha-<40-character-git-sha>`. Start with Linux amd64, glibc and Node 24.21.0. The consumer provides Node and its checkout tools. Extract `/opt/loop` intact, including pnpm symlinks. This scratch image is not a runnable service.

The desktop release ships installers. The cloud Dockerfile builds a web client and shell environment. Neither is needed here. This package includes server and shared TypeScript sources, skills, loaders and installed dependencies, not a Git checkout. Treat access to it (including any cached runner image) as access to that private code.

For instructions on invoking Loop in CI, see the [CLI contract](cli-ci-contract.md).

## Try it locally

From the Loop root with Docker:

```sh
docker build --platform linux/amd64 -f apps/server/Dockerfile.headless \
  --build-arg REVISION="$(git rev-parse HEAD)" -t loop-headless:prototype .
bash apps/server/scripts/smoke-headless.sh
```

The smoke test extracts into a fresh, offline, non-root Node container, starts the stock HTTP server, checks `/healthz` and waits for clean shutdown. No provider or registry credentials required.

[cat-bot #207](https://github.com/n8n-io/cat-bot/pull/207) runs its own HTTP entry point from `LOOP_DIR`, not `main.ts`. It resolves `tsx` there and loads `packages/host/raw-loader.mjs`. Alongside the host, sandbox, core and protocol indexes it imports server `http.ts` and `no-app.ts`, host thread-bundle export/import and thread handlers, and protocol `host-api/run-digest.ts`. A server binary alone would break it.

Before bumping the pin, run the consumer's `loop-experiment.e2e.test.mjs` with `LOOP_E2E_DIR` set to the extracted root, from that directory with both loaders. The fake provider exercises pricing, export, secret redaction, reimport and continuation. [LAB-4531](https://linear.app/n8n/issue/LAB-4531) would remove the need for the export workaround, not replace the usage ledger or all internal imports.

## Proposed rollout (not enabled)

1. On trusted `main` pushes only, after existing CI passes, build from a clean checkout of `github.sha`, smoke-test and push **that same image**. Use only `contents: read` and `packages: write` on the producer job, signing in to `ghcr.io` with `github.actor` and `GITHUB_TOKEN` via stdin. Link to `n8n-io/loop` via the source label. Keep visibility private; verify organization creation policy and inherited access. Never overwrite a published SHA tag on rerun: serialize per SHA, verify the existing revision and reuse its digest. Keep pinned digests available.
2. In the package settings, under **Manage Actions access**, grant **Read** separately to `n8n-io/runner-images` and `n8n-io/cat-bot`. These are repository grants, not workflow allowlists. Check which workflows and runner pools could expose the package before granting access. No PAT, GitHub App key or cross-repo source permission. Test pulls from both repositories and denial elsewhere before rollout.
3. Each trusted fetch job requests `packages: read` and uses its own `GITHUB_TOKEN` (add `contents: read` for its own checkout if needed). Use temporary Docker credentials, pull by digest, verify the revision label and platform, then extract with `docker create` and `docker cp` as in the smoke test. Don't pass credentials to the agent or bake them into BMI. Confirm how Blacksmith accepts the payload or ephemeral secret before enabling remote builds.
4. BMI can prewarm an independently selected published revision and record SHA, digest, platform and Node version without reading cat-bot's lock. Only cache on runners restricted to authorized workloads. cat-bot owns the exact SHA and digest (tags are mutable). On mismatch or absence, fetch the pinned artifact into a fresh directory; fail if unavailable, never substitute latest. Prove the cold path first. The current source-cache marker and installer need consumer-side changes.

## CI priorities

Following the [workload classification RFC](https://app.notion.com/p/4345b6e0c94f81ecab06df6138ef23b0) and [throughput RFC](https://app.notion.com/p/4355b6e0c94f81fabfe2c69802a34c36): keep macOS checks and real Postgres tests parallel and immediate. Neither verifies the extracted package. Keep publishing off the PR path; BMI warming can wait because cache misses work independently. Keep desktop releases independent.

Measure passing p50/p90, cost and avoided installs before splitting jobs. First try overlapping lint and boundaries with Turbo on the same installed workspace and reusing the dependency layer on Linux. Compare Blacksmith Linux capacity for Postgres and packaging without dropping macOS coverage. Track package size, cold fetch time and BMI hit rate before adding more platforms or pruning root dev dependencies.
