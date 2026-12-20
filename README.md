<img src="apps/desktop/resources/icon.png" alt="n8n Werk logo" width="96">

# n8n Werk

An open-source agent workspace for engineering work.

**[Download for Mac](https://github.com/n8n-io/werk-releases/releases/latest/download/n8n-Werk-mac.dmg)**

[**Download for Linux (x86_64)**](https://github.com/n8n-io/werk-releases/releases/latest/download/n8n-Werk-linux-x86_64.AppImage)

<sub>Apple Silicon · macOS 12 or later | Linux · x86_64 AppImage · Research preview from n8n Labs</sub>

![n8n Werk running agents side by side, with worktrees in the sidebar and design options in the thread](docs/assets/screenshot.jpg)

> **Research preview.** n8n Werk is an early release from n8n Labs. Expect rough edges, and tell us what breaks.

## What is it?

n8n Werk is an ADE with its own harness where you run agents, hand recurring work to bots and work in a visual way. It started as one engineer's tool at n8n and spread on its own. Today 60+ people here use it every day, across engineering, design, product and support.

It does better than Claude Code, Codex and Antigravity on pass rate, more cost efficient and faster. It also puts it at top position in Harness bench by Hugging face on performance for open weight models (GLM-5.3-Flash , DeepSeek-V4.1-Flash, and Inkling-2-Mini).

## Why n8n Werk?

Honest answer is, we don't know yet. We are still experimenting with it and finding our way along the way. One thing we know is that n8n Werk is clicking for a lot of people within n8n and we built it because we didn't think existing ADEs were solving what we needed. We wanted an experience that helped us make decisions faster, reduce our cognitive load, package our work better and have more visual and collaborative ways of building products.

We want to build an enjoyable ADE experience with SOTA harness that encapsulates where we think product development is going - a collaborative surface where you and your team mates work together along with all of your agents and bots. We want software factories to be an extension of our teams, built by us, evolve with our needs, trusted by us and based on our workflows.

Step one of that journey is building n8n Werk and thats where we are.

https://github.com/user-attachments/assets/96ee6a5f-9452-49bc-a547-3a72ee81942b

## Features

- **SoTA harness.** Higher pass rate, lower costs and faster than Claude Code, Codex and Antigravity on Terminal Bench 4.1.
- **Any model, any provider.** Anthropic (plan or API), OpenAI (plan or API), Gemini, local models or 1000s of providers or models from our catalog.
- **Visual way of building.** Agents render interactive diagrams, architecture maps, and clickable prototypes from your real components right in the thread, so you make product decisions by looking at the work, not reading walls of text.
- **Work with the context.** Drop comments straight into prototype, diagram, files and the agent updates it in place.
- **Code review guide.** Package and review changes as a structured walkthrough instead of raw git hunks, or have an agent check a branch before you commit.
- **Worktree management.** Worktrees are first class citizen in n8n Werk, you can create threads and subthreads under each and keep work organized.
- **Autonomous bots.** Bots can run on triggers or routines, communicate with other bots or communicate with your threads.
- **Impeccable memory.** Near SOTA in memory benchmarks. Long threads are observed and compressed so agents don't lose the plot, while long-term memory keeps your preferences, project conventions, and searchable past threads across sessions.
- **Connected to your stack.** Plug in MCP servers (Linear, Slack, Notion, Google Workspace, and more), and turn repeatable multi-step workflows into reusable skills.
- **First class Tasks.** Integrate your Linear, Notion or Todoist tasks and work on them in threads, build automations.

## Install

### macOS (Apple Silicon)

1. Download the [latest Mac installer](https://github.com/n8n-io/werk-releases/releases/latest/download/n8n-Werk-mac.dmg).
2. Open it and drag **n8n Werk** into Applications.
3. Open it from Applications. n8n Werk keeps itself up to date from then on.

### Linux (x86_64 preview)

Download the [AppImage](https://github.com/n8n-io/werk-releases/releases/latest/download/n8n-Werk-linux-x86_64.AppImage) to a folder you can write to so that n8n Werk can update itself. From that folder, run:

```sh
chmod +x n8n-Werk-linux-x86_64.AppImage
./n8n-Werk-linux-x86_64.AppImage
```

If you see a missing `libfuse.so.2` error, install FUSE 2 compatibility libraries (`libfuse2t64` on Ubuntu 24.04). Run n8n Werk as your normal user, not with sudo.

n8n Werk needs **unprivileged user namespaces** for Chromium. The AppImage includes **Bubblewrap**; no separate installation is normally needed. At launch, n8n Werk tries a sandbox probe with the system copy first (for distribution security profiles), then the bundled copy. Both need user namespaces. On Ubuntu, if neither works, check Bash, libcap and util-linux, or install the distribution copy with `sudo apt install bubblewrap`. If kernel or AppArmor policy blocks namespaces, ask your administrator about a scoped policy for n8n Werk. Don't disable the Chromium sandbox or system-wide protections.

The standalone AppImage doesn't register browser links automatically. Use your desktop's AppImage integration to handle `werk://` links.

With **Sandbox commands** enabled, Linux uses Bubblewrap instead of macOS Seatbelt. If setup fails, n8n Werk does not retry the command unrestricted.

- Commands can write to workspace and approved folders. Each command gets a fresh home and temporary directory. System tools and selected developer tools are mounted read-only. Linked Git worktree metadata is read-only unless approved separately.
- **Blocked** and **Git and web only** both isolate networking on Linux. Bubblewrap alone cannot filter ports. **Allowed** shares host networking, including local services.
- This applies to agent shell commands, not interactive terminals, integrations or n8n Werk's own file and Git operations. **Full access**, approved outside-sandbox commands and disabling sandboxing run with your normal permissions. Don't expose your home directory, sensitive files or privileged sockets as workspace folders.

## Getting started

Its very easy to get started with n8n Werk:

1. [Install n8n Werk](#install) for macOS or Linux.
2. Connect a model provider
3. Import from existing ADEs
4. You're good to go!

## Good to know

- **Bring your own provider (chatgpt and claude subscriptions are available)**
- **No hosted or team version** yet.
- **Usage data.** n8n Werk collects usage data to help us improve it. It never includes personal data, prompts, code, file paths or secrets. Turn it off in **Settings → Editor → Privacy**.

## Feedback and contributing

Try it and tell us what you think. Open an issue for bugs, ideas and anything that gets in your way.

## License

Apache 2.0.

Built by n8n Labs.
