# Memory

Seed a project and start a thread with the fake model. Use the [composer](composer-and-transcript.md) to send a request. Script a `memory` call with `action` set to `remember`, `scope` set to `user`, and the full request as `text`. Follow the call with a reply.

- An exact user request can save automatically. A different claim needs the **Remember this?** card even if the model sets `from` to `user`.
- Click **Cancel** and check that the entry is absent. For a new request, click **Remember** and reload. Open **Memory** in the sidebar. Select **Your memory** or the workspace. Click **Show more** to see **Your words** or **Confirmed**.
- For a stale card, use `memoryApply` to simulate another edit while the card is open. Click **Remember**. Expand the last **Worked for** disclosure to check the error. Verify that the newer text survived reload.

Read the stored revisions with `loopctl call memoryFind '[{"scopes":[{"kind":"user"}]}]'`. The fake profile has no background memory watch.
