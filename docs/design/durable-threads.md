# Durable threads

A thread keeps going through crashes, restarts, sleep, lost connections and slow models, on any device. No finished step is lost, no message is lost or run twice, and no device overwrites another.

## The idea

**A thread is an append-only log. One owner at a time appends to it. Everyone else leaves messages in its inbox.**

```mermaid
flowchart LR
    P[People, phones, bots] -->|put| I[Inbox]
    I -->|take in| O[Owner: the process running the agent]
    O -->|append each step| L[Log]
    L -->|read| P
```

## What is stored

Three Postgres tables beside the ones that hold conversations, each separated by account with Row-Level Security (migration 19):

| Table                | Holds                                                                                                     |
| -------------------- | --------------------------------------------------------------------------------------------------------- |
| `thread_runs`        | One row per thread: `owner`, `owner_until`, `state`, `tries`, `place`, `next_seq`, `last_at`              |
| `thread_log_entries` | One row per saved step: `seq`, `owner`, `kind`                                                            |
| `thread_inbox`       | One row per message, answer or stop: `message_id`, `message`, `held`, `stops`, `taken_by` (a step), `pos` |

- `owner`: `<host>/<process>/<run>`, new for every `take` and never used again.
- `state`: `idle`, `running`, or `waiting` for an answer from the user.
- `tries`: how many times the thread was taken since something new arrived.
- `place`: the computer that has its files, or `cloud`.
- `held`: a queued message, kept for later. It neither starts a run nor holds up the end of one. Sending it puts the same id again, without `held`.
- `taken_by`: items stay after a step took them in, so the same message sent again is recognised.

What a step says is not in `thread_log_entries` but in `thread_journal`, the table that already held a running turn's steps, written in the same transaction. When a turn ends, its owner folds the journal into the saved conversation, as before. So search, memory, sync, rewinding and export read what they always read, and nothing is stored twice.

On a computer that keeps files instead of a database, the same rules run over `threads/runs/<id>.json` and the thread's journal file.

## The operations

Each is one transaction that locks the thread's row, asks the rules in `run-rules.ts` what may happen, and saves the answer. Those rules are plain functions, and every storage type uses the same ones. The time is the database's.

| Operation                  | Does                                                                                                                                                                                                |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `put(item, place)`         | Adds to the inbox and sets `tries` to 0. An id that is already there or was taken in changes nothing. A stop with nothing running is dropped                                                        |
| `take(owner, place)`       | Only at its `place`, with nobody owning it, under 5 `tries`, and with something to do. Gives the thread to `owner` for 30 seconds and counts a try                                                  |
| `renew(owner)`             | 30 more seconds, every 10 seconds, even after the time ran out if nobody took over. Says whether something waits in the inbox                                                                       |
| `append(owner, seq, step)` | Refused unless `owner` has the thread and `seq` is next. Saves the step, removes the inbox items it took in and renews, all or nothing. `finish` ends the run, and is refused while something waits |
| `quit(owner)`              | Lets go in the middle of a run when the app closes, and gives the try back                                                                                                                          |

An `append` sent again by the same owner is told it was saved, even when that step ended the run. That check comes before the one for ownership.

The whole conversation is replaced only by the thread's owner or, with nobody owning it, by someone who saw its latest version. Reading needs no ownership and changes nothing.

## The states

| State     | Operation                                         | Then      | `owner` | `tries` |
| --------- | ------------------------------------------------- | --------- | ------- | ------- |
| any       | `put`                                             | same      | same    | 0       |
| `idle`    | `take`, inbox not empty                           | `running` | new     | +1      |
| `running` | `take`, nobody owns it                            | `running` | new     | +1      |
| `running` | `append`                                          | `running` | same    | same    |
| `running` | `append` with a question                          | `waiting` | same    | same    |
| `waiting` | `append` with the answer                          | `running` | same    | same    |
| `waiting` | `take`, nobody owns it and the inbox is not empty | `running` | new     | +1      |
| `running` | `append(finish)`                                  | `idle`    | none    | 0       |
| `running` | `quit`                                            | `running` | none    | -1      |

Whoever asked a question keeps the thread while it waits, because the turn is still in its memory. If it dies there, the thread stays put until somebody writes.

## The loop

```
put the message, take the thread
save the message as the turn's first step
repeat
  wait until everything so far is saved
  ask the model                          → append the reply
  for each tool call:
    if it needs the user                 → append the question, wait, append the answer
    wait until everything so far is saved
    run the tool                         → append the result
until the reply asks for no tools
save the conversation, append(finish)
if finish was refused, start again with the next message
```

**One rule makes it durable: nothing starts until the step before it is saved.**

- `finish` looks at the inbox and lets go of the thread in one transaction, so a message can't slip in unseen.
- Messages, answers and stops from any device go through the inbox. An answer or a stop reaches the running turn at once when a change event arrives, or within the 10 seconds between renewals. A message waits for the turn to end.
- A message typed on the computer that runs the turn can still steer it. It leaves the inbox with the step that took it in.

## Picking up after a cut-off

A cut-off run is a thread that is `running` with nobody owning it. A host looks for those, and for messages nobody took in, when it starts and every 30 seconds. It takes the thread, reads the steps that were saved, and:

| The steps end with                 | Then                                                                        |
| ---------------------------------- | --------------------------------------------------------------------------- |
| A message, or the results of tools | The model goes on from there                                                |
| A tool call without a result       | The model is told it was cut off, may have taken effect, and to check first |
| A question without an answer       | The model is told the call never ran. It can ask again                      |
| A message still in the inbox       | It is answered                                                              |

A late answer to a question that was closed this way does nothing.

- **On a computer**, the desktop app and the CLI hold a lock on their data folder, so only one runs at a time. Whoever gets the lock knows the last one is gone, and takes its threads over at once.
- **In the cloud**, a server looks across all accounts every 30 seconds and opens the ones with work. That one query sees accounts, places and times, and returns only account ids. Two servers may both look; only one gets the thread.
- **Limits:** it stops after 5 tries, or when the thread was cut off more than an hour ago (24 hours in the cloud). The thread then shows **Continue**, which is a new message and starts the count again.
- **Queued messages** come back after a restart. They go out in order, unless the last turn failed or was stopped; then they wait for the user, as before.

## Losing the thread vs losing the connection

- **Lost the thread:** a laptop sleeps, and another device takes over. When it wakes, its next `renew` or `append` is refused. It stops the turn, reports nothing more from it, forgets its copy and reads the thread again. If nobody took over, it goes on.
- **Lost the connection:** a step is sent again for up to 30 seconds. After that the turn stops before its next step, and is picked up once storage can be reached.

## Waiting for a model

- **4 minutes of silence** ends a try, before or during a reply. That is under the 5 minutes Node allows. Time spent in Werk's own Claude CLI queue doesn't count.
- **One more try** after silence, a provider's timeout or a slow overload, even when quick failures were retried before it. Quick failures get up to two. Waits vary by 25% so clients don't return together.
- If it still fails, the error names the model.

## Upgrading

- The migration only adds tables. Going back to an older version leaves them unused.
- A thread needs no conversion: its row is made the first time something is put in its inbox.
- **An older app with a new server** can't write to a thread while a run has it. Its lease and a run keep each other out.
- **A new app with an older server** uses that server's leases and journal, so one device at a time still holds. Its inbox is then only in memory, and it doesn't pick threads up.

## What it can't promise

- **That a tool ran exactly once.** A command cut off mid-flight may have taken effect. Werk never repeats an interrupted tool blindly; it tells the model to check state first.
- **That a run stops the instant it loses the thread.** A tool already running may finish locally; its result is refused by storage.
- **The reply being streamed at the moment of a crash.** It is asked for again.
- **That a message sent to another device shows there at once.** It waits in the inbox until the turn that is running ends.
- **Offline multi-master merge for signed-in cloud accounts.** Local-only desktop runs use embedded Postgres and work 100% offline. Signed-in multi-device accounts use Cloud Postgres as the single source of truth (surviving transient 30s drops, not arbitrary offline divergence).

## Why this shape

| Choice                                   | Why                                                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The database refuses old owners          | A paused process can't know it was paused, so checking first isn't enough ([Kleppmann](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)) |
| Fresh `owner` per `take`                 | Makes delayed writes or releases from an earlier run mathematically unable to touch a later run                                                                     |
| Numbered steps                           | Saving one is a small insert, a repeated one is recognised, and none can be overwritten                                                                             |
| `finish` looks at the inbox itself       | A message can't arrive between the last look and letting go                                                                                                         |
| Saved results, never re-run steps        | A model gives a different answer each time, so replaying code can't rebuild a run                                                                                   |
| One inbox for everything                 | Steering, approvals, answers, stop and new messages need the same promise: kept, ordered, and used once from any device                                             |
| The data folder's lock as proof of death | A restart takes over at once, with a lock that was already there                                                                                                    |
| One set of rules for every storage type  | One place to get them right, and to check them                                                                                                                      |

## Compared with the others

From reading their source on 2026-12-24.

|                 | One writer                                | Continues by itself                        | Across devices           |
| --------------- | ----------------------------------------- | ------------------------------------------ | ------------------------ |
| Codex           | File lock                                 | Yes, in its background server              | One computer             |
| OpenCode        | Claim saved at start                      | Yes, up to 10 tries                        | One server               |
| T3 Code         | Named owner on queued work                | Yes, by a setting                          | One server               |
| Pi (Durable)    | One process per session                   | Yes, stops after 5 without progress        | One process              |
| **This design** | **Per-run token checked on every append** | **Yes, stops after 5 cut-offs in one run** | **Any device or server** |

## How we know it works

- **The protocol:** `durable-threads/DurableThreads.tla` describes two processes, a database and a network that delays, repeats and loses requests. TLC tries every order of crashes, sleeps, quits and late requests within its limits. Four of the rules can each be switched off, and TLC then finds what goes wrong without it.
- **The rules in the code:** `run-rules-exhaustive.test.ts` does the same with the functions that ship.
- **The storage:** `thread-runs.test.ts` runs the same checks, and one long random history, on memory, files, embedded Postgres, a Postgres server and Postgres over the network, and compares every answer.
- **The app:** `crash.test.ts` kills it at every save of a turn, also in the middle of writing a line and again while it recovers, starts it again, and checks that every message is there once and no command ran twice.
- **Several devices:** `durable-runs.test.ts` sends, stops and answers from another device, lets a sleeping one wake up after it lost the thread, and takes storage away.

## Later: several people in one thread

It fits as it is. The owner is a process run token, not a person; anyone can read without touching storage; and everyone writes through the inbox. What it needs is an author on each message and rules for who may do what.
