# Execution Efficiency Monitoring and Guidance

Status: Implemented

Sections 1–5 describe the current MVP. Sections 6–7 record calibration baselines, verification results, and real-world usage observations.

## Current-turn activity

While running, select the activity text in the execution bar to inspect the stage, attempt and up to four recent facts. The [event projection](../../../src/run/log/execution-activity.ts) groups consecutive events with the same kind and state. It retains timestamps and categories without commands, titles, arguments or response text. Relative time describes the last observed event, not a stall or a progress estimate.

Only the live attempt and turn supply facts. Return to live execution when browsing history. A missing scoped log falls back to stage information, a disconnected stream shows a connection message, and completion yields to [delivery](../execution-results/README.md). Existing alerts take priority. No additional log subscription, stored data or changes to monitoring thresholds. Cross-tab activity streaming is deferred.

See [log tests](../../../tests/run-text.test.ts) and [desktop and phone checks](../../../tests/browser/run-delivery.spec.ts). Real-world event coverage varies by executor and log scope.

## 1. Single Goal and MVP Boundaries

**Alert when an anomaly is detected; the user decides whether to intervene.** The server observes new events of the current task and proactively prompts when the workbench is visible. Execution goals, the progress timeline, results, and manual guidance are preserved as-is. No preset instructions, configuration, or extra model calls are required; it does not automatically pause, authorize, send messages, or create follow-ups.

## 2. User Operations

### 2.1 Current Operation

1. New executions are observed by default. On a hit, the existing workbench SSE notification triggers a refresh; when disconnected, the visible page falls back to roughly 5-second polling. The top "Review suggested" is the only reminder entry. Selecting a task opens the execution observation dialog directly. The append area does not show the observation bar, and details are read on demand only while the dialog is open. Statistics can be viewed manually from "Tools and logs" and observation for this run can be toggled. On narrow screens, the entry is an activity icon and count. When a background tab becomes visible again, data is refetched, and expired items are not re-sent. No external notifications.

2. You can continue without acting, ignore this round, view logs, or close observation for this run. When guidance is supported for the current round, edit in the original append box and send actively. Existing drafts are preserved. When unsupported, explain that the next round cannot be adjusted immediately, explicitly provide a stop entry, and preserve the original queueing capability.

3. After the user confirms stop, wait for the stop to complete. When the original session recovery conditions are met, in the [original retry dialog](../execution-results/README.md#continue-mode-for-failed-retries) you can optionally enter an additional message and select "Continue" to resume the original session or "Retry" to execute again. Leaving it empty preserves the original behavior; non-empty plain text is sent only once with this attempt, without replacing the goal, expanding instructions, or starting another round. When recovery is unsupported, keep the original retry or handoff options and do not silently resend.

## 3. Detection and Protection

Isolated by execution, stage, attempt, and round. Tool starts and terminal states are paired by ID. Only new events filtered by the execution layer are processed; notifications inside the outer transaction cut off evidence, which may cause misses in counting. Prompts are allowed only after a run round has lasted at least 10 minutes. At most once per category per round; evidence is retained for 2 minutes, and ordinary new activity does not renew it. After ignoring, the whole round is silent; actively closing and reopening starts observation from zero.

| Reason | Publication conditions |
| --- | --- |
| Repeated reading | Paired operations in the last 15 minutes have a first-to-last span of at least 10 minutes. At least 5 distinct read titles each succeeded 3 or more times, each spanning at least 5 minutes, with each group's last occurrence within 2 minutes of the latest operation, and together accounting for at least half of all operations. |
| Repeated failure | In the same window and first-to-last span, operations of the same type and name fail at least 3 times, spanning at least 5 minutes, with no success of the same name in between. A successful retest withdraws it. |
| Plan and read repetition | The [plan tracker](../../../server/execution-efficiency/plan.ts) merges multiple intermediate lists from one tool call and compares only successful terminal states. Two consecutive plans with in-progress items are the same, comparing in-project reads completed between the two reports and after the second report. Each segment is at least 2 minutes, totaling 5–15 minutes, with an intersection of at least 5 and at least half of the union. No need to wait for the third report. Enabled only when the protocol provides comparable lists and in-project absolute paths; currently covers ACP. |

Known read-only tasks do not emit repeated-read or plan prompts. Waiting, supplementary requests, retries, cancellation, and state gaps cut off evidence. Successful edits and plan changes inside the project or at unknown paths reset comparison; explicit auxiliary edits outside the project reset only ordinary read and failure counts. Unfinished tools block new reminders, except that searches still without a terminal state after more than 2 minutes do not block other completed operations, noted as incomplete statistics, and are never counted as failures or stopping the search. Completed plan comparisons remain stable when subsequent short commands run. Titles, paths, external edits, and plans cannot prove result equivalence or that the work is ineffective. Coverage is limited when structured fields are missing; sampling, retries, and multi-environment re-tests may still trigger prompts.

Each segment holds at most 8,192 tool events, 256 in-flight, 1,024 paired operations, 256 targets per group, and 64 plan rows. Targets and plans use a per-execution random key for digests; the comparison path does not access files. When limits are exceeded, discard or truncate the corresponding statistics without re-reading compressed blocks.

## 4. Implementation and Exit

The [observer](../../../server/execution-efficiency/live.ts) generates time-limited prompts when new evidence arrives. Deduplicated by round; ignores are synchronized to other pages of the same service. Closing, ending, revocation, directory switching, or restart clears it without scanning history. Summaries do not output raw paths or tool bodies, and no new business tables are added. Reuses [Workflow](../../../server/run/workflow.ts) subscriptions, [workbench state](../../../server/http/api.ts), and [frontend refresh](../../../src/useWorkspaceData.ts); re-checks access scope on read, and observation failures do not affect execution. [Task details](../../../src/run/RunDetail.tsx) and the [guidance box](../../../src/run/GuidanceComposer.tsx) reuse existing eligibility and send validation. Recovery requests are bound to the original attempt, and errors preserve the draft. Disabling observation does not affect history, retries, or manual guidance.

## 5. Trade-offs

Keep the existing 15-second SSE heartbeat and do not periodically require the Agent to self-report. Keep explainable rules, proactive prompts, and user control. Model review, a human-annotation library, automatic correction, extra threshold settings, history scanning, and silent timeouts do not enter the MVP.

## 6. Calibration Baselines and False-Positive Protection

Both of the following rounds were stopped by the user, so they cannot be considered inefficient for the whole round. Times are relative to the start of this attempt. Task IDs, paths, projects, engines, and specific times are used only for replay positioning and do not participate in classification.

- `6992aae4-1f50-468c-88e9-8b3dd525000e` round 7, concentrated reads at 10:13 were insufficient to prompt. At 23:17 a report ghost was observed; repeated checking may be valid re-testing. No prompt during waiting from 30:11–31:56; evidence accumulates again after recovery.
- `b91b85eb-8299-4d87-9f31-99031f5a5ea9` round 1, 10:18 was only 58 seconds after an edit. At 43:19 the old home page was found, and at 43:27 the pre-check was changed, so re-verification is reasonable. At 58:19 plan advancement should clear old evidence; no prompt during waiting from 62:12–64:24.

The same events may come from valid re-testing or invalid repetition. Rules can only prompt the user to review, not determine real intent.

## 7. Delivery and Verification

**Current MVP read-only replay.** Calls the production observer by original event sequence number, relative time, and the running state at the time. Round 7 generated a plan review at 26:40.753 with 20/26 targets in common between the two sets, about 210 seconds after waiting. Round 1 generated a plan review at 54:21.081 with 23/44 targets in common, about 238 seconds after the plan switch. Once each in the two rounds; sampling at 5-second intervals showed 24 visible points each. The early, waiting, plan-regression, and advancement points listed in section 6 produced no prompts. The above are actionable windows, not proof that real users received reminders or necessarily saved time. The former may still be re-testing a ghost, and the latter may be validating an environment. Statistics are up to the hit time; later new reads are not counted backwards into the prompt.

[Rule tests](../../../tests/execution-efficiency-live.test.ts) cover gaps, long commands, waiting, different reads, read-only, plan changes, edits, re-testing, and ignoring. [Isolated browser tests](../../../tests/browser/execution-observation.spec.ts) use a simulated clock and engine, first see the reminder from the workbench, then open the task, verifying Codex current-round guidance and Cursor post-stop additional message, original session recovery, and single send separately. No real CLI was used to execute correction, and overall accuracy was not verified. Rollback can remove the workbench reminder, observation subscription, and components while retaining existing manual operations and history records, with no migration.

### 7.1 MVP Freeze and Real-World Usage Observations

At 2026-12-28 22:38 (local time, UTC+8), after confirming no running or queued tasks, this version was enabled on the original 4317 instance. The features, thresholds, and guidance flows in sections 1–5 are frozen. Existing events and actual user operations are reused, with no new collection, model calls, background jobs, or annotation entries. Only facts and problems are recorded during observation; no tuning without review.

**Starting baseline.** 18 tasks created from 2026-12-21 00:00 UTC until before enabling, unarchived, lasting at least 10 minutes and ending successfully, replayed read-only in original order. Cursor 13, Claude Code 5, 26 rounds in total, of which 18 rounds had a span of at least 10 minutes and pairable tool events. Neither group triggered a review. A successful state cannot prove efficiency throughout, and this sample has not been independently annotated, so zero false positives cannot be claimed. The two original calibration cases and simulated engine tests are reported separately.

| Observation focus | Re-check against real usage | Handling when uncertain |
| --- | --- | --- |
| Whether reminders are timely | Record separately the moment conditions are first met, when actually seen in the foreground, and the next effective progress or wait. With a normal connection and visible page, the observation target is display within 10 seconds with at least 30 seconds still available to intervene. | Reminders exist only in memory. Without on-site timestamps, report only the replay hit time; cannot determine whether delivery was timely. |
| Whether long tasks are misjudged | Compare available progress, modifications, sampling, comparison verification, and wait reasons at the time, distinguishing worth-reviewing, reasonable continuation, and uncertain. Also spot-check segments the user considers obviously repetitive but that produced no prompt. | Do not directly count closing, ignoring, stopping, or success as labels. Deduplicate by task and round; state unknowns and uncovered samples. |
| Whether correction is effective | Check separately by engine. When immediate guidance is supported, confirm the message was received in the same round and subsequent methods or results changed. When continuing after stop, confirm the original session was resumed, the additional message was sent only once, existing work was preserved, and progress continued. | Distinguish send success, recovery success, and actual progress. Do not evaluate effectiveness when the user took no action, there is no follow-up evidence, or the corresponding engine was not encountered. |

At enabling time there were no online long-task or correction samples. Subsequent real cases are summarized in this section without storing raw messages, commands, paths, or pairing information. When false stops, privilege violations, duplicate sends, or cross-round mis-sends occur, verify first and use the existing close-observation entry to limit impact.
