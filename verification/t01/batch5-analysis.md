# Batch 5 (S02 / S03 / S10) Pre-implementation Read-Only Analysis

> Translated from the original Chinese report. Commands, captured output, identifiers, and recorded test names are preserved verbatim.

> This document retains the verification evidence from the time it was written. For current conclusions see [Final acceptance](formal-acceptance.md) and [batch closure records](../../docs/system-optimization/README.md#dispatch); historical assignments and temporary recommendations are no longer being executed.

- Time: 2026-12-30 20:05 (local time); read-only review of the current workspace, without modifying implementation files.
- Basis: `docs/system-optimization/README.md` (batch table, batch 5 execution card, S02/S03/S10), `docs/features/README.md`, `docs/features/knowledge-reuse/README.md`, `docs/features/iteration-collaboration/README.md`, `docs/features/execution-results/README.md`, `docs/FEATURES.md`, `src/App.tsx`, `src/routes.ts`, `src/tasks/TaskActionSlot.tsx`, `src/experiences/*`, `src/help/HelpView.tsx`, `src/i18n/*`, and related browser tests.
- Note: this analysis only determines "whether there is real business trigger" and the minimum scope; it is not an implementation plan and does not imply approval to create new modules or frameworks.

## 0. Conclusions first

1. **The current workspace has no new business requirement that directly triggers the S02, S03, or S10 architecture changes.** The experience-library workstream (K00–K24) has concluded; the `#/experiences` page, source lookup, internationalization, and help are all available. The task action slot currently has only one real action (collaboration source lookup), with no business demand for a second action, ordering, permissions, or exception isolation.
2. **S02 and S03 should remain as TODOs, with no new empty frameworks.** Modifying `App.tsx`/`routes.ts`/`TaskActionSlot.tsx` solely for "typed registration" or "revocable registration" has no user-visible benefit and expands the core-file change surface and regression scope, directly conflicting with "architecture changes without clear business benefit remain TODOs."
3. **S10 cannot be closed**: the collaboration module has verified interface namespace registration/disposal, lifecycle, disable/recovery, transactions, and task linkage, but there is no second business module, independent page registration, or task action slot registration evidence. The recommendation is to keep the TODO and only consolidate existing collaboration evidence; do not add a formal "read-only Git status module" just for verification.
4. If the main Agent later confirms a real business change (for example, new functionality on the experience-library page, or a second real task action/module), work can proceed according to the division in Section 5; the shared file `src/App.tsx` must be merged at a single point and must not be modified in parallel by S02 and S03.

## 1. Current static assembly facts (2026-12-30 20:05 workspace)

### 1.1 Routing and navigation (`src/routes.ts`, `src/App.tsx`)

- `src/routes.ts:6-22`: `pages` is a static object with 14 pages (projects, runs, experiences, plans, settings, templates, commands, accounts, prompts, preferences, storage, collaboration, help, about); each `label` is a `tr(...)` getter and each `icon` is a Lucide component; `Page = keyof typeof pages`. There are no page IDs, module ownership, versions, enabled states, permissions, or lazy-loading declarations.
- `src/routes.ts:28-75`: `readRoute(hash)` parses `#/<page>/<id>/...` and query parameters. Unknown pages fall back to `projects` at `:49`; `id` is accepted only for projects/runs/templates/experiences; experience-library query parameters `status` and `item` are parsed at `:71-73`, and `status` accepts only `pending|active|dismissed|disabled`.
- `src/routes.ts:82-85`: `pageHash(page, id, iterationId)` generates hashes; also `resourceHash` (`:77`), `collaborationHash` (`:87`), `taskHistoryHash` (`:91`), and `attentionHash` (`:96`).
- `src/App.tsx:31-48`: 15 pages/dialogs are statically declared through `React.lazy` and conditionally rendered by `route.page`; lazy loading already exists but is not derived from a registry. `ExperiencesView` is at `:43`, `HelpView` at `:44`.
- `src/App.tsx:49-55`: `workspacePages = ['projects','runs','plans','experiences']`, `supportPages = ['help','about']`, `catalogFreePages = new Set(['help','about'])`, and `navigationGroups` (5 execution-configuration pages, 3 system-settings pages) are all static lists.
- `src/App.tsx:183-190` breadcrumbs, `:192-209` `navLink` (including the experiences pending-review badge at `:197-198`), `:245-249` page-level error prompt, `:243` `preferences-main` container class for preference-type pages, `:253` `PageBoundary key={route.page} label={pages[route.page].label}`, and `:254-292` page switch are all hard-coded by page name.
- `src/App.tsx:109-112`: `useCollaborationPending`, `useTaskAttention`, and `usesCatalog` are likewise assembled by page name/global state.

### 1.2 Permissions, error boundaries, and styles

- Permissions: `src/main.tsx` first renders `ManagementAccess` (`src/ManagementAccess.tsx`) and mounts `App` only after the local management session passes; `server/index.ts` uniformly validates through `LocalAccess` before HTTP dispatch. **There is no page-level permission model** and no module enable/disable flag; experience-library APIs (`server/http/api.ts:575-625`) also belong to `/api/experiences*` under the management session. The collaboration collaborator side is an independent HTTPS entry point that does not enter `App`.
- Error boundaries: `src/components/PageBoundary.tsx` wraps a single page, catches rendering exceptions, and shows a reload prompt; `App.tsx:253` uses `route.page` as key. In-page data errors use `ErrorLine` (`App.tsx:245-249`, `ExperiencesView.tsx:132,155`, etc.). **There is no module-level error boundary**; `TaskActionSlot` has none either.
- Narrow screens and layout: `src/styles/layout.css:309` `.action-row` is `display:flex; flex-wrap:wrap; gap`; `src/styles/responsive.css:73,121` adjusts `.run-heading` wrapping and margins. `tests/browser/navigation.spec.ts` covers workspace group collapse and 390px navigation active-item visibility and height; `tests/browser/experiences*.spec.ts` covers experience-page interactions; `tests/browser/collaboration.spec.ts` covers the 360/390px collaboration page and request panel. No dedicated multi-action/narrow-screen test for `TaskActionSlot` was found.

### 1.3 Task action slot (`src/tasks/TaskActionSlot.tsx` and callers)

- `src/tasks/TaskActionSlot.tsx:1-11`: only `TaskActionProps = { id; project; iteration }`, `TaskAction = { key; component }`, the `TaskActions` context (default empty array), and traversal rendering by `TaskActionSlot`. **There is no register/unregister API, ordering field, permission predicate, action shell, error boundary, or empty state**.
- Only Provider: `src/App.tsx:30` `const taskActions = [{key:'collaboration.source',component:TaskSource}]`; `src/App.tsx:268-274` wraps `RunView` with `TaskActions.Provider`. The entire array is a module-level constant.
- Only consumer: `src/run/panels/RunHeader.tsx:53-54`. `TaskActionSlot` is rendered only when `run.iteration && !iterationArchived && !projectArchived`; this is currently the only "visibility filtering."
- Only action: `src/collaboration/TaskSource.tsx:8-23`. `pollVisible` GETs `/collaboration/source?taskId=` every 30 seconds (`:10-17`); on failure it silently calls `setSource(null)` and returns `null`, displaying no error and not throwing to the page; on success it renders a link button with `collaboration.sourceRequest`/`verifyNow` + stage label (`:19-21`). The server route is at `server/collaboration/http.ts:49`, reading `owner.source(taskId)` (`server/collaboration/owner.ts:231-234`).
- Existing browser coverage: `tests/browser/collaboration.spec.ts:635,638` and `collaboration-knowledge.spec.ts:88` verify that the API returns the source; `tests/browser/tasks.spec.ts:249` verifies built-in buttons in the `任务操作` group (continue/retry, etc.), but does not cover multiple extension actions coexisting, permission filtering, action exceptions, or narrow-screen slot layout.

## 2. S02 Experience-library page and navigation

### 2.1 Current capability and real demand

- The page exists and is available: `src/experiences/ExperiencesView.tsx`, route `#/experiences[/:projectId]?status=&item=` (`routes.ts:71-73`, `App.tsx:265`), lazy loading is wired in (`App.tsx:43`), bilingual copy is in `src/i18n/{zh-CN,en}/experiences.ts` and `common`/`labels`, help is in the `help-experience` section (about 900 lines) of `src/i18n/{zh-CN,en}/HelpContent.tsx` and the topic list at `src/help/HelpView.tsx:37`, all guarded by `tests/i18n.test.ts` and `tests/browser/language.spec.ts`.
- Old addresses: `#/experiences` and `#/experiences/:projectId?status=&item=` have not changed paths/parameters since "手动记录与管理项目记忆" (commit `07b15af`); existing entries are generated by `src/experiences/MemoryReceipt.tsx:8`, `src/experiences/KnowledgeMaintenance.tsx:111`, `src/run/RunReview.tsx:229`, `src/run/RunExperiences.tsx:18`, and `src/projects/ProjectsView.tsx:320`. No retired paths or aliases needing redirects were found; unknown pages uniformly fall back to `#/projects` (`routes.ts:49`).
- Permissions: the local management session is uniformly intercepted by `ManagementAccess`/`LocalAccess`; the experience page has no independent permission level; there is no existing user feature to "disable/restore a page per module." "Disable/recover" currently exists only as experience entry `status=disabled` (in-page filtering), not module disabling.
- Business TODOs: `docs/features/knowledge-reuse/README.md` has concluded; remaining gaps are K10/K17, real-device testing, capacity, and effectiveness attribution; there is no requirement to "add/migrate experience-library pages."

**Judgment: no trigger.** Merely changing the experience library from a static page to "typed registration" brings no user-visible change and instead requires changes to core routing/navigation/help loading and error handling. Keeping the current `#/experiences` behavior is sufficient.

### 2.2 Minimum scope if a real business change appears

Only do this when the experience-library page itself has an actual functional change (new page/subpage, navigation entry change, module enable/disable requirement), and extract only the parts actually used by this change:

1. Add a minimal page descriptor (ID, title key, icon, lazy-loaded component, route parameter parsing, navigation group, whether catalog is required, page-level error slot); migrate only `experiences` first, leave other pages in the static `pages` map, without a full rewrite.
2. Keep old addresses fully compatible: `#/experiences` and `#/experiences/:projectId?status=&item=` unchanged; when a module is disabled/removed, `readRoute` continues to fall back to `#/projects` for unknown entries, with reachability guidance shown in the UI.
3. Help and i18n: keep existing keys/structure for the `HelpView` topic list and `HelpContent` sections; if new entries are added, sync according to `src/i18n/<lang>/` modules and `tests/i18n.test.ts` bilingual key consistency.
4. Permissions: continue using the `ManagementAccess` management session and server-side validation within pages; do not create a per-page permission framework; if module enable/disable is added in the future, declare enabled state only in the registration entry, preserving data and historical entries.

### 2.3 Verifiable acceptance and rollback

- Acceptance scenarios: `tests/browser/experiences.spec.ts`, `experiences-view.spec.ts`, `knowledge-maintenance-fifth.spec.ts`, `knowledge-reuse-flow.spec.ts`, `knowledge-reuse-wrapup.spec.ts`; `navigation.spec.ts` (navigation groups, 390px active item); `language.spec.ts` (Chinese/English switching); `node --test tests/i18n.test.ts tests/feature-docs.test.ts`; deep-link `?status=pending&item=` positioning, unknown-route fallback, refresh persistence.
- Rollback: keep the original `App.tsx` conditional-render branches and `pages` map (toggle switch or revert this commit directly), without changing data or APIs; experience entries and source lookup remain usable.

## 3. S03 Task action slot

### 3.1 Current state and gaps

- The only integrated action is `collaboration.source` (source lookup), originating from `App.tsx:30` + `TaskSource.tsx`; lookup results come from `/collaboration/source?taskId=`, read-only and reusing collaboration permissions/source association; `RunHeader.tsx:54` hides the entire slot when the project/iteration is archived.
- Current implementation does not meet all general requirements described by S03: no unregister, no ordering rules, no per-action permission filtering/`allowed` callback, no independent error isolation (if an action component throws during rendering, it falls to `PageBoundary` and the whole page becomes a reload prompt), no style/narrow-screen tests for multiple actions coexisting; project and iteration pages are currently assembled directly with props (`taskActions`, `collaborationStatus`, `collaborationAction`) in `ProjectsView.tsx:217-294`; todos are an independent `/todos` page (`src/todos-page/main.tsx`, not entering SPA navigation, `docs/features/todos/README.md`), with no slot in either.
- Business status: there is no real demand for a second task action or project/iteration/todo extension action; there is only one source-lookup action, so ordering and permission filtering have no distinguishable use cases; `TaskSource`'s silent empty return on failure is current product behavior and needs no extra framework to work.

**Judgment: no trigger; keep as TODO.** Pre-building a complete action registration/ordering/slot system for extensibility would be an empty framework; do minimal extraction when a second real action appears.

### 3.2 Minimum scope if a second real action appears

- Add an optional registration structure to `TaskActionSlot.tsx` (module entries declare `key`, `order`, optional `allowed` predicate, component); `TaskActions` can still be composed by `App`, but if runtime registration/unregistration is supported (including cleanup and duplicate-key handling), verify it in tests first; add a local error boundary around `TaskActionSlot` so one action failing does not affect other buttons; keep `RunHeader`'s existing archive filtering as the default rule.
- Migrate only actions actually needed; add project/iteration/todo slots only when the corresponding module has a real action; do not create them now. Reuse `.action-row` for styling and add 390px narrow-screen and long-label tests.

### 3.3 Acceptance and rollback

- Acceptance: `tests/browser/collaboration.spec.ts` (source button), new action ordering/permission/throw-isolation/narrow-screen cases, existing task action group regression in `tests/browser/tasks.spec.ts`, `pnpm build`. Rollback: remove new registration entries and restore `TaskActionSlot` to iterate the original array directly, while retaining collaboration source lookup.

## 4. S10 Integration verification

### 4.1 Existing collaboration evidence (can be consolidated, not re-implemented)

- Interface namespace and disposal: registration/duplicate detection/re-registration after disposal in `server/collaboration/http.ts`, mounting and disposal at `server/index.ts:123,296-300,339,392`; evidence: `tests/collaboration-http.test.ts`, `tests/collaboration-notices.test.ts`.
- Lifecycle, disabling, and recovery: single-instance/safe factory/start-stop/dispose in `server/collaboration/owner.ts`; `verification/collaboration/lifecycle.test.ts`, `lifecycle-consistency.test.ts`, `capacity-recovery.test.ts`, `tests/collaboration-lifecycle.test.ts`, `tests/collaboration-list.test.ts`; batch 4B verified enable/disable/re-enable/database switch/degradation, history preserved on disable, repeated enable/disable with no residue.
- Task linkage and sources: C2/C3 (archive/delete transaction constraints, task source policy, continuation inheritance) in `verification/collaboration/lifecycle-consistency.test.ts`, `provenance-policy.test.ts`, `tests/task-sources.test.ts`; web collaboration flow in `tests/browser/collaboration.spec.ts`, `collaboration-knowledge.spec.ts`.
- Still missing S10's requirement for a second read-only integration demonstrating that "new pages, interfaces, data, and task subscriptions require no core changes." Collaboration itself is still statically assembled in the core (`App.tsx:40,268`, `routes.ts:18`, `TaskActionSlot` static provider), so this cannot be used to claim module pluginization is complete.

### 4.2 Is it worth verifying a second read-only integration (such as a read-only Git status module)?

- **Do not add a formal module now.** Current product docs/module index have no business entry for a "read-only Git status page/interface"; creating a page, navigation, interface, and task action solely as a verification fixture is an architecture change with no business benefit, violating "keep as TODO without business trigger; do not add empty frameworks." Moreover, a one-off verification would still require modifying core files such as `App.tsx`/`routes.ts`/`TaskActionSlot.tsx` first; without a stable registration contract, those changes would instead cement a rushed interface.
- If a real read-only integration requirement appears in the future (e.g., a project/task page needs to show local Git read-only status), then integrate with minimum scope: implement only read-only queries (branch, worktree dirty/untracked; no write operations; no credentials/user path details returned), independent module directory and tests, page lazy-loaded through typed registration, interface uses existing namespace/management-session validation, task action uses only the stabilized TaskActionSlot; rollback is just removing the module entry, with historical data/tasks unaffected. Risks: `simple-git`/system `git` availability, path permissions, nested repositories, remote credential leak surface, Windows path/encoding, and cross-directory isolation all require separate acceptance when real demand drives them.
- Existing collaboration evidence can be retained as S10's "transactions and task linkage" portion; mobile/real-device gaps are logged per the collaboration docs and not re-expanded.

## 5. Batch 5 subagent division proposal (only after a real business trigger)

**Default recommendation: do not start implementation Agents.** Only the main Agent records in the docs that "Batch 5 review has no business trigger; S02/S03/S10 remain TODOs; collaboration evidence is consolidated," and continues completing T01 acceptance. If the main Agent discovers/specifies a real business trigger, then parallelize as follows:

| Role | Proposed scope and file ownership | Shared files/conflicts | Acceptance commands/evidence |
| --- | --- | --- | --- |
| S02-A: Experience-library page and navigation | Minimal experience-library route/page registration changes only; `src/experiences/*`, `src/help/HelpView.tsx`, `src/i18n/{zh-CN,en}/{experiences,help}.ts`, corresponding HelpContent sections, `docs/features/knowledge-reuse/README.md`, new/modified browser/logic tests | `src/routes.ts`, `src/App.tsx` integrated at a single point by the main Agent; if S03 is concurrent, `App.tsx` must be merged sequentially | `pnpm build`; `node --test tests/i18n.test.ts tests/feature-docs.test.ts tests/public-contracts.test.ts`; `node --test tests/browser/experiences.spec.ts tests/browser/experiences-view.spec.ts tests/browser/navigation.spec.ts tests/browser/language.spec.ts` (or scheduled exclusively by the main Agent as needed) |
| S03-B: Task action slot | `src/tasks/TaskActionSlot.tsx`, `src/run/panels/RunHeader.tsx`, `src/collaboration/TaskSource.tsx`, `src/styles/{layout,responsive,run}.css` (only if necessary), collaboration/task browser tests | `src/App.tsx` (provider and action table) conflicts with S02 and needs main Agent merge; `src/styles/*` and S02 styles must be serialized if both change | `node --test tests/browser/collaboration.spec.ts tests/browser/collaboration-knowledge.spec.ts tests/browser/tasks.spec.ts`; 390px and Chinese/English switching screenshots/assertions; `pnpm build` |
| S10-C: Integration and evidence | Read-only consolidation of existing collaboration evidence; if a read-only fixture is approved, add only an isolated fixture under `verification/` or `tests/`, without changing production modules/core; update `docs/features/iteration-collaboration/README.md` and system-list S10 evidence | Do not touch `src/App.tsx`, `routes.ts`; documentation merged uniformly by the main Agent | Re-run or cite existing collaboration logic/browser evidence; `node --test tests/feature-docs.test.ts` |
| Independent acceptance D | Read-only review of core change surface, old addresses/permissions/disable-recovery, bilingual, narrow-screen, module independence; write acceptance record | Do not modify implementation files | Check diff and test records, spot-check `git diff --check` and module-doc links |

Unified requirements: do not add empty frameworks; each module updates one README, index, necessary Chinese/English help and tests in the same change; shared files are merged by the main Agent, with no concurrent edits to `src/App.tsx`/`src/routes.ts`; verification uses independent temporary directories/ports/preferences and cleans temporary resources at the end; do not commit or push.

## 6. Recommended next steps

1. First complete the T01 blocking fixes and full alternating comparisons (see also `review-batch4-followup.md`); do not start any batch 5 code changes until they pass.
2. In the same delivery where T01 passes, write this document's conclusions into the batch 5 record of `docs/system-optimization/README.md`: no real business trigger; S02/S03/S10 remain TODOs; retain only existing collaboration evidence; do not further divide assignments unless a concrete business requirement appears.
3. If the main Agent determines that an unrecorded real business requirement exists, first add "business scenario, responsible files, core change rationale, rollback plan" per the execution card, then follow the Section 5 division.
