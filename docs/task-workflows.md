[简体中文](task-workflows.zh-CN.md) | English

# Tasks & Context

For steps to run your first task, see [Quick Start](../README.md#quick-start). For UI workflows such as scheduling, archiving, and restoration, see **Help** in the left sidebar of the workbench.

## From Project Context to Task Prompts

Projects store long-term background, shared resources, and test commands. Iterations store current-scope notes and resources; creating a task from an iteration page includes both layers of context. Resources support text, URLs, local files, and folders—paths inside the project are stored as relative paths, while external resources use local absolute paths. You can also add parsing notes for each resource.

Projects and iterations can each maintain an Agent Guide as Markdown text or as a file reference to a Markdown or text file inside the project. A file reference stores a workspace-relative path. Local Agents read the file in the task workspace, and MCP returns the path of shareable files. By default, **Guide + resources** uses the existing resource selection rules. **Guide first** makes other resources at that level available on demand; tasks and pipeline stages can explicitly add originals. The two levels work independently, and project background, iteration notes, and test commands remain with the task. Task Context can preview the guide and the resource scope of each stage.

A guide can be restricted to OctoDay's local executors only. Guide first is constrained by same-level sensitive resource restrictions in shared workspaces; when restricted, it uses the ordinary resources accessible through that channel.

When creating a task, the task type can be left blank so the Agent infers it from the goal. Clicking **Save** lets you preview and edit per-stage prompts in **Task Context**. Pending tasks display context differences and, when started, use the latest project, iteration, and resources while preserving the initially saved context and manually edited prompts. Once started, you can inspect the exact content sent on the same page.

Prompts for new sessions start with a brief goal, followed by project background and resources, iteration notes and resources, and an index of resources available for on-demand reading. Depending on the stage, OctoDay also includes handoff summaries, task references, previous stage outputs, resource fetch warnings, and test logs, concluding with the full goal, task type, execution requirements, and acceptance criteria. Local Agents can fetch indexed entries via the local HTTP API. `content`, `prompt`, and `accountUsage` represent resource body content, parsing notes, and resource account instructions respectively. For online resources with content reading enabled and an account bound, these fields are returned only after a request; preflight and initial prompts do not pre-fetch the body. Content that has entered history is not retroactively deleted. [Prompt Assembly](../server/run/prompt.ts)

## Pipelines, Approvals, and Retries

**Pipeline Templates** chain Agent stages and test-command stages in sequence, sharing the task working directory across the entire pipeline. Each Agent stage can specify its local executor, run mode, stage prompt, and resources. It can also enable on-demand delegation to subagents, performed within the stage by a local engine that supports this capability. Test stages evaluate results by command exit code, fall back to the project's test command when left blank, and can also have an Agent interpret logs in read-only mode.

| Built-in Template | Stages |
| --- | --- |
| Frontend Delivery | Scope and Acceptance (Ask) → Manual Release → Implement and Check (Agent) → Run Project Tests |
| Requirements Organization | Requirements and Evidence (Ask) → Write Agent Development Doc (Agent, saves Markdown to the task workspace) |
| Issue Overview | Collect and Deduplicate → Classify and Prioritize (both Ask) |
| Issue Fix | Locate and Reproduce (Ask) → Fix and Verify (Agent) |
| Problem Analysis | Build Evidence → Determine Root Cause and Remedies (both Ask) |
| Implementation Plan | Inspect Dependencies (Ask) → Plan Implementation and Acceptance (Plan) |

Built-in templates are seeded on initial setup. A one-time migration updates templates in old data directories that still match the original defaults and preserves user edits and deletions. [Template Definitions](../server/seed.ts) · [Storage & Migrations](../server/storage/index.ts)

- Each stage can be configured to auto-advance on success or wait for manual release. Direct tasks and pipeline stages also support goal acceptance checks using file changes or command exit codes, with acceptance results displayed separately.
- Approval modes include **Confirm Manually**, **Auto-Allow This Operation**, and **Auto-Deny**. Auto modes only apply to tool permission requests; questions, plan confirmations, and stage releases still require user action.
- Tasks in the same directory or parent/child directories are queued serially, while tasks in unrelated directories can run in parallel. Stopping a task terminates the active Agent and test command. After a server restart, unfinished tasks are marked **Interrupted** with their history preserved.
- Retrying re-runs the current stage. **Use latest project, iteration, and resources** is checked by default; uncheck it to reuse the previous snapshot. When the failed attempt has a local session, the retry dialog also offers **Continue** to finish remaining work in that session; **Retry** restarts the current stage in a new session.

## Provider APIs and Prompt Optimization

- Provider APIs are only for helper generation such as prompt optimization, experience summaries, and plan reports; they cannot execute tasks. Tasks, pipeline stages, read-only tasks, continuation handoffs, and the default executor accept only local agent engines. Server requests that try to create or execute a task with a provider API are rejected; existing historical task records remain readable.
- Once enabled in **Settings → Prompt Optimization**, you can optimize the goal and type when creating a task, or optimize a stage's prompt body before a task starts. Each prompt body supports up to 12,000 characters, and suggestions are applied after confirmation. Optimizing a stage prompt may send any project resources included in it. Optimization via a local engine runs a read-only session in a temporary directory and auto-denies tool permission requests. [API Helper Implementation](../server/executors/api/model.ts)

## Follow-Ups and Handoff

**Continue** on the task detail page offers **Continue current session** and **Start new session with handoff summary**. When the original session can be resumed, continuing sends the new goal and context differences. Using a handoff summary starts a new session linked to the source turn. Follow-ups use the latest project and iteration context and are grouped by follow-up chain in **Task History**.

In **Task Overview**, you can review goals, results, and existing branches across turns. Completed local Codex sessions can be opened in the desktop client. For other engines, you can copy the task goal and context to continue in the corresponding client.

## Cross-GUI Workspace Sharing

External clients can use MCP to read OctoDay project background, resources, and related tasks per workspace while the OctoDay server is running. Sharing settings live under **Projects → Shared Context**, where each workspace can follow the active iteration, pin a specific iteration, or share project context only.

- Cursor and Claude Code connect automatically by default. OctoDay merges project-level MCP configuration and session hooks into registered directories and detected Git worktrees while preserving other configuration entries. Open the corresponding workspace and follow the client prompt to enable the connection.
- For Codex and other clients, click **Generate MCP Config** in **Shared Context** to set up manually. Configuration examples and verification steps for Codex are available in the in-app **Help → Shared Context**.
- File resources are referenced by path, online resources with bound accounts retain their URLs in the shared resource index, and sensitive resources expose only an index entry. You can disable automatic setup or revoke generated manual connections on the sharing page. [MCP Tool Implementation](../server/workspace/mcp.ts) · [Auto-Setup Implementation](../server/workspace/mcp-setup.ts)
