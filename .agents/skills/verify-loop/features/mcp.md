# MCP thread follows

Use the isolated SDK fixture only. Start `pnpm --filter @n8n-loop/mcp exec tsx test/events-fixture.ts` as a background job. Use the loopback URL printed by this run; it changes every time.

1. Launch and seed `demo` with the fake profile. Set up the fixture via `pnpm loopctl call mcp '[{"type":"mcp.save","name":"fixture","config":{"url":"<loopback URL>","headers":{"Authorization":"Bearer test-local"}}}]' --task t`. Check the snapshot shows Fixture Connected.
2. Script `call_tool` for `loop.loop_mcp` with `action: events`, then `action: follow`, using the event, arguments and notices from `input` in `packages/host/test/thread-follows.test.ts` with `name: fixture`. Script a short confirmation. `send` the follow request. Expand `3 read-only tools` and `All filters and permissions` (role `DisclosureTriangle`), then click `Follow in this thread`. Check the item appears once after `wait-settle`, then again after `reload`.
3. Script the fixture's response tool with the seeded item key and exact user text, then a short confirmation. `send` that text and check that the app still asks for approval under Auto. Check the prompt, exact reply and `Request details`; there should be no standing permission checkbox. Click `Send reply`, `wait-settle`, and inspect `requests` for `recorded: true` and the transcript for the completion. The standalone fixture emits it on answer.
4. Script `loop_mcp` with `action: unfollow` and the same name, event and arguments. Send the stop request, click `Stop following`, and verify the tool result in `requests`. Save evidence, clean up the desktop and stop the fixture job.

This verifies the UI and approval path, not the model's ability to infer a notice configuration. Use the host integration tests for disconnection, access loss and replay.
