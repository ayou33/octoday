<p align="center">
  <img src="public/octoday-logo.svg" alt="OctoDay" width="254">
</p>

<h1 align="center">Pick up yesterday's agent task today.</h1>

<p align="center">
  OctoDay is a local project knowledge base and agent workbench for developers.<br>
  Keep project background, iteration scope, and agent run history in one place so you can resume work without re-explaining context.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--only-blue" alt="License: GPL-3.0-only"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/Node.js-24%2B-339933?logo=node.js&logoColor=white" alt="Node.js 24+"></a>
  <a href="https://github.com/ayou33/octoday/actions/workflows/engine-matrix.yml"><img src="https://github.com/ayou33/octoday/actions/workflows/engine-matrix.yml/badge.svg" alt="Local engine compatibility CI"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Platform: Windows, macOS, Linux">
</p>

<!-- TODO: Add a Release version badge here after the first GitHub Release (package.json is currently private: true and the package is not published to npm). -->

<p align="center">
  English | <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="#demo"><strong>Demo</strong></a> ·
  <a href="#why-octoday">Why OctoDay?</a> ·
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#configuration">Config</a> ·
  <a href="docs/configuration.md">Docs</a> ·
  <a href="#contributing">Contributing</a>
</p>

<!-- TODO: Add a 15–20 second GIF of the core flow to docs/preview/ (register a project → run a read-only task → follow up with new requirements → review it in task history) and place it alongside the static screenshots below. -->

## Demo

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview/en/overview-dark.png">
  <img src="docs/preview/en/overview-light.png" width="100%" alt="Projects with active iterations, deadlines, and recent task links in the OctoDay workbench">
</p>

## Why OctoDay?

Coding agents are good at executing a prompt. The hard part is everything around that prompt: remembering why a change was made, which requirements belong to this sprint, which files the agent is allowed to read, and what happened in last night's run.

OctoDay keeps those facts on your own machine. The executor runs the agent; OctoDay scopes the context, streams the run over SSE, surfaces approvals and questions to you, and links follow-up runs into one task history.

**Good fit when:**

- You switch between several local projects or iterations and use local agent CLIs to do the coding.
- You want to review context and permissions before a run, start read-only, and approve write access later.
- You work alone on `127.0.0.1` and want run records, screenshots, and notes stored locally in SQLite.

**Not a good fit when:**

- You want a hosted multi-user SaaS, a browser IDE, or a one-click desktop installer. OctoDay runs from source as a single-user local service.
- You only have a model provider API key and no local agent CLI. Provider APIs in OctoDay do helper text generation only; they cannot execute tasks.
- You need an OS-level process sandbox for every engine. Read-only enforcement and sensitive-access checks depend on the engine; only checked Codex sessions are treated as enforced read-only, and others may show **Read-only access not guaranteed**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview/en/project-resources-dark.png">
  <img src="docs/preview/en/project-resources-light.png" width="100%" alt="Project resources panel with six saved specs, design links, code paths, and release notes">
</picture>

## Features

- **Project and iteration context.** Save long-lived background and shared resources on the project, current requirements and API links on the iteration. Review the context scope before a task starts. Resources with login requirements can use stored accounts (Basic, Bearer, custom header, or form web login) for on-demand reads.
- **Resume, don't restart.** Continue a local session directly when possible, or open a new session with a handoff summary and fresh project context. Retries, conversation branches, and follow-ups stay grouped in task history.
- **Read-only first, explicit write approval.** Run read-only exploration first, then continue with workspace write access. Approvals, questions, and form requests from the agent appear in the run timeline for you to answer.
- **Repeatable pipelines, prompts, and skills.** Save multi-stage pipeline templates (analysis, implementation, verification). Reuse prompt templates and `/` instructions or local skills, with per-stage context previews.
- **Cross-GUI context over MCP.** Share registered workspaces with your editor over five read-only MCP tools. Cursor and Claude Code can be configured automatically; Codex and other clients use a generated config snippet.
- **Plans, memory, and optional collaboration.** Schedule work on a monthly calendar (planning never auto-starts agents), review reusable project memory, or invite collaborators to submit requests over an opt-in HTTPS listener.

Six local agent CLIs are supported as task executors: **Codex, Cursor, Claude Code, GitHub Copilot, OpenCode, and Antigravity**. Claude Code connects through the separately installed `@agentclientprotocol/claude-agent-acp` adapter; the other five use their native App Server or ACP entry points.

## Quick Start

**Prerequisites**

- **Node.js 24 or newer** (`engines.node` is `>=24`). Node's built-in `node:sqlite` is used for storage.
- **pnpm** (CI runs `pnpm@12.5.1`; `pnpm-lock.yaml` is included). If you do not have it: `npm install -g pnpm`.
- To run an actual agent task, at least **one local agent CLI installed and signed in** under the same OS user account. Codex CLI is the default in the walkthrough below.

**Install and start**

Run these commands from a terminal:

```sh
git clone https://github.com/ayou33/octoday.git
cd octoday
pnpm install
pnpm octoday
```

`pnpm octoday` runs `tsc --noEmit && vite build`, then starts the Node server.

**What you should see**

1. The terminal prints the local address `http://127.0.0.1:4317` and a line starting with `OctoDay pairing` containing a one-time pairing code.
2. Open [http://127.0.0.1:4317](http://127.0.0.1:4317) in your browser and enter the **latest** pairing code from the terminal.
3. You land on the **Projects** workbench. Language follows your browser preference; you can switch Simplified Chinese / English in **Preferences**.

> [!NOTE]
> OctoDay listens on `127.0.0.1` only, in single-user mode. Data is stored in `.octoday/` inside the repository and preferences in `.octoday.preferences.json`. When an agent runs a task, your chosen agent may send task content and selected files to its model provider.

<details>
<summary>Other ways to start and link the CLI</summary>

| Mode | Command | Behavior |
| --- | --- | --- |
| Build and start | `pnpm octoday` (or `yarn octoday`) | Type-checks, builds `dist/`, and starts on `127.0.0.1:4317` |
| Development | `pnpm octoday dev` | Starts with Vite HMR; reloads the server and browser after `server/` or `shared/` edits once active writes settle |
| Start an existing build | `pnpm build && pnpm octoday start` | Skips the build on startup (`pnpm start` also works) |
| Compact storage | `pnpm storage:compact` | Runs SQLite compaction outside normal startup |

`scripts/octoday.mjs` is also declared as the package `bin` named `octoday`. If you link it into your `PATH`, `octoday`, `octoday dev`, `octoday start`, and `octoday --help` work directly. Run `pnpm octoday --help` to print usage.

</details>

## Usage

### 1. Explore read-only, then continue with a change

1. **Register a project.** Open **Projects**, click **Add project**, choose a local code directory, and save. Optionally add an iteration to scope the current batch of work.
2. **Check an executor.** Open **Execution → Engines & APIs**, pick your local engine, and click **Check connection**. For Codex, sign in first with `codex login`.
3. **Run a read-only task.** Open the dropdown next to **New task** and choose **Run read-only task**. Paste a concrete goal, for example:

   > How would a new contributor get this project running locally? Find the startup command, required environment variables, and a minimal smoke test. Cite the file path for each answer and list anything you couldn't verify.

4. **Continue with a follow-up.** Review the answer under **Overview**, then click **Continue** to ask for changes. To let the agent edit files, enable write access and confirm permission requests as they arrive.

The next day, find the same work under the project or **Task history** instead of copying your prompt into a fresh chat.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/preview/en/continue-task-dark.png">
    <img src="docs/preview/en/continue-task-light.png" width="100%" alt="Continue dialog offering to resume the current session or start a new session with a handoff summary">
  </picture>
</p>

### 2. Standardize repeated checks with pipelines and instructions

If every delivery should be analyzed, implemented, and verified the same way, create a pipeline template in **Pipelines** and bind stage roles. During execution, switch stages from the run sidebar to inspect outputs, answer questions, and approve requested actions. Type `/` in the goal or reply box to insert saved instructions or skills (a built-in `/is-ready` check is included). Provider APIs configured in **Engines & APIs** can optionally optimize your prompt draft before you submit it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview/en/pipeline-template-dark.png">
  <img src="docs/preview/en/pipeline-template-light.png" width="100%" alt="Checkout delivery pipeline with plan, implement, and test stages separated by a manual approval gate">
</picture>

<details>
<summary>Supported local agent entry points and provider API presets</summary>

**Local agent CLIs (task executors):**

| Engine | Entry point | Sign-in |
| --- | --- | --- |
| Codex | `codex app-server --listen stdio://` | `codex login` |
| Cursor | `agent acp` | `agent login` |
| Claude Code | `claude-agent-acp` (install with `npm install -g @agentclientprotocol/claude-agent-acp`) | `claude auth login` |
| GitHub Copilot | `copilot --acp --stdio` | `copilot login` |
| OpenCode | `opencode acp` | `opencode auth login` (also configure models in OpenCode) |
| Antigravity | `agy acp` (Antigravity CLI 1.5.0 or newer) | `agy acp --login` |

**Provider API presets (helper generation only, never task executors):** OpenAI, Anthropic Claude, Google Gemini, DeepSeek, xAI Grok, Mistral AI, Qwen (Alibaba Cloud Model Studio), Doubao (Volcano Engine), Kimi, GLM, and MiniMax. API keys are stored encrypted with AES-256-GCM in the local data directory.

</details>

### 3. Share project context with Cursor, Claude Code, or Codex

Open **Shared Context** for a registered workspace and choose what to share: follow the active iteration, pin a specific iteration, or share project resources only.

- **Cursor and Claude Code:** click automatic setup. OctoDay merges project-level MCP config and session hooks into the registered directory and its Git worktrees while keeping your existing settings.
- **Codex and other clients:** click **Generate MCP Config** and paste it into your client configuration.

Your editor can then call the five read-only MCP tools to fetch project background, iteration details, resources, and allowed task summaries without duplicating notes by hand. See [Tasks, pipelines & context](docs/task-workflows.md) for scopes and revocation.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview/en/shared-context-dark.png">
  <img src="docs/preview/en/shared-context-light.png" width="100%" alt="Shared context dialog showing iteration scope, automatic MCP setup status, and a generated client config snippet">
</picture>

## Configuration

Set environment variables in the terminal where you start OctoDay. Most settings are managed in the web UI; environment variables only cover startup and local paths.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `OCTODAY_PORT` | No | `4317` | Loopback HTTP port (`127.0.0.1`) |
| `OCTODAY_DATA_DIR` | No | `.octoday/` in repo | Default data directory (`workbench.sqlite` lives here). A `dataDirectory` already saved in preferences takes precedence |
| `OCTODAY_PREFERENCES_FILE` | No | `.octoday.preferences.json` in repo | Path to local preferences JSON |
| `OCTODAY_COLLAB_CERT` | No | Generated local CA cert | Optional custom PEM certificate path for the iteration collaboration HTTPS listener (port `4318` by default, off until started) |
| `OCTODAY_COLLAB_KEY` | No | Generated local CA key | Optional custom PEM private key path; set together with `OCTODAY_COLLAB_CERT` and restart sharing |
| `OCTODAY_BROWSER` | No | Auto-detected Chrome/Chromium/Edge | Browser executable used by `pnpm test:browser` |
| `OCTODAY_PAIR_CODE` | No | Unset | One-time pairing code consumed by trusted local maintenance scripts (`scripts/management-session.ts`) |

Legacy `FRONT_DAY_*` variables are still accepted as fallbacks for `OCTODAY_*`. Existing `.front-day/` databases and `.front-day.preferences.json` continue to load on upgrade; when both old and new default paths exist, the new paths win.

## Project Status & Roadmap

OctoDay is at **`0.1.0`**, an early open-source release in active development. Core local workflows—project/iteration context, task execution with approvals, read-only start and continuation, pipelines, task history, and iteration collaboration—are implemented and covered by tests on Windows, macOS, and Ubuntu in CI. Several modules are explicitly tracked as **partially implemented** in the repository's own [module index](docs/features/README.md).

Expect rough edges and data migrations between early versions. Planned next steps, taken from the module index:

- Complete project-history review verification against real engine sessions and refine source attribution.
- Extend engine directory trust and third-party MCP checks beyond Cursor, Codex, and Claude Code to OpenCode, GitHub Copilot, and Antigravity.
- Define and ship the scoped first version of workspace MCP call logging, usage stats, and connection verification.
- Verify form web-login and resource fetching against more real-world sites, and evaluate dynamic login support.
- Continue modular boundary and lifecycle work toward trustworthy module registration and independent enable/disable.

There is no public hosted demo and no published npm package or desktop installer today; everything runs from source on your machine.

## Docs

- [Configuration & runtime](docs/configuration.md) · [简体中文](docs/configuration.zh-CN.md) — pairing, permissions, agents, provider APIs, backups, collaboration service
- [Tasks, pipelines & context](docs/task-workflows.md) · [简体中文](docs/task-workflows.zh-CN.md) — user workflows, context rules, MCP sharing
- [Development & HTTP API](docs/development.md) · [简体中文](docs/development.zh-CN.md) — architecture, commands, HTTP endpoints, SSE behavior
- [Architecture & modules](docs/FEATURES.md) · [简体中文](docs/FEATURES.zh-CN.md) and [module index](docs/features/README.md) · [中文模块索引](docs/features/README.zh-CN.md)

In-app **Help** is searchable in both Simplified Chinese and English.

## Contributing

Bug reports and focused feature requests are welcome on [GitHub Issues](https://github.com/ayou33/octoday/issues). Please include your OS, Node.js version, local agent CLI version, and steps to reproduce (redact pairing codes, tokens, and project secrets).

To develop locally:

```sh
pnpm install
pnpm octoday dev     # Vite HMR for src/, reloads server/ and shared/ cleanly
pnpm build           # tsc --noEmit && vite build
pnpm style:check     # CSS token, radius, font, z-index, and hard style gates
pnpm test            # backend and workflow tests using mock CLIs (no real API keys needed)
pnpm test:browser    # Playwright UI tests; needs local Chrome/Edge/Chromium
```

Integration and browser tests start temporary OctoDay instances on isolated ports and temporary data directories; they do not touch your `.octoday/` database. When changing a feature, also update its module document under `docs/features/` and the matching Chinese and English sections in `src/i18n/*/HelpContent.tsx`. Developer documentation and tests are maintained in English, except the guides linked from this README, which also provide Chinese translations; product copy and in-app help remain bilingual.

Read [AGENTS.md](AGENTS.md) for product positioning, code design rules, and style/i18n conventions before opening a PR. Links to the codebase layout and HTTP API are in [Development & HTTP API](docs/development.md).

<!-- TODO: Add community entry links here if CONTRIBUTING.md, CODE_OF_CONDUCT.md, GitHub Discussions, or a community chat is added later. -->

## License & Acknowledgements

OctoDay is released under the **GNU General Public License v3.0 only** (`GPL-3.0-only`) — see [LICENSE](LICENSE). Free to use, study, and modify; when you distribute modified versions, the GPL-3.0 copyleft terms apply.

Built on open-source projects including React, Vite, TypeScript, Zod, ProseMirror, i18next, Lucide, `sharp`, the Agent Client Protocol SDK, the Model Context Protocol SDK, and Playwright for browser tests. Fonts bundle HarmonyOS Sans subsets under [LICENSE-HarmonyOS-Sans.txt](public/fonts/LICENSE-HarmonyOS-Sans.txt). Interface icons are from Lucide; the OctoDay mark and logo are in `public/`.
