<p align="center">
  <img src="public/octoday-logo.svg" alt="OctoDay" width="254">
</p>

<h1 align="center">Switch projects. Pick up where you left off.</h1>

<p align="center">
  OctoDay is a local AI workbench for project notes, iteration schedules, and agent runs.<br>
  Find the task you worked on yesterday and tell your agent what to do next.
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="#try-your-first-task">Try your first task</a> ·
  <a href="docs/configuration.en.md">Setup guide</a> ·
  <a href="README.md">中文</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview/en/overview-dark.png">
  <img src="docs/preview/en/overview-light.png" width="100%" alt="Three sample projects with iterations, deadlines, and recent tasks. Orbit Store is due tomorrow and has a recent cart subtotal fix.">
</picture>

## Yesterday's fix, today's regression test

Yesterday you fixed a stale cart subtotal when shoppers switched product variants. Today you remember an edge case. Open the fix under **Orbit Store → Recent tasks** and click **Continue**.

> Add a regression test. Apply a coupon, then switch variants. Check that both the subtotal and the amount due update.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/preview/en/continue-task-dark.png">
    <img src="docs/preview/en/continue-task-light.png" width="100%" alt="The Continue dialog with the regression test request and options to resume the session or start a new session with a handoff">
  </picture>
</p>

Resume the original session when available, or start a new one with a handoff summary and the latest project context. Task history groups both runs together so you can review the fix and its test later.

## Give the next task a head start

| What you need | How OctoDay helps |
| --- | --- |
| Keep a change in scope | Save shared conventions with the project and attach current requirements, design links, and API specs to the iteration. Review the context before submitting. |
| Review a proposal before editing | Start with a read-only task. When you're ready, use **Continue** to open a write-enabled session and review approval requests. |
| Repeat the same checks on every delivery | Save analysis, implementation, and review as a pipeline template. Follow each stage, answer questions, and handle approvals as they come in. |
| Take your context into your editor | [Share it over MCP](docs/task-workflows.en.md#cross-gui-workspace-sharing) so Cursor, Claude Code, or Codex can retrieve materials for the current workspace. |

## Quick start

Install **Node.js 24+** and **pnpm**, then run the following commands.

```sh
git clone https://github.com/ayou33/octoday.git
cd octoday
pnpm install
pnpm octoday dev
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). Enter the latest one-time pairing code from the service terminal. For a production build, run `pnpm octoday` to build and start the workbench.

> [!NOTE]
> The interface supports Simplified Chinese and English. The workbench listens on localhost only. Fresh installations store data in `.octoday/` inside the repository. Your chosen agent or provider API may send task content and relevant files to a model service.

## Try your first task

1. **Register a project.** Open **Projects**, click **Add project**, choose a local code directory, and save.
2. **Connect an executor.** Open **Execution → Engines & APIs**. If you've installed and signed in to Codex CLI, click **Check connection**. You can also [connect a different local agent](docs/configuration.en.md#local-agents), including Cursor, Claude Code, GitHub Copilot, OpenCode, or Antigravity.
3. **Explore the code.** Open the dropdown beside **New task** and select **Run read-only task**. Local Codex is the default. Once the check passes, enter the goal below and click **Start read-only task**.

   > How would a new contributor get this project running locally? Find the startup command, required environment variables, and a minimal smoke test. Cite the file path for each answer and list anything you couldn't verify.

4. **Check the result.** Follow live output in **Execution** and review the answer in **Overview**. Try **Continue** and ask for an onboarding checklist.

<details>
<summary>Using a provider API or another local engine for read-only tasks?</summary>

In **Engines & APIs**, click **Configure provider API**, select a provider and model, enter your API key, and choose **Execution and optimization** or **Execution only**. Save and check the connection. Enable **Allow provider APIs to access the workspace** in project settings and select the configuration in the read-only dialog. The provider receives the task, project context, and files read on demand.

Some local engines display **Read-only access not guaranteed**, meaning they cannot guarantee read-only access. For enforced read-only access, use Codex after its sandbox check passes.

</details>

## Learn more

[Configuration & runtime](docs/configuration.en.md) · [Tasks, pipelines & context](docs/task-workflows.en.md) · [Development & HTTP API](docs/development.en.md) · [Architecture & modules (Chinese)](docs/FEATURES.md)

Open **Help** in the workbench and search for step-by-step instructions and troubleshooting.
