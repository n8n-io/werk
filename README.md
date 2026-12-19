<img src="apps/desktop/resources/icon.png" alt="n8n Loop logo" width="96">

# n8n Loop

An open-source agent workspace for engineering work.

<p>
  <a href="https://github.com/n8n-io/loop-releases/releases/latest/download/Loop-mac.dmg"><img src="https://img.shields.io/badge/Download_for_Mac-000000?style=for-the-badge&logo=apple&logoColor=white" alt="Download for Mac" height="40"></a>
</p>

<sub>Apple Silicon · macOS 12 or later · Research preview from n8n Labs</sub>

![n8n Loop running agents side by side, with worktrees in the sidebar and design options in the thread](docs/assets/screenshot.jpg)

> **Research preview.** Loop is an early release from n8n Labs. Expect rough edges, and tell us what breaks.

## What it is

n8n Loop is a Mac app where you run coding agents side by side, review every change they make, and hand recurring work to bots. It started as one engineer's tool at n8n and spread on its own. Today 60+ people here use it every day, across engineering, design, product and support.

## Why n8n Loop?

Honest answer is, we don't know yet. We are still experimenting with it and finding our way along the way. One thing we know is that this Loop is clicking for a lot of people within n8n and we built it because we didn't think existing ADEs were solving what we needed. We wanted an experience that helped us make decisions faster, reduce our cognitive load, package our work better and have more visual and collaborative ways of building products.

As we were building Loop in n8n, it became clear that we want to build an enjoyable ADE experience that encapsulates where we think product development is going - a collaborative surface where you and your team mates work together along with all of your agents and bots. We want software factories to be an extension of our teams, built by us, evolve with our needs, trusted by us and based on our workflows. Step one of that journey is building n8n Loop and thats where we are.

Building a product is easy today with AI, building a good one is still hard.

## Features

- **See it before you ship it.** Agents render interactive diagrams, architecture maps, and clickable prototypes from your real components right in the thread, so you make product decisions by looking at the work, not reading walls of text.
- **Pin feedback directly on the work.** Drop comments straight onto a prototype or diagram, like a design review, and the agent updates it in place.
- **Scannable views, built-in browser.** Options, comparisons, and statuses render as structured cards instead of walls of bullets, and a built-in browser lets you inspect running apps without leaving the thread.
- **Read diffs as a guide.** Package and review changes as a structured walkthrough instead of raw git hunks, or have an agent check a branch before you commit.
- **Run agents side by side.** Every task can run in its own git worktree, so parallel work never collides in your checkout.
- **Bots that fit your workflow.** Give a bot a job, a schedule, or a trigger. They triage issues, run recurring checks, hand off coding work to threads, and coordinate with other bots.
- **Memory that carries over.** Long threads are observed and compressed so agents don't lose the plot, while long-term memory keeps your preferences, project conventions, and searchable past threads across sessions, all inspectable and yours to edit.
- **Connected to your stack.** Plug in MCP servers (Linear, Slack, Notion, Google Workspace, and more), and turn repeatable multi-step workflows into reusable skills.
- **Open, sandboxed, and yours.** Inspect or change the open-source agent loop, bring your own keys (Anthropic, OpenAI, Google, or local models), see the cost of every message, and control what runs with a macOS sandbox and approval policies.

## Install

1. Download the [latest Mac installer](https://github.com/n8n-io/loop-releases/releases/latest/download/Loop-mac.dmg).
2. Open it and drag **n8n Loop** into Applications.
3. Open it from Applications. Loop keeps itself up to date from then on.

## Getting started

1. Open Loop and follow the short setup:
1. Pick a style
1. Connect a model provider
1. Connect apps like Linear or Slack
1. Import from existing ADEs
1. You're good to Loop away!

## Good to know

- **macOS only** for now.
- **Bring your own provider (chatgpt and claude subscriptions are available)**
- **No hosted or team version** yet.
- **Usage data.** Loop collects usage data to help us improve it. It never includes personal data, prompts, code, file paths or secrets. Turn it off in **Settings → Editor → Privacy**.

## Feedback and contributing

Try it and tell us what you think. Open an issue for bugs, ideas and anything that gets in your way.

## License

Apache 2.0.

Built by n8n Labs.
