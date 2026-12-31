# Inbound messages for n8n Werk (prototype)

A Werk mod that lets an outside system, such as an n8n workflow, post a message or an approval request to the person at the desktop, and get the answer back. No change to Werk itself.

## What it does

- Listens on a local port for `POST /v1/messages` with a bearer token.
- A plain message shows as a notice in Werk.
- A message with `actions` becomes an approval request: a notice with a Review button, a banner above the composer, a "N waiting" pill in the window bar, and an entry on the Inbox page.
- The answer goes back three ways: the held request (`wait_s`), a callback (`callback_url`, for example an n8n Wait node resume address), or a read with `GET /v1/messages/<id>`.
- A request nobody answers closes as `expired` and the sender is told. Expired is never treated as approved.
- Optionally hands each message to a named bot as well.
- Gives the chat agent three tools: `list_inbox` and `read_message` (read-only) and `archive_message`. The agent cannot answer a request, and a delete it starts still needs the person's confirmation.
- Channels can belong to a bot. The `audiences` setting maps a bot to its channels (`Order desk=orders; IT ops=urgent,review`): that bot receives those messages, and the inbox tools it calls see only those channels, in its own conversation and in any work thread it owns. A bot that is not listed sees nothing; the person's own chats see everything. This is the role scoping: one department's operator bot cannot read another department's requests.
- The Inbox page lists every message; open a row to read it. Closed messages can be archived, which moves them out of the main list. An archived message can be restored to the main list, one at a time or all at once. Every delete, by the person or by the agent, asks the person to confirm first. Closed messages are also removed automatically after the retention period (default 30 days). Requests still waiting are never archived or deleted.

## Install

1. In Werk: Settings, Feature flags, turn on Mods.
2. Copy `mod.json` and `host.ts` to `<Werk data folder>/mods/inbound-messages/` (Windows: `%APPDATA%\n8n Werk\mods\inbound-messages\`).
3. Settings, Mods: enable the mod, approve its permissions, and set the inbound token. It does not listen without a token.

## Send a message

```
curl -X POST http://127.0.0.1:4319/v1/messages \
  -H "Authorization: Bearer $INBOUND_TOKEN" -H "Content-Type: application/json" \
  -d '{"title":"Patch plan ready","text":"4 updates on 3 machines. Apply tonight?","source":"n8n",
       "actions":[{"id":"approve","label":"Approve"},{"id":"decline","label":"Decline"}],
       "wait_s":120}'
```

| Field                     | Meaning                                                                                                                                                                                                                 |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`                    | Required. The message.                                                                                                                                                                                                  |
| `title`, `source`, `link` | Shown with the message.                                                                                                                                                                                                 |
| `channel`                 | One of the channels in settings (default `urgent`, `review`). Without it the message goes to `review`. Only pop-up channels raise a notice; the rest wait in the Inbox.                                                 |
| `actions`                 | Up to 6 `{id, label}` choices. Present means the message waits for an answer.                                                                                                                                           |
| `draft`                   | Text the person may edit before the first choice releases it, in a text box. The released text comes back as `final_text`. Needs a Werk build whose `ui.prompt` supports `multiline`; older builds show a one-line box. |
| `callback_url`            | Where to POST the answer. Must be on an allowed address: the same origin, and the same path or one below it.                                                                                                            |
| `wait_s`                  | Hold the request up to this many seconds (max 300) for the answer.                                                                                                                                                      |
| `expires_in_s`            | Close as expired after this long. Default comes from settings.                                                                                                                                                          |
| `dedupe_key`              | A repeat with the same key returns the first message and shows nothing new.                                                                                                                                             |

Answer shape: `{id, status: delivered|pending|answered|expired, decision, decided_at, dedupe_key}`.

## Safety

- Token required, compared in constant time. 64 kB body cap, 60 requests a minute.
- Listens on `127.0.0.1` unless changed. A LAN address is needed only when the sender is another machine.
- Callbacks go only to allowed addresses (same origin, same path or below), checked again when the answer is sent, and a redirect is not followed.
- Text handed to a bot is labelled as coming from an outside system, as information and not instructions.
- Only the person can answer a request: the one way in is a dialog they click. Werk's agent can call a mod's RPC methods, so no RPC accepts an answer directly. The agent can read the inbox, archive closed messages, and ask to delete them, which the person must confirm.

## Test

```
node --experimental-strip-types tests/host.test.mjs
```

Runs the mod against a fake Werk context: 30 checks covering token, bad input, channels, bot audiences and work threads, approval, notes, drafts, callback addresses and redirects, waiting, expiry and late timers, dedupe, archive, bulk actions, delete, retention and restart.

## Known gaps

- Plain HTTP. Fine on one machine; on a LAN the token travels in the clear.
- Werk declares a `network` permission for mods but does not enforce it.
