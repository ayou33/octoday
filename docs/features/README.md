English | [简体中文](README.zh-CN.md)

# OctoDay Module Plans and Documentation

[Architecture and modules](../FEATURES.md) covers existing business and infrastructure. This table lists only modules with dedicated documentation and governance items. Each subdirectory maintains plans and actual behavior in `README.md`, with an independent line such as `Status: Partially implemented` under the title to indicate progress. Update this table and the module documents in the same change, and run `node --test tests/feature-docs.test.ts` to verify. For rules, see [AGENTS.md](../../AGENTS.md#module-documentation-governance).

| Module | Status | Current scope | Next steps |
| --- | --- | --- | --- |
| [Project knowledge reuse and task experience](knowledge-reuse/README.md) | Implemented | Task preparation hints, checklist selection, goal comparison, versioned memory usage, maintenance filters and filterable draft context previews. Special project closed. Task inheritance and difference review, memory and fact confirmation, acceptance corrections, cross-task reuse, maintenance suggestions, and effect statistics | [Remaining gaps](knowledge-reuse/README.md#gaps) include the pending K17 protocol, real-device and long-term effect verification |
| [Project development history search and review](project-history/README.md) | Partially implemented | Delivery filters and independent task references, read-only review of tasks, events, and instructions in the same project, independent authorization for provider content, read auditing | Real-engine review and finer source attribution |
| [Iteration collaboration](iteration-collaboration/README.md) | Implemented | Handling progress, delivery verification, task handoff, connection guide, temporary drafts, request lookup and on-demand loading, HTTPS invitations, handling and sources, pending items, attachment retention, cross-iteration collaborator management, migration and recovery, certificate management, knowledge scope summary, resource source tracing, and external source boundaries | C2–C5 accepted; C6, C7 and remaining gaps are in Section 23; real-device acceptance is in Section 18 |
| [OctoDay external MCP service](workspace-mcp/README.md) | Partially implemented | Read-only tools, user-level and manual connections, guidance maintenance, deduplicated call records and statistics, identifier minimization, local diagnostics, retention and clearing; real-client one-time verification protocol pending confirmation | Confirm the K17 one-time verification protocol and real-client verification; trend charts deferred |
| [Local engine directory trust and third-party MCP management](engine-mcp/README.md) | Partially implemented | Cursor, Codex, and Claude Code connected; 2026-12-30 completed three-engine checks, E02 fixes, real directory authorization fixes, and E03/E04 re-verification | Verify OpenCode, GitHub Copilot, and Antigravity one by one after adding CLI environments; add real authorization and trust samples for the existing three engines |
| [Agent sensitive resource access control](agent-resource-access/README.md) | Partially implemented | Management pairing, sliding renewal and original-page recovery, task credentials and history projection, sensitivity levels, child-process environment filtering, redacted audit record expansion, strong-isolation marker admission and residual-risk notices; 2026-12-30 expanded synthetic replay and checked Windows real devices | Complete real Cursor/Codex sessions, remaining engines and platforms, and process isolation verification |
| [Web login and resource reading](web-login/README.md) | Partially implemented | Fake-IP resolution and error prompts, same-origin HTTPS login entry and form detection, CSRF, JSON results, per-round recommendations, on-demand paging, restricted details, and snapshot diagnostics; 2026-12-30 completed W01 and W02 synthetic-environment baseline capabilities (local Chrome/Edge, restricted rules, test sign-in, manual verification pause/cancel/timeout, single-page content, revocation and cleanup) | Real-password automatic sign-in awaits isolation admission; visible verification window, full 300-second wait, separate Edge rerun, and real-site compatibility verification |
| [Execution results and follow-ups](execution-results/README.md) | Implemented | Grouped pending items, manual next-item navigation, memory feedback links, submitted context filters, current-run delivery, evidence and review shortcuts, single appended message for retry and continue, policy obstruction recognition, filtering history by the current round's goal, ordered resource reads and permission feedback | Continuously check engine return formats and misjudgments |
| [Execution efficiency monitoring and guidance](execution-efficiency/README.md) | Implemented | Bounded current-turn activity, MVP actual-use observation, unified handling of review reminders from the top | See Section 7.1. Review reminder timing, misjudgment of normal long tasks, and per-engine correction effects |
| [Instructions and skills](instructions/README.md) | Implemented | `/` commands, definition and snapshot review, local skills, built-in presets, and MCP usage guidance | Continue adjusting presets based on usage feedback |
| [Standalone Todo page](todos/README.md) | Implemented | Standalone `/todos` entry, this repository's docs to-do list, and manually added JSON files | Extend maintenance capabilities based on usage feedback |

## TODO batched optimization phase closure

[This round's five batches of work](../system-optimization/README.md#dispatch) have reached a phase closure. Formal full regression remains serial; sharding is used only for diagnostics and candidate validation. Unfinished items continue to be maintained under the original modules and the general checklist's business trigger conditions; the admission conditions for K17 and real-password automatic sign-in remain unchanged.

## How to find the right module

Cross-module deviations, evolution goals, and system optimization backlog items are maintained separately in the [system optimization backlog](../system-optimization/README.md) (moved from module subdirectories to the root of `docs/`).


- To have the current task review other tasks, historical approvals, or instructions, see "Project development history search and review". To handle permission feedback from an execution or continue making changes, see "Execution results and follow-ups".

- For colleagues on the LAN to submit requests or materials through a browser, see "Iteration collaboration".
- To read project background, resources, and task history saved by OctoDay in another editor, see "OctoDay external MCP service".
- To troubleshoot whether a local Agent can load, call, or authorize third-party services in a directory, see "Local engine directory trust and third-party MCP management".
- To decide whether automatic authorization allows sensitive access and which data a task can read, see "Agent sensitive resource access control".
- To let tasks read web pages that require login, or to troubleshoot CAPTCHA, expired login, and page reading failures, see "Web login and resource reading".
- To maintain `/` commands, view local skills, or use the built-in `/is-ready` for pre-edit checks, see "Instructions and skills".

## Documentation responsibilities

Module documents cover feature boundaries, current behavior, decisions, backlog items, and acceptance. Cross-module operations are still covered in [Configuration and runtime](../configuration.md), [Tasks and workflows](../task-workflows.md), and [Development and HTTP API](../development.md). Experiment reports may be stored separately and linked by the relevant module with the verification scope noted.
