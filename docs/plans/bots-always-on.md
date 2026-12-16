# Bots that keep working: plan

Draft, Nov 23, 2026. Builds on [central-data](./central-data.md) (mode 3 and "Bots in mode 3", Stage 3) and [cloud](./cloud.md). Designs: the `bots-always-on` prototype (menu bar, close and quit, Settings, a bot's "Where it runs", the move to the cloud, a bot in the cloud).

## Problem

A bot is only as useful as its routines are reliable, and today they're reliable only while the user is at the laptop.

- **Routines fire from a timer in the host** (`packages/host/src/bots/bots.ts`, a 30 s `setInterval`). When n8n Loop isn't running, nothing fires. A routine missed while the app was closed runs once at the next launch, late and without saying so.
- **Nobody can tell whether the app is running.** On a Mac, closing the window already leaves the app and its host running (`window-all-closed` doesn't quit on darwin, `apps/desktop/src/main/index.ts`), so routines do fire with the window closed. But nothing says so: no menu bar icon, the Dock icon looks like any other app's, and ⌘Q, the habit, stops everything. On Windows and Linux, closing the window quits.
- **Nothing starts it.** There's no login item, so after a restart, bots wait until the user opens the app.
- **Sleep.** The host doesn't handle sleep or wake (no `powerMonitor`). The only thing that holds sleep off is "Keep this computer awake" (`KeepAwake`, `apps/desktop/src/main/keep-awake.ts`), which is off until the user turns it on. A turn running when the Mac sleeps breaks on its network calls, and a routine due during sleep runs at the first 30 s tick after wake.
- **Nobody watching.** In committed code, an approval nobody answers keeps the bot's thread `waiting` with no timeout, which also blocks its later routines, and nothing notifies the user. Work in progress (uncommitted, `packages/host/src/bots/unattended.ts`) fixes most of this:
  - in a run a routine started, a card expires after 30 minutes (`UNANSWERED_AFTER_MS`) and its call is skipped;
  - `BotNotices` sends "needs your OK" and "finished" notifications when the user isn't watching.

  This plan builds on that work rather than redoing it.

- **The copy admits it.** The bot page says "Runs need n8n Loop open."

Competitors keep working with the laptop shut: Grok Bot gives each bot an always-on cloud computer, Hermes runs on your own server, and Claude Duet and ChatGPT's dots run in the vendor's cloud. Our cloud threads don't do this yet. The agent loop of a cloud-sandbox thread still runs on the laptop (central-data, mode 2), so it stops when the laptop sleeps.

## Benefits

- **Now:** routines fire whenever the Mac is awake and logged in, not only while a window is open. The user can see what bots are doing, what's waiting on them and what runs next, without opening the app. When a run is late, it says why.
- **Later:** a bot can live in the cloud and keep going with the laptop closed. This is the competitors' promise, built on the mode 3 work central-data already plans, rather than a second cloud.
- **Honest copy** throughout: every bot says where it runs and what that means.

## Plan

Two phases. Phase 1 is desktop only and ships on its own. Phase 2 needs central-data Stages 3 and 5 (cloud host, account data, key broker) and is a thin layer over them.

### Phase 1: Keep running in the menu bar (about 2 weeks)

#### 1a. Menu bar presence (4 days)

- **A `Tray` in main** (`apps/desktop/src/main/tray.ts`, new). It's a template image, so it follows light and dark menu bars. It gets a dot when any bot is `waiting` and has no other states: no spinner while bots work.
- **The menu** is built from one `trayState` push from the host. That's a small summary: for each bot, its name, face, status line, whether it's waiting, and its next run. It's rebuilt only when that summary changes.
  - **Needs you** (only when something waits): one line per waiting bot, saying what it wants. Clicking one opens the window on that conversation's approval.
  - **Bots**: each bot's face, name and a status line ("Writing your morning brief", "Next: PR digest at 18:00", "Waiting on you"), with a cloud mark for cloud bots in Phase 2.
  - **Open n8n Loop** (⌘O).
  - **Pause routines** ▸ For an hour, Until tomorrow, Until I resume. This sets `routinesPausedUntil` in settings and the scheduler skips this host's routines until then. Cloud bots aren't affected, and the submenu says so.
  - **Settings…** (⌘,).
  - **Quit n8n Loop** (⌘Q).
- **Bot faces in the menu** are rendered to small PNGs by the renderer once per face/shape/mood and cached in main. Until a cache exists (no window opened since launch), a plain coloured dot stands in.

#### 1b. Close vs quit (2 days)

- **New setting `keepRunning`** (default on, for macOS and Windows). With it on:
  - Closing the last window hides the Dock icon (`app.dock.hide()`), and the app stays in the menu bar.
  - Opening the window again (from the menu bar, a notification, or launching the app again) shows the Dock icon.
  - On Windows, closing goes to the tray instead of quitting.
- **The first close** shows a notification once: "Still running in the menu bar. So Mira's morning brief can run at 08:00. Quit from the menu bar to stop." Clicking it opens Settings at "In the background". The notification names the next routine when there is one, and isn't shown if no bot has an enabled routine.
- **Quit** asks first only when something would be lost: an enabled routine is due within 24 hours, or a background command is running.
  - One dialog replaces today's `confirmStopJobs`. Its text: "Mira's morning brief at 08:00 and 2 more routines won't run until you open it again." Its buttons: "Keep running in menu bar" (default) and "Quit", plus a "Don't ask again" checkbox.
  - "Keep running" closes the window instead.
  - Quitting from the menu bar's Quit item counts as meaning it: it asks only about running commands, as today.
- **With `keepRunning` off**, behaviour stays as today on every platform.

#### 1c. Open at login (2 days, with a half-day spike)

- **New setting `openAtLogin`** (default off). It's set with `app.setLoginItemSettings`, and on macOS 13+ registered as the main-app login item (`SMAppService`).
- **Started at login, the app shows no window**, only the menu bar. Telling a login launch from a normal one is the spike. `wasOpenedAtLogin` isn't reported on macOS 13+, so the fallback is:
  - register a LaunchAgent that starts the app with `--background`;
  - if neither signal is available, open the window (a visible app beats a silent miss).
- **Turning it on also turns `keepRunning` on.** Starting hidden at login is pointless if closing quits.

#### 1d. Sleep and wake (3 days)

- **Accept that a sleeping Mac misses runs.** Scheduled wake needs root (`pmset schedule wake`, `IOPMSchedulePowerEvent`), and Power Nap doesn't run third-party apps. So we don't wake the Mac. We make lateness visible and recovery clean instead.
- **Keeping the Mac awake goes through `KeepAwake`**, the one place that holds a sleep blocker. 1d adds none of its own.
  - Bot turns already count. A routine starts its turn through `startTurn` like any other, so `ThreadRegistry.working()` sees it, and with "While agents work" the Mac stays awake until the turn ends.
  - With "Off", a bot turn doesn't keep the Mac awake. The user asked for normal sleep, and the `suspend` and `resume` handling below is what protects the turn.
- **On `powerMonitor` `resume`, run the scheduler tick at once**, instead of waiting up to 30 s.
  - A routine that was due while the Mac slept is sent with a note: "Due 08:00, ran 09:40: the Mac was asleep." The bot sees it, and the conversation shows it as a quiet line.
  - `lastRunAt` and `lateBy` are kept on the routine, and the bot page shows them.
- **On `suspend`, stop each running bot turn cleanly**, as "Turn interrupted". On `resume`, continue a bot turn interrupted that way, at most once, without asking. This applies only to bot turns: a user's own thread keeps Continue.
- **No separate "Keep this Mac awake while plugged in" setting.** "Always" in Keep this computer awake already covers a desk Mac or a Mac mini used as the bots' home. If laptop users want it only on power, that's a fourth `KeepAwake` mode, not a second blocker.

#### 1e. Notifications and status (2 days, on top of `BotNotices`)

- **`BotNotices`** (in progress) already notifies when a bot needs an OK or a routine's run finishes while the user isn't looking. With the window closed, "watching" is always false, so every routine run would notify.
- **Two settings make that a choice:** "When a bot needs me" (default on) and "When a routine finishes" (default on; turning it off leaves only the unread mark and the menu bar line).
- **At most one "needs your OK" notification per bot until it's answered.**
- **The menu bar reads the same state**, so a notification dismissed unread isn't lost.
- **Bot page:**
  - Routine rows show "Next today 08:00", plus why when a run was late or skipped.
  - The "On its own" hint loses "Runs need n8n Loop open".
  - A new "Where it runs" section says "This Mac: runs while n8n Loop is running. It stays in the menu bar when you close the window." When `keepRunning` is off, it says "Runs need n8n Loop open" with a link to the setting.
- **Settings:** an "In the background" section at the top of the Agent tab with:
  - Keep running in the menu bar
  - Open at login
  - Keep this computer awake, moved here from Turns
  - Notify me: when a bot needs me, and when a routine finishes
  - a "While the Mac sleeps" line showing the last late run.

#### 1f. Routines behind an open card (half a day)

- **The in-progress expiry bounds the wait** to 30 minutes, so a routine due while its bot waits now runs at most 30 minutes late. Today it's retried every tick (`bots.ts`, the `busy` check).
- **What's left:** when it does run late for that reason, it says so ("held: waiting on you") on the routine row and in the menu bar, like a run delayed by sleep.
- **Cards the user started**, not a routine, keep waiting with no timeout, as the in-progress work does.

#### 1g. Checked with `verify-loop`

- Closing the window: the menu bar appears, the Dock icon hides, and a routine fires with no window open.
- ⌘Q with a routine due: the dialog appears, and both buttons do what they say.
- Login launch: no window opens.
- Simulated `suspend` and `resume`: a late run is labelled, and an interrupted bot turn continues once.

### Phase 2: Bots in the cloud (about 3 weeks, after central-data Stages 3 and 5)

**The model:** a bot runs on this Mac or in the cloud, per bot ("Where it runs"). A cloud bot is a bot whose one thread is owned and driven by the cloud host in mode 3, exactly as central-data's "Bots in mode 3" describes, with its routines scheduled there. There's no second cloud mechanism.

**Who it's for:** "Run in the cloud" needs an n8n account (mode 3). In modes 1 and 2, the option is shown with "Sign in to your n8n account to run bots in the cloud". Mode 2 alone isn't enough, because there the laptop drives the sandbox.

#### 2a. Where things live

|                                                           | where a cloud bot keeps it                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| conversation, routines, standing answers, access settings | the account (Cloud SQL), as for every mode 3 thread                                                          |
| memory                                                    | the account. Its memory scope moves with it, and project memory of its hidden project goes with that project |
| its own folder (`<data>/bots/<id>`)                       | the home folder of its cloud sandbox: copied in on the move, and copied back on a move home                  |
| extra folders on the Mac (`folders`)                      | stay on the Mac. The bot is told they're not reachable from the cloud                                        |
| model keys, MCP tokens                                    | the account's key broker (central-data 5b). The bot never sees raw keys                                      |

- **One sandbox per cloud bot**, small (1 vCPU, 2 GB). It stops after each turn and starts on the next routine or message, in seconds from a snapshot. The bot's own folder is the sandbox's persistent volume. One per bot, not per project, because a bot's hidden project is already its own.
- **Moving to the cloud** has three steps:
  1. Copy the folder in.
  2. Change the thread's owner to the cloud host.
  3. Move the routines' schedule there.

  It reuses the lease handover from central-data Stage 2b. A bot that is mid-turn can't move until the turn ends; the dialog waits for it with "Mira is working; moves when she's done".

- **Moving home** reverses the steps. The Mac takes the lease and copies the folder back, and routines that came due during the move run once.

#### 2b. Apps, secrets and what stays local

- **Remote (URL) MCP servers** work in the cloud. They're account documents in mode 3, and their tokens go through the broker. On the move, the dialog lists them under "Comes along".
- **Command (stdio) MCP servers** stay on the Mac, as in cloud.md. They're listed under "Stays on this Mac", and the bot's tool list drops them with a note so it can say what it can't reach. Running stdio servers inside the sandbox is later work (cloud.md).
- **Secrets** move only when the user moves the bot, and only the ones its apps need. Header secrets of URL servers are copied into the account, encrypted with KMS, and the dialog names what's copied. `cloud.secretFiles` from a project aren't used by bots.
- **Stays local-only, always:**
  - command MCP servers;
  - the bot's extra folders;
  - subscription logins through a vendor CLI (central-data risk);
  - the Mac's browser profile and its sign-ins;
  - anything in the Keychain.

#### 2c. The browser in the cloud

- **Each cloud bot gets its own headless Chromium** in its sandbox, driven by the same browser tools (`browser_open`, `browser_read`, `browser_run`, `browser_screenshot`) through a CDP adapter, so the tool contract doesn't change. Its profile lives on the sandbox volume, so sign-ins persist between runs.
- **Signing in:** when a page needs a login, the bot asks, and the user signs in through a live view of that browser, streamed into the app (or the phone) on request. Cookies are never copied from the Mac's browser.
- **Bot checks and captchas:** the same live view hands the page to the user. If nobody comes within the approval timeout, the bot skips that step and says so.
- **The browser's access setting** (read, ask, auto) applies unchanged.

#### 2d. Approvals while nobody watches

- **Same rules, stricter defaults.** A bot keeps its access settings and standing answers. A bot moving to the cloud with "Does it all" on an app keeps it, but the dialog shows that, so it's a choice the user sees.
- **The same expiry as on the Mac.** A card in a routine's run waits 30 minutes (`UNANSWERED_AFTER_MS`, in progress), and then its call is skipped. The bot finishes the turn and says what it left out, as in the prototype ("I skipped posting in #launch").
  - The approval card shows "Skipped: no answer".
  - Answering later re-offers the action as a new message.
  - In the cloud, the expiry runs in the cloud host, so it fires even with every device off.
- **Approvals reach the user** as notifications on every signed-in device, and can be answered from the phone or web.
- **Routines never wait behind an open approval.** A routine due while one is open runs after it times out or is answered, and the routine row shows "held: waiting on you".

#### 2e. Handoffs between places

- **`message_bot` between a local bot and a cloud bot** is queued in the account.
- **A cloud bot asking a local bot** whose Mac is offline sees "Pia runs on <Mac>, which is offline; she'll pick it up when it's back", from central-data's queued-messages design. The `MAX_*` limits are unchanged.

#### 2f. Status

- **The bot's header pill** gains "In the cloud" with a cloud mark.
- **The sidebar line** shows the cloud mark.
- **Run lines** say "ran 08:00 in the cloud, while this Mac was asleep".
- **The menu bar** lists cloud bots too, and Pause routines leaves them alone.
- **Settings shows cloud time this month**, under "In the cloud".

## Cost

| phase | what                                              | time       | needs                              |
| ----- | ------------------------------------------------- | ---------- | ---------------------------------- |
| 1a    | menu bar and its state push                       | 4 days     | nothing                            |
| 1b    | close vs quit, first-close notice                 | 2 days     | nothing                            |
| 1c    | open at login (incl. spike)                       | 2 days     | a signed build to test login items |
| 1d    | sleep and wake                                    | 3 days     | nothing                            |
| 1e    | notification settings, bot page and settings copy | 2 days     | the in-progress `unattended.ts`    |
| 1f    | "held" label for routines behind a card           | half a day | the in-progress `unattended.ts`    |
| 2a    | per-bot placement, move and move home             | 1 week     | central-data Stages 2–3            |
| 2b–2d | apps and secrets, cloud browser, approval timeout | 1.5 weeks  | Stage 5 (broker)                   |
| 2e–2f | handoffs across places, status                    | 3 days     | Stage 3                            |

- **Phase 1 is about 2 weeks** of one person. It can start now, beside central-data Stage 1.
- **Phase 2 is about 3 weeks** after central-data Stage 5, so no earlier than about week 9 of that plan.

**Running cost of a cloud bot.** These figures are to be checked against current Daytona and model prices before launch:

- **Sandbox:** a 1 vCPU / 2 GB sandbox that runs about 10 minutes a day comes to a few cents a month of compute. Its stopped volume costs about the same again.
- **Browser:** the cloud browser adds CPU only while it's open.
- **Model tokens:** the same as on the Mac, through the broker.
- **Overall:** the cloud host is shared and its cost doesn't grow per bot. The meaningful cost is tokens, which users already see.

**Desktop cost of Phase 1:**

- The host runs without a window. That's the server's 580–660 MB resident (central-data) with no renderer, which is less than with the window open.
- Battery cost is the 30 s tick, which is negligible, plus turns themselves.

## Risks

- **Users don't realise the app is still running, and feel tricked.** Fix:
  - the first-close notification names the routine it stays for;
  - the menu bar glyph is always there while it runs;
  - the Quit item is one click away;
  - with no enabled routines and `keepRunning` on, closing still hides to the menu bar but shows no notification. Whether to quit outright then is an open question.
- **Updates never install, because the app never quits.** `autoInstallOnAppQuit` only applies on quit. Fix: when an update is downloaded, the window is closed, no turn is running and no routine is due in the next 15 minutes, the app quits, installs and relaunches in the background (`--background`, no window). Otherwise it retries every hour.
- **App Nap delays routines** of a windowless app by minutes. Fix:
  - with keep-awake on, `KeepAwake` already holds its blocker during turns;
  - let the scheduler compute the time to the next due routine and arm a precise one-shot timer for it, alongside the 30 s tick;
  - measure lateness over a night with the window closed in 1g. If it's still late, the host also reports "a routine is due within the minute" to `KeepAwake`, as a second reason to hold beside `agentsWorking`.
- **A turn breaks when the Mac sleeps mid-turn**, leaving a bot stuck. Fix: stop it cleanly on `suspend` and continue once on `resume` (1d). A second failure leaves it "stuck", with the face's worried mood and a line in the menu bar.
- **A dev instance and stable both running in the background.** The data lock already allows one writer per folder. Fix: the dev build shows "n8n Loop Dev" in its menu bar menu, and doesn't register itself as a login item.
- **Login-item detection fails on macOS 13+**, so the window pops up at login. Fix: the `--background` LaunchAgent from the 1c spike. If that fails, show the window, since a visible app beats a silent miss.
- **Notification fatigue,** now that every routine run notifies with the window closed. Fix:
  - "needs me" notifies once per bot until answered;
  - "routine finishes" has its own off switch;
  - an hourly routine collapses into one notification per hour at most, replaced in place (same `threadId` tag).
- **Two places run the same routine during a move.** Fix: claiming before sending already guards against two copies (`bots.ts`, the claim in the file). In mode 3 that claim is a row with the lease, and the move hands over the lease before the schedule.
- **Secrets copied to the cloud without the user noticing.** Fix: they're copied only on an explicit move, the dialog names each one, and moving home offers to delete them from the account.
- **A cloud bot does something risky with nobody watching.** Fix:
  - the access settings carry over;
  - "Does it all" is shown in the move dialog;
  - unanswered approvals skip rather than proceed;
  - the skip is reported in the bot's own words and in the activity list.
- **Cloud browser sign-ins tripping bot detection.** Fix: a live view hands the page to the user. Sign-ins persist on the bot's volume, so it's once per site, not per run.
- **Cost surprises.** Fix:
  - sandboxes stop after every turn;
  - Settings shows cloud time;
  - a per-account monthly cap, after which cloud routines pause and the user is told once.

## Open questions

- Should `keepRunning` default on for everyone, or only once the user has a bot with an enabled routine? The proposal is on, with the first-close notice. The alternative is quieter, but routines fail silently until the user finds the setting.
- With no enabled routines, should closing the window still keep the app in the menu bar?
- Should a bot turn keep the Mac awake when Keep this computer awake is Off? The proposal is no: Off means normal sleep, and 1d's `suspend` and `resume` handling keeps the turn safe. The alternative holds `KeepAwake` for bot turns whatever the mode. That guards them against App Nap too, but overrides the user's choice.
- Is 30 minutes right for cloud bots too, where the user may be on a phone? Should it be per bot?
- Should a cloud bot be able to reach the Mac (its folders, command MCP servers) when the Mac is online, by queueing those calls to the Mac? That's powerful, but it brings back "works only when the laptop is on" in a confusing way. The proposal is no, for now.
- Who pays for cloud time: included in the n8n plan, or metered?
- Windows and Linux: ship 1a–1c on all three platforms at once, or macOS first?
