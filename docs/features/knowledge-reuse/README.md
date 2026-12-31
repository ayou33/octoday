# Project Knowledge Reuse and Task Experience

Status: Implemented

## Task preparation

In New task or Edit task, expand Acceptance checklist and its draft. Explicit constraints, verification and output requests are preferred over generic goal sentences. Source passages and system suggestions remain separate. Adopt individual items or select several up to the remaining capacity. Only adopted rows enter the editable checklist. When optimization is enabled, Compare changes highlights the replaced text between the common prefix and suffix. The user must apply the revision.

New task preflight shows local [preparation hints](../../../src/tasks/task-preparation.ts) for read-only intent, automatic tests, history, checklist constraints and resource scope. View setting locates the existing control. Only an explicit resource name and known stage exclusions trigger the scope hint. On-demand availability is preserved. These heuristics can miss paraphrases or misinterpret intent. They do not fetch resources, call a model, change permissions or add launch blockers. Existing validation and task persistence remain authoritative. See [rule tests](../../../tests/task-preparation.test.ts), [composer tests](../../../tests/browser/attention-preparation.spec.ts) and [optimizer coverage](../../../tests/browser/pipeline.spec.ts).

## Memory use and maintenance

Open **Usage history** on a library card. Counts cover distinct tasks for the current content revision. Multiple attempts count once per task. Only full or partial text in the submitted manifest counts as sent. The date uses the start of the latest such attempt. Inheritance, omission and missing historical evidence remain separate. No metric asserts adoption. Status changes preserve counts. Editing content starts fresh counts and retains previous evidence.

Expand to load 20 attempts at a time, including older versions, feedback and retries. Follow the task title to its [context](../execution-results/README.md). Combine the maintenance filter with scope, kind and status to find possible conflicts using the existing comparison, negative feedback, last sends over 90 days ago, merges or prior decisions, archived or removed sources, or versions with no recorded sends. These filters never change a rule.

The management API derives totals from the [usage index](../../../server/experience-usage.ts). The index stores identifiers, version, position, timestamp and submission status only. Task persistence updates it transactionally. Existing snapshots are indexed once at startup. Archived tasks remain linked. Deleting a task or memory removes its index entries. A surviving memory retains a boolean when a source is removed. Matching and prompt assembly do not depend on this index. See [storage coverage](../../../tests/experience-usage.test.ts) and [browser coverage](../../../tests/browser/knowledge-reuse-flow.spec.ts).

## Context evidence and reference selection

In the task composer, expand the context section and request a preview. Select an expected handling mode to narrow the list. Expand items to inspect the existing source, reason, detail or excerpt when available. Filtering never fetches bodies or changes selection. Refresh resets the filter. A modified draft invalidates stale results. The [submitted manifest](../execution-results/README.md) adds observed reads without claiming that a model followed a source. [Historical references](../project-history/README.md) use the same task references field and existing controlled history tools. See [preview checks](../../../tests/browser/task-creation-ux.spec.ts).

**The special project is complete and has entered normal-usage observation.** After a user confirms knowledge once in the same project, a new independent task that provides only a goal receives the applicable current version. The K17 protocol is not implemented; K24 verified only synthetic benchmarks. Real-usage benefits and other non-blocking items are listed in [Remaining gaps](#gaps).

[Module index](../README.md) · [Product positioning](../../../AGENTS.md) · [Architecture and modules](../../FEATURES.md) · [System optimization backlog](../../system-optimization/README.md)

## Usage flow

1. **Maintain background.** Maintain long-term rules and general resources in the project, and the current scope in iterations. There is no need to create an iteration just to create a task.
2. **Fill in this task's goal.** After selecting the project and applicable iteration, review the inheritance summary. When adjustments are needed, expand the scope table to view issues and return to the original resource. If resources change after a task waiting to start is saved, recheck before starting. Authorized on-demand resources can still be requested by the executor.
3. **Keep useful supplements.** Select an excerpt from a message, confirm its type, trigger words, and scope, then save it. If the save response is lost, first check the receipt and source. Business facts still need confirmation after conversion to a resource. One-off instructions do not need to be persisted.
4. **Check delivery.** Expand the acceptance basis in task details to distinguish expected, actually submitted, controlled reads, and acceptance by stage and attempt. If resources were delivered but the result deviates, record an acceptance correction. Handle new requirements separately.
5. **Verify reuse.** Create another independent task to avoid bringing in the original session. Check the actually submitted version and applicable scope. If a supplement is still needed, first check whether the resource exists, is valid, is authorized, and is applicable, then check whether it was delivered and the acceptance result. After correcting or disabling knowledge, historical snapshots are retained.

## Module responsibilities and external entry points

| Owner | Retained data and decisions | Minimal external capability |
| --- | --- | --- |
| Project, iteration, resource | Directories, scope, original content, fact identifiers, replacement, and archiving | Metadata within the authorized scope, source lookup by ID, modifications constrained by version |
| Task and execution core | Goals, stages, attempts, authorization, snapshots, messages, events | Expected and actual material lists, restricted details, and source location. Uniform task identity validation |
| Project memory | Candidates, applicability conditions, evidence, revisions, feedback | Source deduplication, draft organization, confirmation and disabling. Converting to a resource calls the resource owner's capabilities |
| Acceptance and quality | Manual conclusions, test evidence, independent-chain statistics | Read-only attribution and comparison. Suggestions cannot directly change authorization or write business facts |
| Collaboration, sharing, history | Their own identities, visibility scopes, and source projections | References trimmed by their own permissions. No source can grant another entry point additional permissions |
| Workbench and infrastructure | Entry points, session recovery, refresh, database transactions, migrations, and notifications | Type contracts in `shared`, request cancellation, post-commit notifications, backup and restore. Views do not directly depend on server implementations |

- [Workspace sharing](../workspace-mcp/README.md) limits reads by directory, worktree, and shared iteration. Local checks and call records are used to troubleshoot connection issues; merely configuring a token does not prove that a client has called.
- [Iteration collaboration](../iteration-collaboration/README.md) retains external sources and visibility scopes. Before converting to a task, the original resource can be viewed and duplicates removed. External input does not enter long-term rules without confirmation.
- Disabling sharing or switching data directories does not rewrite historical knowledge. After restore, first check directories, authorization, and source status. Keep unknown when old snapshot evidence is insufficient.

## Delivery traceability

The implementation and verification entry points for K00–K13 are as follows. K14 reuse suggestions, K15 maintenance suggestions, and K16 statistics are described in K19, K21, and K20 respectively. K17 is kept separately as a pending proposal.

| ID | Delivered capability and verification basis |
| --- | --- |
| K00 | `tests/knowledge-reuse.test.ts`, covering A/B cross-task comparison, follow-up in the original session, different iterations in the same project, different projects, disabled memory, and protected resource entry points; uses temporary directories, synthetic fixtures, and `tests/fixtures/agent.ts` |
| K01 | `TaskDialog` shows a fixed inheritance summary below the goal; when expanded, lists issues first, then displays the inline scope table and manual resource preview; the summary is derived only from existing directory data; input does not request previews or body text; `ContextScope` supports inline and embedded actions |
| K02 | Extracted `ResourceEditor` for reuse by the project page and task dialog; anomalous resources prioritize "Check source"; an empty project provides adding project/iteration resources in the task dialog; editing opens above the task dialog, cancel keeps the draft, save refreshes the scope and restores focus; the project page supports the `resource` query to locate the source |
| K03 | `contextDifference` distinguishes added, removed, updated, explicit replacement, and scope changes, marks online/file body unknown and old snapshots that cannot be compared; removed sources do not return names or body; pending task details and edit dialog show read-only differences, changed to serial 5-second refresh, supporting change merging, request timeouts, not cancelling slow requests midway, failure recovery, clearing old results on scope switch, and releasing on close; difference objects carry structured subjects and are fully displayed in Chinese and English |
| K04 | `remember` returns the real entry, scope, revision, and source location; duplicate saves return the exactly matching existing entry without adding a new one; the message dialog displays the original message and confirmed excerpt separately, supports remembering supplemental messages separately, and shows scope, effective timing, save receipt, viewing saved entries/sources, and duplicate entry points; after a lost response or timeout, check against the real source first and keep the draft |
| K05 | `createFactDraft` returns creation location and status; the convert-to-resource dialog lists existing resources and links within the legal scope, supports source maintenance, and displays scope, pending-confirmation status, and next steps; after creation, shows a receipt that can open the original resource; the memory card distinguishes converted-to-pending-confirmation from converted-to-formal-resource, and the project page opens the source directly by `resource` |
| K06 | `saveCorrection` returns the candidate receipt and preserves same-transaction rollback; `GET /api/runs/:id/review-experiences` uses SQL to query precisely by the current task and acceptance-item source; acceptance items display correction experience status and entry links, duplicate content does not pretend to be newly created and instead preserves the original candidate; save failure keeps edits, query failure does not clear locally confirmed receipts, late queries do not overwrite newer local confirmations, and failures retry automatically and can refresh after reconnection |
| K07 | `tests/browser/knowledge-reuse.spec.ts`, creates A from the UI, appends a supplement, saves a fact, converts to a resource and confirms it, then creates a separate B via ordinary new-task creation; captures the actual submitted prompt through SSE, covering iteration switching, different projects, disabling, deleting/revoking sources, and archiving negative cases; adds draft recovery, narrow-screen, weak-network, and double-click regressions |
| K08 | `shared/task-evidence.ts` and `src/run/ReviewBasis.tsx`; independently represents expected provision, actual submission, detail reads, and human acceptance, located by source ID, stage, and attempt; read records add a minimal sequence field to distinguish recovery after failure, failure after success, and unknown old aggregates; new requirements, expired basis, missing resources, read failures, and failed acceptance are handled separately; by default only actionable gaps are shown, expansion can review and jump to context or original resources, and old records remain unknown without reading body text during review |
| K09 | `server/run/selection-diagnosis.ts` changed to statistics by independent task chain and distinguishes case-level and task-chain-level metrics: the refund comparison has 3 chains, original metadata hits 1/3, corrected hits 3/3; 30 independent chains replicating the case still keep the conclusion; 30 chains ranked first but not delivered are all classified as selected-not-sent rather than ranking omissions; without historical snapshots, baseline/learning are marked unknown; verifies compatibility using a `resource:`-prefixed snapshot generated by the production flow; costs are counted separately by candidate characters, actually sent characters, and preparation time without double attribution to policies; covers missing resources, scope, revoked permissions, expiration, ranking omissions, selected-not-sent, read failure, unread, delivered-not-accepted, new requirements, and insufficient evidence |
| K10 | The sharing page adds local diagnostics and "Check connection", distinguishing service, directory, binding, iteration, automatic/manual connection, tools, and context reads; sharing scope covers the main directory, worktrees, follow/fixed/project-only, no active iteration, archive/restore, resource modification/deletion/replacement, revoked permissions, directory migration, and protection when a fixed iteration is unavailable; MCP adds call records (source/type/result/return type/object/paged filtering), usage (today/7/30 days, success rate, anomalies, tools, project overview), and record pause/retention/clearing; manual, automatic, hook, and authentication failures are recorded separately without duplicate counting, and sensitive content is not persisted. The real-client one-time verification protocol only produced a compatibility proposal document and is not live |
| K11 | Collaboration handling/convert-to-task reuses the knowledge scope summary (project inheritance, current period, items to check); duplicate content offers viewing the original source and removing duplicates; same-name different-content only prompts without overwriting; preserves source ranges and task/resource links; automatic experience scanning skips collaborative-source input; adds two-collaborator browser verification for isolation and external source boundaries |
| K12 | [Recovery verification](../../../tests/k12-integration.test.ts) covers disabling sharing, directory migration, and history retention. [Capacity and backup tests](../../../tests/knowledge-reuse-capacity.test.ts) cover 300 resources, 300 memories, 181 history records, resource replacement and deletion, archive/restore, backup/restore, and 40 SSE subscription releases. |
| K13 | Fixed duplicate accumulation in workspace call statistics; call records store only verified project/directory/object identifiers; unresolved objects keep only type and reason code; diagnostics changed to check actual service responses, actually registered tools, and successful manual calls; token presence is marked separately as unverified, and invalid directory bindings report errors; unified the `resourceHash` source lookup path and fixed project resource location, shared by task/memory/collaboration/MCP/knowledge suggestion entry points; after removing the last duplicate in collaboration, converting to a task is still possible; collection-only with empty content cannot be submitted, preserving drafts and narrow-screen layout; regressions for K08/K09 |
| K18 | [Call record capacity test](../../../tests/knowledge-reuse-capacity.test.ts) uses 3 projects, 2 workspaces, and 3,000 MCP records to check cross-project statistics, paused recording, paging, and clearing. |

## Current behavior and verification

### Knowledge suggestions and update boundaries (K19)

Actual behavior:

- Suggestions come only from user supplements or similar requirements across multiple independent task chains in the same project, and are judged separately by "content type" and "applicable scope". Project-general rules can be reused across iterations; iteration-scoped rules stay in the source iteration, and suggestions display the source iteration, current task iteration, and target save scope together.
- Creating, copying, expanding scope, and updating existing knowledge share scope and knowledge type compatibility validation. Saving iteration-scoped content to another iteration or changing it to project-general requires explicit confirmation (`scopeConfirmed`); the server validates independently and cannot rely only on hiding the button in the frontend.
- Updating existing knowledge allows only the **same applicable scope** (project-level to project-level; iteration-level must have the same `iterationId`) and the **same knowledge category** (`practice`/`preference`/`decision` are compatible as active categories; `fact` is strictly isolated from active categories). Incompatible updates return structured `knowledge_update_incompatible` (with original/suggested scope and type parameters); the original knowledge body, revision, type, scope, and status remain unchanged, and no handled decision is recorded; the UI shows an incompatibility explanation and provides an explicit entry to save as new knowledge for the corresponding scope.
- Business facts cannot bypass pending-confirmation flow by updating existing preference/practice: they can be saved as new business facts for the corresponding scope, remain `pending` after saving, and do not enter task context until confirmed and converted to a resource; after confirmation they are reused only in the correct scope. Converted resources or confirmed facts continue to follow the existing fact-resource lifecycle (`factResourceId`, replacement, and status checks) and are not directly overwritten by suggestion updates.
- Updating existing knowledge binds ID, revision, status, and iteration; if another window modifies, deletes, disables, or archives first, the server returns `knowledge_version_conflict` or a closure error, and the UI shows the latest content and this suggestion and requires reconfirmation; transactions ensure no partial writes on rejection, and concurrent duplicate submissions cannot bypass the latest revision.
- The mobile/desktop suggestion panel, confirmation dialog, and Chinese/English dictionaries are synchronized; new error `knowledge_update_incompatible` and UI copy `experiences.suggestionUpdateIncompatibleNote`.

Verification and basis: `tests/knowledge-reuse-correctness.test.ts`, `tests/knowledge-suggestions.test.ts`, `tests/browser/knowledge-maintenance-fifth.spec.ts` (cross-iteration reconfirmation), `tests/browser/knowledge-reuse-wrapup.spec.ts` (incompatible update rejection, original entry retention, save-as path, 390px and English UI, pending facts not entering prompts before confirmation, taking effect only in the correct iteration after confirmation).

### Reuse metric time basis (K20)

Actual behavior:

- `repeatedSupplement` uses the task chain's **first actual execution time** (the root Run's first attempt `startedAt`) as the knowledge-state judgment point, no longer the task creation `created_at`; it selects valid knowledge from the experience revision history at that point, distinguishing task creation, actual execution, knowledge revision, and user supplement times. Knowledge added and confirmed after saving a pending task but before actual start is judged by the actual evidence at start; knowledge saved or revised after execution does not rewrite historical conclusions.
- Knowledge delivery reads only the root Run's first-attempt `projectExperiences` snapshot; knowledge delivered only on a later retry or follow-up does not retroactively prove delivery at first execution.
- Attribution remains conservative: if applicable valid knowledge existed at first execution and the user supplemented repeatedly, it counts in the repeated-supplement numerator. Only when delivery occurred on the first attempt and there is clear acceptance-failure evidence (first-attempt acceptance failure, or the first/non-new-requirement acceptance-failure record within the chain) is it classified as `executor_not_followed`; delivery plus supplement without acceptance-failure evidence is classified as `known_omission`, and delivery is not equated with model understanding.
- Results keep numerator, denominator, exclusions, classifications, unknowns, and sources; control-message exclusion, first introduction not counting as repetition, independent-chain deduplication, scope mismatch, disabled/expired, similar-only candidates, new requirements, and unknown due to insufficient historical revisions remain. Old records missing the root Run's first attempt or whose `startedAt` cannot be parsed count as `history_unknown`, recorded in `reuse.unknowns` as `task_execution_start_not_recorded`, and are not guessed from creation time.

Verification and basis: `tests/knowledge-reuse-metrics.test.ts` (including saving before start, start earlier than knowledge save, delivery only on a retry after first execution, version changes, delivery alone not directly attributed / acceptance-failure attribution, unknown when actual start time is missing), `tests/task-quality.test.ts`, `tests/knowledge-reuse-impact.test.ts`.

Limits and gaps: acceptance-failure evidence is aggregated at task-chain level and not bound to specific knowledge item by item; a very small number of revisions that changed only status/metadata while retaining `contentRevision` have a version-number semantic difference; no historical backfill or large-scale collection is added.

### Knowledge maintenance noise reduction and capacity (K21)

Actual behavior:

- Maintenance queries uniformly filter by "project-general + current iteration"; the project view includes the full project scope; resource suggestions use stable `Advice.code` and parameters and do not depend on Chinese title classification.
- Memory maintenance pre-groups by scope, type, module, and rule characteristics, using rule signature buckets, candidate bands, and connected components to aggregate, avoiding unbounded pairwise comparisons; highly similar memories merge into one while retaining member count, variant count, member summaries, and all member IDs; conflicting variants aggregate while retaining conflict evidence. Ignore fingerprints include member revision snapshots, and stay hidden when evidence is unchanged.
- `GET /api/knowledge-maintenance` supports `limit` (default 40, max 100) and `offset`, returning `total`, `hasMore`, `nextOffset`; the frontend renders one page by default, showing aggregate counts, expandable evidence, and "Load more"; 390px narrow screens have no horizontal overflow. Suggestion and quality statistics query only events from sample runs, not all project events first.
- Baseline comes from task input reports (299 similar memories produced 43,661 suggestions and about 818ms; the unbounded pairwise formula at 3,000 items would be 4,498,500). The capacity test `tests/knowledge-reuse-capacity.test.ts` measured 300/1000/3000 items with low similarity, high similarity, conflicts, and multiple projects/iterations/100 history records: 3,000 high-similarity items return 1 aggregate in about 130–140ms with a response of about 119 KB; low-similarity maintenance produces 0 memory suggestions in about 220–235ms; conflicts produce 1 aggregate retaining 3,000 member evidence items in about 60–80ms; maintenance SQL queries are about 8–10; the suggestions API is about 25–44ms with an 18 B response; quality reports take about 80–131ms; child service process RSS is about 295–310 MB (a current-machine trend record, not a hard limit; if the Windows sandbox blocks process-info reads, record it via isolated reruns; do not delete assertions or fabricate results; this run measured successfully in an allowed environment).

Limits and gaps: aggregation candidates are still built in local memory; long-term disk growth at very large scale and cross-system memory baselines await real-usage observation.

### Task creation experience (K22)

Actual behavior: By default only the goal needs to be filled in to create a task, automatically using the current valid project, iteration, and applicable knowledge; a short status below the goal shows readiness, only blocking issues require handling first, while non-blocking notices render with `role="status"` and do not prevent start; expanding allows checking details, sources, applicable scope, and exclusion reasons. `LaunchCheck` preserves the pre-refresh result when input changes and ignores late responses; `DraftContextPreview` keeps the old preview, clears success/error, and guards against out-of-order responses, avoiding layout jumps; handwritten supplements, specified resources, acceptance items, and execution settings are not overwritten by refreshes. Pending tasks continuously show "uses the latest resources at start"; at start they use the latest valid scope and preserve the prompt snapshot from analysis. Authorized scope does not expand, and authorized but not preloaded resources remain on-demand.

Verification and basis: `tests/browser/task-creation-ux.spec.ts`, `tests/browser/task-dialog.spec.ts`, `tests/browser/task-context.spec.ts`; covers desktop and 390px, loading/failure/success/clearing, retaining handwritten and explicit selections across refreshes, not prefetching resources with accounts, and adding no new authorization requests.

### End-to-end reuse and subsequent independent tasks (K23)

Actual behavior: `tests/knowledge-reuse.test.ts` and `tests/browser/knowledge-reuse*.spec.ts` verify the A–F chain: A's first supplement is delivered through the executor; B suggestions appear and the user confirms the applicable scope and type; C a new independent task with only a goal actually submits a prompt containing the correct knowledge, controlled documents remain on-demand, and only an explicit runtime read records the body; after knowledge revision, a new independent task uses the latest version and does not contain the old version; other iterations do not misuse iteration-scoped knowledge and retain project rules; after disabling/deletion, later tasks no longer inject it, while historical task prompts and execution snapshots remain unchanged; after archiving/restoring an iteration, the scope is restored; acceptance-failure corrections are not injected before confirmation, and after confirmation are reused only in the correct scope. Retry refreshes context with the new version, resume follow-ups receive changed experiences, and fork branches use currently valid knowledge, while the historical first prompt remains unchanged; pending business facts do not enter context before confirmation, and after confirmation take effect only in the correct iteration.

Limits and gaps: prompt delivery and controlled reads are not equivalent to real model compliance; long-term compliance rates with real external editors and real models remain to be observed.

### Effect baseline (K24)

The [synthetic benchmark](../../../tests/knowledge-reuse-impact.test.ts) covers five task categories—requirements, development, defect fixing, testing, and documentation—with four independent chains each. The two sample groups preset different supplements, preparation times, prompt lengths, and acceptance results to check report calculations and knowledge scope. The repeated supplements 20/20 and 0/20 and preparation times 750 ms and 300 ms in the samples cannot be used as real-user improvement magnitude.

<a id="gaps"></a>

## Remaining gaps and deferred items

The following items do not block closure. Follow them up in the owning module when real-usage issues or explicit protocol decisions arise.

| Scope | Items not yet verified or pending decision |
| --- | --- |
| K10, K17 workspace sharing | [External client one-time verification protocol](../workspace-mcp/README.md) pending confirmation. Real clients, cross-device calls, and system file manager integration have not been fully verified. |
| K11, K12 recovery and collaboration | Real-device dual-device re-pairing, weak-network packet loss, real system notifications, external permission revocation, and corrupted-data recovery drills still have gaps. Isolated tests mainly use archiving, deletion, and temporary directories. |
| K18, K21 capacity | Aggregation candidates are built in local memory. Long-term disk growth at very large scale, cross-system memory baselines, and low-frequency `contentRevision` edge cases remain to be observed. |
| K19, K23 interaction coverage | The full combination of editing or disabling in the UI and then creating an independent task is mainly covered by logic and API tests. Cross-page image drafts remain constrained by the local draft scope, external web page body versions remain unknown, and invalid links after real-site login require manual checking. |
| K20, K24 effect attribution | Acceptance-failure evidence is aggregated at task-chain level and cannot prove item by item that the executor failed to follow. Real model compliance rates, long-term repeated supplement rates, and maintenance time await actual usage verification. |

This time, production resource selection ordering and authorization scope remain unchanged. No second knowledge base, resident background scanning, or new automatic model analysis was introduced.

## Closure acceptance record

Full delivery-time verification (2026-12-30)

- `pnpm build`: passed (TypeScript type check and Vite build).
- `pnpm style:check`: passed (color literals 3/3, non-standard font sizes 8/8, border radii 8/8, raw z-index 0, unused variables 0, font-weight/line-height hard gate 0).
- `pnpm test`: **551/551 passed** (3 new K19 incompatible update tests, 6 K20 time-boundary etc.; all other regressions passed).
- `pnpm test:browser`: **110/110 passed** (2 new `knowledge-reuse-wrapup.spec.ts` tests covering incompatible update rejection/save-as description, 390px and English UI, pending facts not entering prompts before confirmation and scope isolation after confirmation; existing desktop/narrow, Chinese/English, and recovery cases passed).
- `git diff --check`: no output.
- Docs and guards: `tests/feature-docs.test.ts`, `tests/i18n.test.ts`, `tests/public-contracts.test.ts` passed.
- Tests use independent temporary ports, data directories, and preference files. The K21 capacity case reads service process memory through the child process PID.

Final re-verification focused on K19 incompatible updates, K20 first-execution timing, and K21–K24 core regressions. 102 targeted logic and integration tests passed (including an individually rerun service memory check), and 13 browser tests passed. The full results above are from delivery-time records; the two verifications are counted separately.

## Regression matrix

Original scenario numbers are retained for reruns. The following are expected behavior; real-client and device coverage is subject to the remaining gaps.

| ID | Action and variables | Result that must be observed |
| --- | --- | --- |
| 01 | Empty project with no iteration, no memory, no model; create a read-only task | Can start; no mandatory library creation or authorization wizard. Read-only and normal task boundaries remain |
| 02 | Set project conventions; after A, start a new B with only a new goal | Correct project and version enter the expected path without referencing A. Record actual delivery and manual conclusions |
| 03 | Iteration explicitly replaces a project fact, then switch iterations | Current new version takes effect; after leaving, the original rule remains; no cross-iteration leakage |
| 04 | Two resources with the same name but different meanings, with no replacement relationship | Only prompt the conflict, do not overwrite silently. Restricted sources do not show names or counts |
| 05 | Save an unstarted task; modify resources, permissions, and handwritten prompt, then start | Use the latest allowed scope, keep user handwritten body, historical snapshot is not rewritten |
| 06 | Pipeline stages select different resources, guidance takes priority, switching worktree causes guidance to be missing | Check stages separately; when missing, restore same-level resources per existing rules and explain, without crossing explicit exclusions |
| 07 | Authenticated resources marked critical, manually selected, irrelevant, or switching topics; preflight, preview, and run separately | No early authenticated reads in all cases. Recommendations change with the goal; authorized but unrecommended resources can still be fetched on demand |
| 08 | Links only, paginated body, expired login, invalid path, recovery after failure | States can be distinguished; recovery does not duplicate writes or falsely report a whole page as read; viewing afterward does not change statistics |
| 09 | Original session with consecutive short messages then an explicit topic switch, then fork and retry | Decisions after the fork point do not leak, topic switches do not carry unrelated recommendations, one-off appended messages are delivered only once |
| 10 | Cancel the same supplement first, then save and double-click, then another window modifies | Cancel writes no knowledge, duplicate requests do not create duplicates, old revisions cannot overwrite new content |
| 11 | Create new tasks after business-fact candidate, confirmation, replacement, and disabling respectively | Candidates do not take effect automatically, formal versions are not injected repeatedly, historical basis is retained after disabling |
| 12 | Delivered but not followed, explicitly new requirement, agent self-reported success only | Three classifications differ, new requirements are not downweighted, self-report does not replace manual acceptance |
| 13 | No history access, summary only, development records and auxiliary model sending restricted | Each entry point's projection is trimmed to its own scope. Selecting sources or memories does not expand external sending |
| 14 | Collaboration attachments contain operation instructions; convert to task, follow-up, delivery | External identity remains distinguishable; no entry into long-term rules without confirmation; no internal material leaked to collaborators |
| 15 | Main directory and worktree bound to different sharing scopes; real client verification cancelled then arrives late | Returns are consistent with each authorization, late results do not overwrite new checks, unverified is not reported as success |
| 16 | Pairing expires during editing, network interruption, old SSE replay | Drafts, focus, and selection are preserved. No duplicate submissions; the latest server state wins |
| 17 | Archiving, restoration, data directory switching, old backup restore, disabling optional modules | History can be viewed according to permissions, cross-directory caches are cleared, old records without evidence show unknown |
| 18 | Chinese/English, desktop and narrow screen, loading, empty, success, error, clearing | Action positions are stable, long titles are readable, keyboard accessible, switching language does not change user content |
| 19 | Many resources and long task history, rapid project switching multiple times, close and reopen | First screen does not load full body text, stale requests are ignored, no duplicate subscriptions or continuously growing occupancy |
| 20 | Rolling back new entry points and sorting, restoring old read paths | Saved knowledge and sources remain accessible; normal tasks, original previews, and original acceptance do not depend on new entry points |
