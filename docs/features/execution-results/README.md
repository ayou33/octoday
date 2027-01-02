# Execution Results and Follow-Ups

Status: Implemented

## Inbox navigation

From Pending, filter by scope and action. Decision requests precede execution issues and delivery checks, using the [shared priority and evidence rules](../../../shared/task-review.ts). Failed checks link to the current attempt, as in the run header. Checks on one run share a title but retain individual counts, controls and evidence links. Existing linked delivery ownership, resolution, undo, stopping and collaboration flows are unchanged.

Open a pending task to start an in-memory [sequence](../../../src/tasks/AttentionNavigation.tsx) for this directory and filter. Next item follows the original order, skips removed items and uses live destinations. When a handled item has no later pending successor, earlier outstanding work is reachable. Return restores the previous list offset subject to the new list height; the filter and count controls keep a stable height while loading and after return, so the saved offset is not shifted by a secondary toolbar reflow. New arrivals appear in the list. There is no automatic navigation or decision. A reload, scope change or directory change ends the sequence. Direct links and resolved history retain the return link. See [browser coverage](../../../tests/browser/attention-preparation.spec.ts) and [action checks](../../../tests/run-summary.test.ts).

## Memory feedback navigation

In task context, **View memory** locates the current [library entry](../knowledge-reuse/README.md) by ID across statuses. Users can edit, narrow scope or disable an eligible entry there. Missing entries show a notice. Historical text stays intact. Feedback after execution remains specific to the task and recorded content version, with no automatic edits. Usage links select the original stage and attempt. See the [navigation test](../../../tests/browser/knowledge-reuse-flow.spec.ts).

## Context inspection

Open Context and expand Submitted context. Filter by full or partial submission, returned body, path-only responses, no recorded body or issues. Each row keeps its existing handling details and resource link. [Evidence](../../../src/run/log/context-evidence.ts) is scoped to the selected attempt, including partial success with failed requests. Missing tracking is distinct from a recorded response. Read counts stay in the existing per-channel report. Filtering makes no resource requests. See [knowledge reuse](../knowledge-reuse/README.md), [project history](../project-history/README.md) and [browser checks](../../../tests/browser/task-context.spec.ts).

## Current delivery and header actions

The timeline stays the default for started tasks. When a task ends, open the compact execution-bar result or select Overview. An existing error or warning takes precedence over the compact result. Overview separates this run's execution, verification and manual decisions from the existing on-demand linked delivery. The [summary](../../../src/run/log/delivery-summary.ts) uses the latest attempt per stage. Only recorded checks count. File checks do not imply that tests ran. Missing checks, blocked checks and manual failures remain visible independently. For changes across multiple stages, the count refers to affected stages, avoiding double-counting paths.

[Header actions](../../../src/run/run-next-action.ts) use existing eligibility and branch rules. At the branch tip inspect failed checks at their recorded stage and attempt. Open an existing follow-up for a single failed item or prepare a correction in the existing editor. Multiple failures or outstanding reviews lead to the first relevant item in Overview. A shortcut does not save a decision or start execution. Pending requests, recovery, implementation and retry retain their own controls. Retry repeats the stage without rolling back files. Guidance remains single-use.

This shares the bar with [execution activity](../execution-efficiency/README.md). No new persistence, execution modes, subscriptions or migration. See [summary tests](../../../tests/run-summary.test.ts), [chain tests](../../../tests/task-review.test.ts) and [browser checks](../../../tests/browser/run-delivery.spec.ts). Real executor behavior still depends on the evidence returned.

## Execution Bar Notices

Implemented. The "Task execution" bar in task details shows the corresponding notice for errors, acceptance failures, blockage, task warnings, or critical resources awaiting verification, with no configuration required.

- When notice text exceeds the available width, it scrolls in a loop in place; scrolling pauses on hover or keyboard focus. With the reduced-motion preference, scrolling stops while hovering still shows the full text.
- The scroll toggle does not change the reserved width of the notice bar and elapsed-time text; the execution bar stays stable at threshold widths.
- Only the single most urgent notice is shown in the same position. Notices do not change execution results or acceptance conclusions.

Verification is in [execution bar browser tests](../../../tests/browser/run-exec-meta.spec.ts), covering the resource-read failure notice, stable reserved width of the notice bar and elapsed time at threshold widths, and desktop and narrow layouts.

## Permission Feedback During Execution

Implemented. Task details show permission feedback in "Execution process" by default, with no configuration required.

- When the executor opens the execution process and the current round receives a Claude Code check-start signal, view the wait time in the original activity row. Tracked independently per tool; during parallel operations, show the elapsed time of the earliest operation still checking; cleared on end, tool completion, or round end, and restored from saved events on reconnect. Unrecognized messages remain in the raw log without inferring authorization.
- When a Claude Code tool fails and returns a recognizable auto-deny notification, the body shows the engine reason. Expanding records with an auto-deny marker in "Tools and logs" lets you review the full output, including existing history. Tool failure does not change the round's conclusion.
- When a formal permission request appears, clicking "Handle authorization" at the top jumps to the authorization card above the message bar; review and decide with existing options. Keep the reading position and read-only restrictions; no new authorization actions or default policy changes are added.

The existing event store is reused with no migration; old records do not backfill wait times or body text. When signals are missing, check the raw log. [Parsing and concurrency tests](../../../tests/run-text.test.ts) cover chunking, session isolation, and clearing; [isolated browser tests](../../../tests/browser/approval-position.spec.ts) cover refresh, separately returned denial reasons, and desktop and narrow-width authorization positioning. The format of real records has been checked; permission checks were not re-triggered in a real Claude session.

## Final Reply and Follow-Ups

Implemented. An engine may return a policy-block notification with a normal end signal. OctoDay checks the final reply of local engines and APIs at the [shared round exit](../../../server/run/workflow.ts), with no configuration required.

Task executors view final results in details. When an explicit whole-paragraph policy notification is recognized, that round and the Agent stage are marked failed, preserving the original error text and file verification. The current stage can be retried after confirming permissions and task scope. Test interpretation still records errors separately under the original rules. The [recognition rule](../../../shared/result-blocker.ts) requires both a denied request and a policy basis and covers only short Chinese/English notifications; other formats may be missed. User input and tool logs do not participate in the judgement.

When continuing to modify, the [branch history](../../../server/run/task-trail.ts) and [read-only outputs and handoff summary](../../../server/run/continuation-context.ts) skip historical notifications while preserving the user's goal and normal outputs. Historical success records are not rewritten; tasks ending with a block notification use a new session, and branches cannot be created from the blocked round. Execution permissions, resource scope, and raw events are unchanged, and engine-side data is not cleaned up. Independent of [access control](../agent-resource-access/README.md).

[Regression tests](../../../tests/policy-block.test.ts) cover Chinese/English notifications, quoted counterexamples, failure and retry under a normal end signal, historical handoff, and on-demand reading. No migration is needed. Simulated executor tests do not cover all real response formats of every service.

### Continue Mode for Failed Retries

Implemented. When the most recent attempt of the current stage ended in failure, stop, or interruption, has a recorded local executor session, is not a policy block, and has no stage prompt override set, the retry dialog provides a "Continue" button in addition to "Retry", letting the user choose the retry method.

- "Continue" reuses that attempt's session ID and completed progress, using the `task-resume` template to add context changes, and shares one optional input box with retry. After confirming stop in [execution observation](../execution-efficiency/README.md) for an engine that does not support current-round append, meeting recovery conditions opens the same dialog. The new attempt is recorded as `contextMode: resume`, retaining the complete history.
- "Retry" re-executes the current stage under the original context and session policy. Agent-stage retry, handoff retry, and continue can all enter an additional message, including provider API retry and custom prompts. The test command stage does not provide an input box.
- Leaving it empty follows the original flow. Non-empty messages are appended as ordinary text at the end of this attempt's first prompt, without expanding instructions or modifying the goal, prompt, or permissions. Stage, attempt, and version are checked before queueing; consumed when the attempt starts and not automatically resent on failure. Cleared when the dialog closes or submission succeeds; the draft is preserved on submission failure. Historical input can be reviewed, and the engine may still remember earlier messages when resuming the original session.
- When the original session fails to load, the executor is switched after refreshing configuration, or a stage prompt override exists, continuing is rejected with an error, and the user can use retry instead. Historical API executor tasks have no resumable session and do not show the Continue button.
- Both modes share resource and prompt version refresh options, original retry state validation, and approval permissions; if the original session cannot be recovered, this attempt fails and does not automatically fall back to retry. The resume flag `nextRetryResume` and one-time message `nextRetryGuidance` are saved with the existing task JSON, with no migration.

Verification is in [execution error and continue retry tests](../../../tests/cursor-execution.test.ts) and [retry dialog browser tests](../../../tests/browser/retry-continue.spec.ts), covering original session recovery, context changes, button selection, and narrow layouts. Session recoverability of real engines after long sessions and backend timeouts still needs per-engine verification.

Related tasks in [iteration collaboration](../iteration-collaboration/README.md) can trace their source and be followed up by the assignee. External feedback is not executed automatically; original permissions and history filtering continue to apply.

### Related Task Follow-Up

When [iteration collaboration](../iteration-collaboration/README.md) brings feedback in from request details, it explicitly passes the source and revision. Reuses the original follow-up dialog and permission checks; external slash text in the goal is kept verbatim. Before the executor starts, task saving and association are in the same transaction. Follow-up rules for ordinary tasks are unchanged.

## Current-Round Goal and Context Filtering

Implemented. When creating or following up, check the goal, recommended resources, and actually sent input in "Task context". When comparing plans, "implementation" in alternative content does not by itself trigger a development prompt. "Confirmed questions" and "confirm first, then implement" are handled with different semantics. Automatic hints are for review only and do not change the user's original text, stage mode, or approval.

When resuming a local session, [history filtering](../../../server/run/task-trail.ts) prefers user constraints, decisions, and recent goals within the currently visible branch, then supplements evidence by relevance to this round's objects, retry scene, or question IDs, displayed newest to oldest. Missing automatic acceptance is not treated as a business backlog. When recovery fails, the new session still uses the larger history budget and original handoff logic. Custom prompts, branch cutoffs, project isolation, and provider sharing rules are unchanged.

[Task focus](../../../server/run/task-focus.ts) and [resource recommendation](../../../server/run/resource-selection.ts) distinguish question lists from handling methods. IDs and detail references are verified separately, and gaps are stated. Partial design, component, and translation experience with a clear scenario but no configured conditions no longer enters unrelated tasks solely by feedback weight. Explicit conditions still take priority, and short continuations and retries retain candidates. When recommendations miss items, authorized resources can still be read from the index per the [web resource rules](../web-login/README.md). [Project history](../project-history/README.md) keeps its read-only entry, security restrictions, and paging method in ordinary tasks; the history review goal carries detailed filtering explanations.

Verification is in [task focus](../../../tests/task-focus.test.ts), [on-demand resource reading](../../../tests/task-quality.test.ts), and [experiences and branching](../../../tests/project-experiences.test.ts). Offline comparison uses the actually sent input and inherited state at the time for the same ten local tasks, checking the overlap of the goal segment, entry, recommendation, and historical reading. Replay does not execute the Agent and does not represent actual new-round reads or acceptance results. No migration is needed; old input remains as-is.

### Layered Reading

For local default direct tasks with a goal and all resources enabled, [resource selection](../../../server/run/resource-selection.ts) defers ordinary text, files, and web pages without a direct relationship; unmatched web pages are not prefetched just because there are few. Explicit selections, acceptance evidence, critical resources, facts, explicit same-level references, matching constraints, and follow-up changes are still handled under the original scope. On-demand items can be viewed in task context, and invalid resources may only be discovered at actual request time. Original stage restrictions and authentication rules take priority.

The current-round default index uses the [ordered view](../../development.md): explicitly specified items first, then goal-matched items, and finally the remaining visible entries. When the Agent lacks evidence, it reads by item, pages long text on demand, and can jump directly to known entries. The order is a recommendation, not mandatory reading. The index provides only locating information and the reading protocol; obtaining the index does not trigger web requests or count as body reading. When the index is unavailable, report the gap and do not bypass permissions. Custom reading templates and legacy snapshots keep the original protocol; historical input is not migrated. Covers [real task credentials](../../../tests/access-boundary.test.ts), [unrecommended resources](../../../tests/task-quality.test.ts), and [follow-up differences](../../../tests/runs.test.ts).
