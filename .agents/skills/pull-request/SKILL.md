---
name: pull-request
description: Write, create, or update a GitHub pull request for this repository with a short, plain-English description, before/after evidence, and collapsed technical details. Use whenever opening a new PR or rewriting an existing PR description.
---

# Writing and opening pull requests

A PR description is for a human reviewer scanning it in 15 seconds, not a commit changelog. Put what matters at the top in plain English, and tuck low-level engineering details into a collapsed block.

## 1. Before opening the PR

- **Capture evidence:**
  - UI or user-journey changes: take **before and after** screenshots from a live dev Electron app (use the `verify-werk` skill).
  - Performance changes: include **before and after** benchmarks.
  - Non-UI / refactor changes: include a short verification table showing what was checked and whether it passed.

## 2. Writing rules

Follow `.github/pull_request_template.md` and stick to these rules:

- **Plain English first:** Write `## Problem` and `## Solution` so a non-technical reader understands what broke or changed, why it matters, and whether upgrades are safe.
- **Short and Clear descriptions:** Keep lists of file paths, endpoints, SQL clauses, and internal symbol names out of `Problem` and `Solution`. Describe behavior and impact instead.
- **Short bullets:** Use bullets and sub-bullets under sections, one short sentence per bullet.
- **Scannable verification:** Keep each cell in the verification or before/after table brief (what was checked + pass/fail or screenshot/number).
- **Collapse deep details:** If details are necessary, put them in a collapsible block.

- **Title:** Use a concise conventional title (`feat:`, `fix:`, `refactor:`, `chore:`, etc.) under ~72 characters.

### Good vs. bad example

**Avoid (hard to scan, symbol soup):**

> - **Local & Postgres migrations:** Migrates legacy v8 `workspace.json` (`projects`, `activeProjectId`, thread `projectId`, partial/mixed files), `bots.json`, `todos.json`, `usage/*.jsonl`, `settings.json`, `memory/memory.json`, `hostBindings`, and desktop `localStorage` views on load without data loss, plus Postgres Migration 20 (`rename_projects_to_workspaces`) with `NO FORCE ROW LEVEL SECURITY`.

**Prefer (scannable summary + collapsed details):**

> - **Seamless upgrades:** Existing local app data, settings, and Postgres databases migrate automatically on load with no data loss.
>
> _(Put the exact file list and Postgres migration details inside `<details><summary>Technical details</summary>`.)_

## 3. Creating or updating the PR

- Pass the body safely using argv (e.g. `sh(['gh', 'pr', 'create', '--title', title, '--body', body])`) or `--body-file`, never inline shell string escaping.
