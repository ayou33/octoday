[中文](development.md) | English

# Development & HTTP API

For installation and startup steps, see [Quick Start](../README.md#quick-start). For environment variables and data paths, see [Configuration & Runtime](configuration.en.md).

## Local clients

Pair via `POST /api/session` (`{"code":"…"}`) and retain the HttpOnly session cookie. Check via GET. Release scripts exchange the environment variable `OCTODAY_PAIR_CODE` once. Unauthenticated requests receive HTTP 401.

Foreground activity posts `{"activity":true}` to `/api/session` to renew access for 12 hours. GET does not renew access. Keep the `proof` returned by pairing and authenticated GET in page memory only. For 12 hours after idle expiry, user confirmation posts `{"confirm":"<proof>"}` with the original cookie. Success rotates both. Retry once after recovery only for pre-dispatch 401 responses marked with `X-Octoday-Session` (`confirm` or `pair`). On the SSE event `session-expired`, check the session and resume task progress with `after` after recovery.

Only local task processes receive `OCTODAY_CONTEXT_TOKEN` for `GET /api/runs/:id/context[/:entry]?stage=N` and the following [project history](features/project-history/README.md) projections (`Authorization: Bearer <token>`) during the current attempt. MCP authentication is independent. Never place credentials in URLs.

Five GET paths under the caller’s `/api/runs/:id/` require zero-based `?stage=N`: `project-runs`, `project-runs/:targetId`, `project-runs/:targetId/events`, `instructions`, `instructions/:instructionId`. Provider tools are `list_project_runs`, `read_project_run`, `read_project_run_events`, `list_instructions`, `read_instruction` respectively. Pass the target as `id`; providers receive no token.

Pass `nextCursor` as `cursor` (default `limit` 20, maximum 50). Filter runs by title or ID via `query`, `status`, `archived`, `executor`, `iterationId` and update dates `from/to`. Filter events by `stageIndex/attempt/kinds` (default 100, maximum 200). Keep the initial `through` and pass `nextAfter` as `after` while `hasMore`, even on empty pages. Use comma-separated values over HTTP and arrays in tools. Request `kinds=audit` for history access audits. For long records pass `nextOffset` as `offset`, concatenate `fragment` values and parse JSON. `access=summary` or `disclosure=filtered` signals limited evidence. When `access=summary`, responses also include `limitation` and an allowlisted `restrictionReasons` array (`history_summary_only`, `api_history_disabled`, `project_unavailable`, `local_experience_context`, `guide_restricted`, `no_stage`, `resource_missing`, `resource_removed_from_stage`, `authentication_required`, `stage_unselected`, `sharing_excluded`); conservatively, free text stays withheld if any source is restricted and only reason codes are returned. Runs or attempts with `hasError: true` carry an allowlisted `errorCategory` (`stopped`, `timeout`, `auth_failed`, `permission_denied`, `process_start_failed`, `session_error`, `executor_failed`) rather than raw error text. Disabled access returns 403; missing and out-of-scope targets both return 404.

## Code Entry Points

| Directory | Contents |
| --- | --- |
| `src/` | React, TypeScript, and Vite single-page app using URL hash routing |
| `server/` | Node.js HTTP server providing pages, JSON APIs, SSE, and MCP, plus execution orchestration and SQLite persistence |
| `shared/` | Types, Zod schemas, and business rules shared between frontend and backend |
| `tests/` | Pure-logic tests, API & workflow integration tests, and browser end-to-end tests |

For locating code by feature, key business rules, and help documentation update requirements, see [Project Guidelines](../AGENTS.md) (in Chinese).

## Development & Verification

In development mode, Vite provides frontend HMR. After TypeScript files in `server/` or `shared/` change, the dev server waits for active and queued tasks and pending writes to finish before automatically restarting and reloading the browser page.

| Command | Purpose |
| --- | --- |
| `pnpm build` | TypeScript type checking and Vite build |
| `pnpm style:check` | Check hardcoded colors, unused CSS variables, and non-standard font sizes/radii/z-index against the [style baseline](style-baseline.md) (in Chinese) |
| `node --test tests/run-summary.test.ts tests/run-text.test.ts tests/plan-summary.test.ts` | Example pure-logic tests |
| `pnpm test` | API and workflow regression suite using mock CLIs to cover handshakes, auth, session config, and interactions |
| `pnpm test:browser` | End-to-end UI verification using Playwright and a local browser |

Server startup/restart and the two integration test commands are intended to be run by the user, since the test helpers spawn temporary OctoDay servers. CI runs build and backend regression tests on Windows, macOS, and Ubuntu. [Test Helpers](../tests/support.ts) · [CI Workflow](../.github/workflows/engine-matrix.yml)

## HTTP API

The UI calls the local server via same-origin `/api`. Common routes are listed below; for complete handlers and request validation, see [Server Routes](../server/http/api.ts) and [Shared Validation Schemas](../shared/schemas.ts).

| Method & Path | Purpose |
| --- | --- |
| `GET /api/ping`, `GET /api/catalog` | Check server health, or fetch projects, iterations, resources, executors, templates, local skills, and scan source status |
| `GET /api/skills?projectId=…`, `POST /api/skills/refresh` | Scan project, user, and manually registered skill directories, returning skills and source status; refresh clears the parse cache before scanning |
| `PUT /api/skills/:id`, `GET /api/skills/:id/content`, `POST /api/skills/:id/open`, `GET/POST /api/skills/sources`, `PUT/DELETE /api/skills/sources/:id` | Enable or disable a skill; read a skill file's full text on demand for management preview; open the skill file with the local system's default application; read or register manual scan directories (absolute path, optional project association); disable, enable, or remove manual sources and return the updated scan immediately |
| `GET /api/directories?path=&files=1` | Browse directories, optionally including files |
| `POST /api/config/accounts`, `PUT /api/config/accounts/:id` | Form login uses `type=form`, `credentialSource=saved`, `username` and `webLogin` (target required, login, submit and marker omitted or blank for automatic detection). Supply a write-only password on creation or binding changes. The URL resource value must equal target. Optional `webLogin.detailPath` accepts a path such as `/items/`. During an active attempt the context endpoint accepts `resource:<id>:detail:<ref>` from the returned text. Response `access` includes method, source, fetch time and pagination. System event `resource_access` records login attempts and read results. `basis` describes selection only (`explicit`, `matched`, `on-demand`). New requests include `cacheMiss` (`empty`, `expired`, `changed`, `policy`) and successful network responses indicate reuse permission in `storage`. Older events may omit these fields. |
| `POST /api/config/:kind`, `PUT/DELETE /api/config/:kind/:id` | Create, update, or delete projects, iterations, resources, accounts, engines, templates, etc. |
| `POST /api/resource-health/:id` | Check a saved local path or fetch an enabled online document. Returns only `available`. Archived and link-only resources cannot be checked |
| `PUT /api/task-quality/strategy` | Set project-wide ranking with `projectId`, `mode` (`adaptive` or `baseline`) and current `revision`. Stale revisions return 409 |
| `GET /api/task-quality?projectId=…&iterationId=…` | Quality and offline replay for up to 100 completed records. `strategy` includes settings, trends, groups and paired ranking results. Iteration ID is optional. `observed` lists resource IDs sent, inherited or successfully accessed |
| `PATCH /api/config/projects/:id`, `PATCH /api/config/iterations/:id` | Update project or iteration status such as archiving |
| `DELETE /api/config/projects/:id` | Permanently delete an archived project and its associated data. The JSON body confirms the exact `name` and current `archivedAt` |
| `GET /api/config/plan-items`, `GET /api/config/plan-day-marks` | Read plan items and day marks |
| `GET/PUT /api/workspaces/:id`, `POST/DELETE /api/workspaces/:id/connection` | Read or save sharing settings, and generate or revoke manual MCP connections |
| `GET /api/engines/:id/health?projectId=…` | Check local engine connection (`projectId` optional) |
| `GET/POST /api/model-apis`, `PUT/DELETE /api/model-apis/:id` | Manage provider API profiles |
| `POST /api/model-apis/:id/health` | Check provider API key and model |
| `GET/PUT /api/preferences`, `GET/PUT/POST /api/prompt-optimizer` | Read or update preferences, manage prompt optimization, and generate optimized drafts |
| `GET /api/todos`, `POST /api/todos` | Read document checklist todos from this repository's docs and manual todos from `todos.json` in the active data directory, or add a manual todo (title 1–200 characters). The standalone page is `GET /todos` and requires a valid management session |
| `PATCH /api/todos/:id`, `DELETE /api/todos/:id` | Rename or delete a manual todo; returns 404 when the item does not exist |
| `POST /api/runs/:id/review/:itemId` | Save a review. Items can reference an in-scope `resourceId` at creation. A failed review with a `cause` other than added scope can include a `correction` for approval |
| `PUT /api/experiences/:id` | Review or edit a rule by revision with optional `module`, `stageName`, `trigger` and `exclude` filters |
| `POST /api/experiences/:id/merge` | Send `revision`, `otherId`, `otherRevision` and `text` to merge similar rules in the same scope, preserve sources and disable the second rule |
| `POST /api/experiences/:id/fact` | Send `revision`, `name`, `text` and optional `factKey` to create a pending fact in the original scope, excluded from model API sharing by default |
| `GET /api/experiences`, `GET /api/experiences/pending-count` | Read the experience library, or the pending-experience count used by the sidebar badge |
| `GET/POST /api/runs`, `GET/PUT /api/runs/:id` | List, create, or save runs; archived runs return summary fields needed for restoration. Pass optional `strongIsolation: true` to require OS-level strong isolation: no executor provides it yet, so pending runs can be saved, while direct start, starting, inherited continuations, retries and execution fail with 409 `strong_isolation_unavailable` and launch checks list it as a blocker. Off by default; ordinary tasks are unaffected |
| `DELETE /api/runs/:id` | Delete a never-started run (JSON `revision`), or an archived conversation (JSON `archivedAt`; batch via `DELETE /api/runs` with a `runs` array) |
| `GET /api/runs/page`, `GET /api/runs/:id/related` | Paginate task history and fetch the current follow-up chain |
| `GET /api/runs/recent-groups?projectId=…&iterationId=…&limit=…` | List recent task groups for a project or iteration. Each group includes the source, the latest matching task, and the fork count. The iteration is optional and the default limit is five groups |
| `GET /api/runs/recent-groups?scope=overview&limit=5` | Fetch recent tasks for all unarchived projects in one request, grouped by project ID. Entries contain the title and latest run ID. The default is five per project, with a maximum of 30 |
| `GET /api/plans/calendar?startDate=…&endDate=…` | Read manual plans, scheduled iterations, project tasks, date marks, and the relevant same-day ordering in one response |
| `GET /api/plans/task-candidates?projectId=…` | Page through unscheduled project-level task roots. Supports `query` and `cursor` |
| `POST /api/plans/tasks/:id`, `POST /api/plans/iterations/:id` | Set the initial schedule in place using a project ID, start and end dates, status, and optional notes. Returns 409 when a schedule already exists |
| `POST /api/plans/order` | Save the order of mixed calendar entries sharing a start date with `{ date, ids }`. Entries outside the submitted list keep their positions |
| `POST /api/config/plan-items/reorder` | Backward-compatible manual sorting. Send all manual plan IDs for the date and receive the updated manual plans. Returns 409 if that set has changed |
| `GET /api/runs/:id/context-difference` | Inspect context differences for an unstarted run |
| `GET /api/runs/:id/context/:entryId?stage=N` | Fetch full context entry content on demand (`stage` is 0-indexed) |
| `GET/PUT /api/runs/:id/prompt?stage=N` | Preview, save, or reset auto-generated stage prompts |
| `POST /api/runs/:id/optimize-prompt?stage=N` | Generate optimization suggestions for the current prompt body |
| `POST /api/runs/:id/{start,advance,stop,retry,archive,unarchive,approval,followup}` | Start, advance, stop, retry, archive, unarchive, switch approval mode, or send follow-ups |
| `POST /api/runs/:id/interactions/:requestId` | Respond to approvals, questions, or form requests |
| `GET /api/runs/:id/events` | Subscribe to the run's SSE event stream |

### SSE & Request Limits

SSE uses each event's `seq` as its event ID. When reconnecting with a `Last-Event-ID` header or `after` query parameter, the server replays saved events after that sequence number. If the pending send buffer exceeds 4 MiB, the server closes the connection.

The server validates `Host`, `Origin`, and `Sec-Fetch-Site`. Standard JSON request bodies are capped at 2 MB, with an additional inline image quota for creating and editing runs. Production build mode enables CSP and related security headers restricting resource origins and framing. [Server Implementation](../server/index.ts) · [Image Quota](../shared/goal-images.ts)

## Iteration collaboration

Local GET /api/collaboration/source?taskId=… returns the source. POST /api/collaboration/linkTask accepts requestId and taskId in the same project and iteration. POST /api/collaboration/progress takes requestId and supports start, update, deliver and close. Collaborators can only POST feedback or complete on their own /collab-api/requests/:id/progress. Both accept revision, operation (UUID), action, note and optional instructions, links and attachments (base64 data). Duplicate operations are deduplicated. Stale revisions return 409. The phase is separate from status. The round counts deliveries. Details include events.

Local GET snapshot accepts requestId. GET candidates also accepts task (title or ID) and offset, 50 per page. POST /api/runs accepts collaborationSource {id,revision} for atomic linking and protected feedback. Delivery source {id,stage,attempt} is private, with zero-based stage and one-based attempt. Changed payloads using the same operation return 409. A new request may reference previousId for a finished request owned by the same collaborator in this iteration.

Scope local status by iterationId. Use view=summary for counts and status, view=list for open summaries and processed records (page=0 for the latest five, then 25 per page), or view=detail with requestId for versions and taskMissing. Add settings=1 for collaborators. Omit view for legacy behavior. HTTPS GET /check tests connectivity without a session. Client requests include X-Collab-Identity to detect identity changes (409).

Loopback only · GET /api/collaboration/status?iterationId=… · POST /api/collaboration/{start,stop,autoStart,open,close,invite,revoke,disable,enable,delete,preview,commit,needs_info,rejected}. `status` also returns `autoStart` (start-on-restart checkbox), `autoStartError` (auto-start failure reason, empty when none) and `lastConfig` (last saved `{host,port,dns}`). `autoStart` takes `{enabled,host?,port?,dns?}`; when `enabled` is true it requires valid `host`, `port` (1024-65535) and `dns` (may be empty). Preview tokens expire after ten minutes. delete permanently removes a collaborator without requests or attachments and returns `{deleted:"removed"}`. It anonymizes a disabled collaborator with submissions and returns `{deleted:"anonymized"}`. A collaborator with submissions who is still active gets 409 `guest_active`.

HTTPS · GET /collab-api/session · POST /collab-api/invitation/:token/redeem · GET/POST /collab-api/iterations/:id/requests · POST /collab-api/requests/:id/{version,withdraw} · GET /collab-api/attachments/:id · X-Collab-CSRF.

Local collaboration API under /api/collaboration/

- GET pending lists each pending request in unarchived projects and iterations (request ID, project, iteration, title, current version, collaborator name and update time), newest first. GET storage returns byte counts, limits, retention days, requests in the next batch and a confirmation token.
- POST limits accepts global and guest in MiB and days in whole days. POST cleanup requires the current token and rechecks references inside the transaction (100 attachments per batch). POST renew reissues the local leaf certificate.
- POST preview accepts an elements array and optional task with templateId, ranges, offsets, instructions, skills, args and excludeNew indices. The delivery array separates stage selection, appending and effective sharing. POST commit rechecks request version, configuration and skill contents.
