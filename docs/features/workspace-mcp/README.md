# OctoDay External MCP Service

Status: Partially implemented

User-level configuration is implemented. The background only discovers directories; registering, switching branches, adding worktrees, restarting, and rechecking never write project files. It does not change Git settings or the database.

[Module index](../README.md) · [Third-party service management for local engines](../engine-mcp/README.md)

Planning dependencies are in [Agent sensitive resource access control](../agent-resource-access/README.md). Workspace credentials continue to be limited to the shared scope; later verification will ensure they cannot be used interchangeably with task credentials or management sessions.

Workspace sharing, five read-only tools, and usage guidance are connected to the current workspace. P2.1 call recording, P2.2 call record queries, P2.3 usage, and local diagnostics are implemented: recording is enabled by default, the retention period defaults to 30 days and is configurable, pausing new records, independent confirmation for clearing, and data directory isolation are supported. P2.4 completed local checks and UI status; the external-client one-time verification protocol is not yet confirmed, so user client configuration is not generated or modified, and real clients only show unverified. P2.5 trend charts remain deferred.

## Existing features and usage

External agents query OctoDay resources in the current working directory. The project owner controls which workspaces connect and which iteration is shared. The service provides no tools to write resources, create tasks, approve, allow, or execute commands.

| Operation | Entry point | Result |
| --- | --- | --- |
| Set sharing scope | Project → Shared context | Choose the registered directory or an associated Git worktree; save follow-active-iteration, fixed-iteration, or project-resources-only |
| Configure client | Automatic setup or generate MCP configuration in the same panel | Cursor and Claude Code can be connected automatically; Codex and other clients can be configured manually |
| Maintain usage guidance | Instructions and skills → MCP | View tool parameters, return descriptions, and call examples; copy usage examples, full guidance, or open the connection guide |
| Stop access | Project → Shared context | Disable automatic setup or revoke manual connections separately. The two connection types are managed independently |

### Connection and troubleshooting

1. Keep OctoDay running. Newly registered projects have automatic setup disabled by default in the UI. After enabling it, click "Install user MCP and hooks" in "Shared context" to merge into the current user's Cursor (~/.cursor/mcp.json, ~/.cursor/hooks.json) and Claude Code (~/.claude.json, ~/.claude/settings.json, supporting CLAUDE_CONFIG_DIR) in one step. Manually connected entries with the same name and malformed files are not overwritten; issues are reported per file. Fix and recheck, then install as needed. Disabling blocks only that project and does not remove shared configuration.
2. For manual setup, generate a configuration in the target workspace and fill the server URL and authorization header into the client's user-level settings. Do not commit configurations containing tokens to the repository. The server persists only a token digest. If leaked, revoke the project's manual connection, then generate a new configuration for clients that still need access.
3. Open the same directory in the client and confirm directory trust and service enablement as required by the client. Start a new session and call `get_workspace_context` to verify the project, directory, and iteration. Cursor uses workspace variables; when the CLI passes placeholders as-is, it uses the process startup directory like Claude Code. The Cursor hook accepts only a single root; the Claude hook reads cwd. Open multiple roots in separate windows. Manual calls can specify an allowed workspace and cannot read arbitrary local directories.
4. If tasks are not found, first check the workspace and shared iteration, then confirm the task is not archived. When only links or paths are returned, obtain the body through the original permission channels. After a project is archived, existing connections can still read shared resources and history; creating new tasks requires restoring the project first.

### Tools and usage boundaries

| Tool | Input and typical use | Return and follow-up |
| --- | --- | --- |
| `get_workspace_context` | Read context at the start of each round | Verify project, workspace, iteration, background, Agent guidance, resource index, and versions |
| `list_workspace_elements` | Can filter by name, category, or type | Returns the resource index, distinguishing same-name entries by ID |
| `read_workspace_element` | Specify index ID, optionally a positive integer page | Returns body, reference, or restricted status. Long documents continue by sections or nextPage |
| `list_workspace_tasks` | Can search by title keywords; 10 groups by default, up to 20 | Lists latest round ID, status, delivery summary, and hasMore per conversation. Ask the user to choose among multiple candidates |
| `read_workspace_task` | Use the task ID from search results | View task goal, verification records, pending manual verification count, and workbench link; return to the workbench to handle |

### Guidance maintenance and effect

Built-in rules are read-only. Add up to 4,000 characters in "Edit guidance"; after saving, they are appended to the built-in rules. Clicking "Restore defaults" and then saving clears the supplement. If multiple people edit at once, a later submission of an older version is rejected; keep the draft first, then load the latest content.

All projects in the current data directory share this supplement. Do not write secrets or project-specific material. HTTP and stdio service initialization, automatic session hooks, and newly generated manual connection instructions use the same effective guidance. After updating, reconnect or start a new session; manually pasted copies must be copied again. Modifying guidance does not expand the authorization scope.

### Implementation and verification basis

- [Usage guidance and call records page](../../../src/config/WorkspaceMcpGuide.tsx), [usage and records components](../../../src/config/WorkspaceUsage.tsx), [shared configuration](../../../src/projects/WorkspaceSharing.tsx), [tool definitions](../../../shared/workspace-tools.ts), [guidance storage](../../../server/workspace/instructions.ts), [call records and statistics](../../../server/workspace/calls.ts), [local diagnostics](../../../server/workspace/diagnostics.ts). `GET/PUT /api/workspace-guidance` reads and writes the supplement, checking the last-read value on write; `/api/workspace-usage`, `/api/workspace-calls`, and the shared check endpoint are only for the local workbench.
- [Workspace resolution](../../../server/workspace/sharing.ts), [automatic setup](../../../server/workspace/mcp-setup.ts), [context](../../../server/workspace/context.ts), [history tasks](../../../server/workspace/tasks.ts). For API scope, see [Development documentation](../../development.md).
- [Workspace integration tests](../../../tests/workspaces.test.ts) cover manual and automatic connections, hooks, and workspace isolation. [Page tests](../../../tests/browser/skill-sources.spec.ts) and [language tests](../../../tests/browser/language.spec.ts) cover editing, refreshing, restoring, and narrow screens. The actual loading in real third-party clients must be checked separately.

## P2 Usage and connection verification (partially implemented)

The goal is to let users determine which tools an external Agent called, in what form it read resources, and where it was blocked. A successful service response only proves the call completed, not that the model understood or followed the resources.

"Usage" and "Call records" have been added in "Instructions and skills → MCP", with "Usage guidance" open by default. Project authorization, sharing scope, and connection revocation continue to be managed in "Project → Shared context"; the sharing page adds local diagnostics and "Check connection".

### P2.1 · Record calls and distinguish sources

- [x] Record tool calls uniformly in the [external MCP service](../../../server/workspace/mcp.ts), recording each call once. Covers manual HTTP and automatic stdio forwarding, excluding handshakes, tool listing, and proxy duplicate counts.
- [x] Record connection method (automatic, manual) and call type (tool call, session hook injection, connection verification) separately. Check source markers in the [stdio proxy](../../../server/workspace-stdio.ts) and [session hook](../../../server/cursor-workspace-hook.ts). Hook calls are recorded once after the local /mcp request is marked `callType=hook`; the stdio proxy only forwards and does not record duplicates. Show unknown when reliable evidence is missing; do not infer the client from the proxy name.
- [x] Mark execution result and material return separately. Execution results distinguish success, failure, timeout, and cancellation. Successful returns further distinguish body, index, reference only, no match, restricted, and partial anomaly. Authentication failures are summarized separately and are not linked to unverified projects.
- [x] Store in the current data directory's SQLite the time, duration, project and workspace identifiers, iteration, tool, source, result, object ID, page, count, and filtered reason code. Names are queried by ID; after the original object is deleted, show "Original object deleted".
- [x] Do not store keys, authorization headers, original search terms, full requests or responses, resource bodies, task replies, or raw errors. Provide entry points to disable recording and clear records, and clean up according to the retention period. Recording failures do not affect MCP responses, and historical data is not fabricated.

**Acceptance (passed)** The same proxy call produces only one record. Hook reads can be distinguished from ordinary tool calls. `tests/workspaces-usage.test.ts` verifies disabling, clearing, expired cleanup, data directory isolation, authentication failures, and that sensitive content is not persisted; `tests/k12-integration.test.ts` verifies that directory migration retains records and does not write back to the original directory.

### P2.2 · Call records

- [x] Reverse chronological order, grouped by day and paginated; supports filtering by project, workspace, tool, result, source, and date. The list shows time, project, tool, result, and duration.
- [x] Expand to view the actual workspace, shared iteration, connection method, call type, return status, and actionable reasons. Jump to the corresponding project, resource, or task according to permissions. Client information remains unknown when reliable evidence is missing and is not inferred from the proxy name.

| Tool | Detail focus |
| --- | --- |
| get_workspace_context | Matched project and iteration, background, guidance, resource count |
| list_workspace_elements | Whether filtered, match count |
| read_workspace_element | Resource name, type, page, body or reference, access restrictions |
| list_workspace_tasks | Match count, whether more candidates exist |
| read_workspace_task | Task title, execution status and pending verification count at call time |

**Acceptance (passed)** The timeline can distinguish reading the index, obtaining body text, returning only a link, and restricted access. After the original object is deleted, "Original object deleted" is shown; after archiving or switching sharing scope, details and jumps still follow access restrictions. `tests/browser/workspace-usage.spec.ts` covers desktop and narrow-screen display, filtering, and details.

### P2.3 · Usage

- [x] Supports today, last 7 days, last 30 days, and project filtering. Shows call count, active projects, call success rate, failed calls, and tool distribution. Clicking a tool or failure count opens the record page with filters applied.
- [x] Counts ordinary tool calls by default. Session injection is listed separately; verification, handshakes, tool listing, and authentication rejections are not counted. Active projects are deduplicated by projects with ordinary calls during the period. Success rate is calculated as normal returns divided by normal + failed + timeout total; cancellations are listed separately; with no samples, show "No data".
- [x] Failed calls count failures and timeouts. Reference-only, restricted, no match, and partial anomaly are shown separately to help trace whether materials are actually readable.
- [x] The project overview reuses the [shared configuration](../../../src/projects/WorkspaceSharing.tsx), showing connection method, last call, call count, and failure count. Expansion distinguishes the main directory and each worktree and provides an entry to view records; the shared configuration dialog provides local checks.

**Acceptance (passed)** Under the same filters, overview numbers can be checked item by item against records. Projects with configuration enabled but no calls yet are still visible. `tests/workspaces-usage.test.ts` checks statistics and record criteria.

### P2.4 · Two-level connection verification

- [x] Local checks of directory, binding, shared iteration, automatic configuration, service response, tool list, and context read. Show passed, failed, and unverified separately. Manual connections save only a token digest; when credentials are missing, do not rebuild connections or generate new keys on the user's behalf. Check results are provided through `GET/POST /api/workspaces/:id/check` and `diagnostics` in `GET /api/workspaces/:id`; `tests/workspaces-usage.test.ts` covers fixed/following/missing iterations, directory migration, archive/restore, and connection revocation.
- [ ] **M01** Real-client verification provides copyable instructions asking the external Agent to call get_workspace_context. Associate this verification with a short-lived one-time identifier and verify the actual project, workspace, and iteration. Support waiting, cancellation, timeout, and re-verification.
- [ ] **M02** The result shows call time and match scope. Unrelated calls, automatic session injection, expired or duplicate identifiers must not trigger verification success. Preserve ordinary calls from old clients without verification identifiers.

**Acceptance (partially passed)** When the local check passes and no external call has occurred, show "External client not verified"; real-client verification is not live and is not marked successful. Real-client results and simulated tests are recorded separately.

### Minimal compatibility protocol proposal (pending confirmation, not live)

- The local endpoint `POST /api/workspaces/:id/verify` generates a one-time random identifier and returns copyable instructions; it records the expected project, workspace directory, shared iteration, issue time, and a 120-second validity period. Concurrent verifications keep only the latest pending verification; re-verification invalidates old identifiers, and cancel or timeout immediately invalidates the identifier.
- `get_workspace_context` adds an optional string parameter `verification` (without changing existing required parameters; old clients without this parameter still call normally). Only calls authenticated through existing connections, matching the actual workspace and shared iteration, and with `callType=tool` can consume the identifier; session hooks, manually crafted unrelated calls, wrong directories, expired, duplicate, and late responses must not succeed. A successful result saves only the verification record (time, project, workspace, iteration), not resource bodies, search terms, or credentials.
- When recording is disabled, keep short-lived pending verification identifiers only in memory, not in call records; discard them on restart, directory switch, cancellation, or timeout. Unknown sources and unverified projects remain "unverified". Client implementation, real calls, and protocol parameters must not ship as default behavior before confirmation.

### P2.5 · Deferred

- [ ] **M03** Call trend charts and more statistical dimensions. First confirm that core records and statistics meet troubleshooting needs.

### Connection and rollback boundaries

The record and statistics endpoints are only for the local workbench to read and do not grant external agents permission to query other clients' records. When writing fails, the tool's original result is still returned; the UI must explain that statistics may be incomplete. Clearing and pausing recording are separate operations: pausing/disabling only stops new records, while explicit "Clear" requires user confirmation. Data directory migration copies the current database and call records; the original directory database keeps its original snapshot; after switching to another directory, records from the previous directory are not shown and incomplete verification is not carried over.

When verifying, cover at least one successful sample with a correctly bound directory, as well as failure samples for wrong directory, expired identifier, automatic hook read, and unauthorized access. When recording is disabled or P2 is rolled back, the original five tools, connection configuration, and ordinary calls remain available.

### Confirmed decisions and remaining items to decide

Confirmed (2026-12-25):

- **Rollout order.** Proceed in order from P2.1 to P2.4, prioritizing making call records queryable; P2.3 statistics and P2.4 connection verification are added in turn after records are queryable.
- **Privacy and retention.** Enable local call recording by default; the retention period is configurable, default 30 days. Disabling/pausing recording only stops new records and does not automatically clear history; "Clear existing records" is a separate operation requiring secondary user confirmation. Strictly follow the P2.1 field boundaries and do not store keys, authorization headers, original search terms, bodies, or raw errors.
- **Statistics criteria and source display.** Follow the original text: count ordinary tool calls by default, session injection listed separately, verification/handshake/tool listing/authentication rejection not counted, cancellation listed separately; when reliable evidence is missing, show "Unknown" for source, do not infer the client from the proxy name, and do not treat unconfirmable calls as active agent consultation.
- **Deferred items.** P2.5 call trend charts remain deferred until P2.3 core statistics prove they meet troubleshooting needs.

Small items that still need confirmation before implementation (do not affect P2.1 record persistence first):

1. **Connection verification carrier.** Whether to add an optional one-time verification parameter to `get_workspace_context` (without changing required parameters of existing tools), and whether to allow memory-only short-lived verification when recording is disabled.

## Delivery checks

- [x] Synchronize Chinese and English UI, help, and relevant API documentation. Run pnpm build, node --test tests/i18n.test.ts tests/browser/language.spec.ts, and corresponding module tests.
- [x] Use isolated services and test data to verify desktop and narrow-screen loading, success, failure, empty states, filtering, and cancellation. External service coverage includes [workspace integration tests](../../../tests/workspaces.test.ts), [call record tests](../../../tests/workspaces-usage.test.ts), and [page tests](../../../tests/browser/workspace-usage.spec.ts), recording automatic and manual connection results separately.

## Legacy project configuration and verification

Retain legacy project binding or manual configuration as a compatibility method. First verify user-level connections in a worktree without legacy configuration, confirming it points to the correct iteration. Then run `node server/workspace/clean-mcp.ts "<absolute-workspace-path>"` from the OctoDay root to preview, and append `--apply` after confirmation. Clean only untracked entries matching the content generated by the current installation; fully generated standalone files can be deleted. Tracked, old-path, or custom entries need manual checking; do not restore entire files containing local modifications. Process each worktree separately.

[Workspace tests](../../../tests/workspaces.test.ts) cover user-level connection, branch switching, cleanup, and permissions; [UI tests](../../../tests/browser/projects.spec.ts) cover installation and enabling/disabling. Real client GUIs, multi-root windows, and remote workspaces still require separate verification.

### K17 compatibility analysis and isolated verification preparation (2026-12-30)

- The existing `get_workspace_context` parameter `workspace` remains optional; the proposed one-time `verification` is also optional, and omitting it leaves behavior unchanged; fully compatible with old clients and existing tool parameters.
- Isolated verification preparation covers: consume only once, expired/cancelled/duplicate identifiers, wrong directory, iteration mismatch, session hook calls not triggering success, memory-only state when recording is disabled, restart/directory-switch cleanup; currently this parameter is not live and real client configuration is not modified.
- Before protocol confirmation, local check results and external call records are displayed separately; any configuration's existence or historical ordinary calls will not be marked as "external client verified".

<a id="dispatch"></a>

## Batched handoff · Dispatch after conditions are met

**M01 and M02 share the K17 one-time verification decision.** It currently remains pending confirmation. Only after the owner confirms the optional parameter and the memory-verification policy when call recording is disabled will the following work be scheduled. If not approved, retain the existing distinction between local checks, real calls, and unverified status.

1. M01 first verifies compatibility in the [workspace tools](../../../server/workspace/mcp.ts) and [diagnostics entry](../../../server/workspace/diagnostics.ts) according to the protocol above. Restrict project, directory, and iteration; validate one-time consumption, cancellation, timeout, re-initiation, and directory switching. Ordinary calls remain unchanged.
2. M02 connects the UI after M01 server-side verification passes. Check actual call time, match scope, and failure recovery. Old clients, unrelated calls, automatic injection, replay, and late responses must not produce a successful status. Without a real client, record only isolated results.
3. Run `node --test tests/workspaces.test.ts tests/workspaces-usage.test.ts tests/browser/workspace-usage.spec.ts` and synchronize Chinese and English help. On rollback, cancel incomplete verification and restore the original protocol entry without changing user configuration.

**M03 remains deferred.** Only when existing call records and filters cannot answer a specific troubleshooting question, first record the question, current data gaps, and expected decision, then evaluate aggregate display. Do not add body collection or extend default retention for trend charts.

Return to [batch scheduling and delivery rules](../../system-optimization/README.md#dispatch).
