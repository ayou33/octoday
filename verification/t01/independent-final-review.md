# T01 Final Wrap-Up Independent Review Report (Agent C)

> Translated from the original Chinese report. Commands, captured output, identifiers, and recorded test names are preserved verbatim.

- Review time: 2026-12-30 22:17–22:25 (Asia/Shanghai)
- Review scope: the two required fixes (structured formal serial non-pass determination, independent validator diagnostic qualification constraint), fault regression matrix, N01 silent isolation, and temporary resource cleanup.
- Review method: independently wrote and ran `verification/t01/independent-final-review.ts`. The script only reads implementation files and repository test helpers; it uses an independent temporary repository fixture (copies of `scripts/browser-test*` snapshots, minimal `package.json`/`pnpm-lock.yaml`, and four self-built very short Node test specs), truly spawns the CLI and validator, does not import implementer test fixtures, does not run the full browser suite, and does not modify business code, scripts, tests, docs, or `package.json`. Temporary directories and temporary services are cleaned up at the end.
- Final implementation snapshot (copied uniformly at script startup to ensure consistency within the same round):
  - `scripts/browser-tests.ts` modification time 2026-12-30 22:21:13
  - `scripts/browser-tests-core.ts` modification time 2026-12-30 22:21:24
  - `scripts/browser-test-verify.ts` modification time 2026-12-30 22:22:27
  - Other `scripts/browser-test*.ts` and serial group configuration are included in the snapshot
  - Snapshot `sha256=649fb0e54107307cd3fd03a1b9a5b55af8c3d1f8bc543e0c60868069dd632e1d`
  - Node v24.15.0, Windows x64
- Final result: **57 independent checks all passed (57 passed / 0 failed), exit code 0, duration 27.9 seconds**.
- One-command rerun (if implementation scripts change again after this report's snapshot, the main Agent must notify and request a rerun):
  `node verification/t01/independent-final-review.ts`
  The output prints `[snapshot] sha256=...`; only exit code 0 and `failed=0` indicates the independent review passed.

> Review process note: at the start of this round Agent A/B were still modifying the implementation (earlier snapshot `2fc452…` captured that required fix 1 was not yet effective; `704b…` captured an intermediate baseline-qualification defect). The conclusions below are based on the final snapshot `649fb0…`; if the script hash changes, the command above should be executed again.

## 1. Current conclusion

| Required item | Current review conclusion | Independent evidence |
| --- | --- | --- |
| Required fix 1: structured formal serial with skip/todo/cancellation/timeout/failure must not be marked as a qualified baseline | **Passed** | Real CLI serial injected with skip, todo, fail, timeout (150ms local timeout), and cancel (AbortSignal) respectively all exited 1, `manifest.status=failed`, `exitCode=1`, `verify.passed=false`, `acceptance.qualified=false`, `acceptance.formalEquivalence=false`, `acceptance.note` contains “未通过验收……不得作为合格基线”, terminal conclusion line `验收：未通过（...）`; skip/todo/fail/timeout/cancelled records are fully preserved in the original report. Diagnostic serial with skip still exits 0, marked diagnostic/false, retains warnings, and explicitly states non-formal. |
| Required fix 2: independent validator checks current-run and baseline qualification; diagnostics cannot be upgraded to formal | **Passed** | Diagnostic concurrency report + valid serial baseline + `--formal --json` exits 1, error code `run_not_formal`, `equivalent=false`, `verdict=failed`; ordinary diagnostic comparison exits 0 with `verdict=diagnostic`, `equivalent=false`, `comparison=diagnostic`; diagnostic difference samples are listed in `differences` but the conclusion remains diagnostic; diagnostic serial baseline is rejected under both `--formal` and ordinary mode; positive case of formal shard + green serial baseline exits 0, `equivalent=true`, `verdict=equivalent`, `comparison=formal`. |

**Conclusion: both required fixes passed independent fault-sample review and can proceed to the main Agent's final build, targeted tests, and `pnpm test:browser:serial` full serial acceptance.** Full serial must still satisfy zero skipped, zero todo, zero cancelled, zero timeout, and all passing.

## 2. Independent sample matrix (57 items: 57 passed / 0 failed)

### 2.1 Real CLI scenarios (independent fixture, very short specs)

| Sample | Expected | Actual (snapshot `649fb0…`) | Result |
| --- | --- | --- | --- |
| Serial green baseline (4 files/4 cases) | exit 0, status=passed, verify.passed=true, acceptance formalEquivalence=true, qualified=true | exit 0, passed, verify=true, fe=true, qualified=true | Passed |
| Two-shard formal comparison with green serial baseline | exit 0, status=passed, verify.passed=true, acceptance formal+baselineComparison | exit 0, passed, verify=true, formal/true/true | Passed |
| Concurrent diagnostic run `--mode concurrency --concurrency 2 --diagnostic` | exit 0, acceptance diagnostic/false | exit 0, diagnostic/false | Passed |
| Serial diagnostic run `--mode serial --diagnostic` | exit 0, diagnostic/non-formal terminal state | exit 0, diagnostic/false, stdout contains diagnostic/non-formal | Passed |
| Formal serial with skip | non-zero exit, failed, exitCode!=0, verify not passed, acceptance unqualified, original skip retained, terminal `验收：未通过` and does not claim baseline eligibility | exit 1, failed, exitCode=1, verify=false, qualified=false, fe=false, rawOutcome=true, `验收：未通过` | Passed |
| Formal serial with todo | same as above | exit 1, failed, verify=false, qualified=false, fe=false, rawOutcome=true, `验收：未通过` | Passed |
| Formal serial with fail | same as above | exit 1, failed, verify=false, qualified=false, fe=false, rawOutcome=true, `验收：未通过` | Passed |
| Formal serial with timeout (case 150ms timeout) | same as above | exit 1, failed, verify=false, qualified=false, fe=false, rawOutcome=true, `验收：未通过` | Passed |
| Formal serial with cancel (AbortSignal cancellation) | same as above | exit 1, failed, verify=false, qualified=false, fe=false, rawOutcome=true, `验收：未通过` | Passed |
| Diagnostic serial with skip | exit 0, diagnostic/false, non-formal terminal, warnings allowed, skip retained | exit 0, diagnostic/false, skip retained | Passed |
| Real test file `process.exit(7)` abnormal exit | non-zero exit, status!=passed, shard non-zero, verify not passed | exit 1, failed, shardExit=1, verify=false | Passed |
| Native `package.json` `test:browser` | remains `node --test --test-concurrency=1 tests/browser/*.spec.ts` | Consistent (static check only; native entry not actually run) | Passed |

### 2.2 Independent validator and diagnostic/formal qualification

| Sample | Expected | Actual (snapshot `649fb0…`) | Result |
| --- | --- | --- | --- |
| Formal shard + green serial baseline `--formal --json` (positive) | exit 0, ok=true, equivalent=true, verdict=equivalent, comparison=formal | exit 0, equivalent=true, verdict=equivalent, comparison=formal | Passed |
| Diagnostic concurrency report + green serial baseline + `--formal --json` | **exit!=0**, equivalent=false, verdict!=equivalent, error indicates diagnostic/non-formal | exit 1, `run_not_formal`, equivalent=false, verdict=failed | Passed |
| Diagnostic concurrency report + green serial baseline, ordinary `--json` (no differences) | Comparison allowed, conclusion diagnostic: exit 0, ok=true, equivalent=false, verdict=diagnostic, comparison!=formal | exit 0, ok=true, equivalent=false, verdict=diagnostic, comparison=diagnostic | Passed |
| Diagnostic report (one case pass→skip) + baseline, ordinary `--json` | Lists differences but does not upgrade: verdict=diagnostic, equivalent=false, differences contains new_skip/test_skipped/outcome_changed | exit 1, verdict=diagnostic, equivalent=false, comparison=diagnostic, differences=1 (new_skip) | Passed |
| `--formal` without `--baseline` | exit 2 argument error | exit 2 | Passed |
| Diagnostic serial baseline used for formal comparison (`--formal`) | exit!=0, equivalent=false | exit 1, `wrong_baseline_mode`, equivalent=false | Passed |
| Diagnostic serial baseline used for ordinary comparison (no `--formal`) | exit!=0, must not be equivalent | exit 1, `wrong_baseline_mode`, verdict=failed, equivalent=false | Passed |

### 2.3 Fault regression matrix (independently mutated copies of real CLI output)

All of the following use `--run <clone> --baseline <green serial> --formal --json` and are rejected as expected (exit 1, `equivalent=false`, containing the corresponding error code); the only positive case `cleanup-nonblocking-allowed` exits 0 with `equivalent=true`. All mutated fixtures are independently constructed/real CLI output clones, not from implementer test fixtures.

| Sample | Mutation | Actual exit | Key error codes | Result |
| --- | --- | ---: | --- | --- |
| missing-baseline-dir | Baseline directory does not exist | 1 | `baseline_manifest_missing`, `baseline_not_green` | Passed |
| same-run-id | Same run used as its own baseline | 1 | `same_run_id` | Passed |
| baseline-wrong-mode | Baseline manifest mode changed to concurrency | 1 | `wrong_baseline_mode` | Passed |
| baseline-with-skip | One baseline case changed to skip | 1 | `baseline_test_skipped`, `baseline_not_green`, `outcome_changed` | Passed |
| dynamic-case-decrease | Current shard cases 4→2 (internal counts recalculated consistently) | 1 | `missing_case` | Passed |
| run-complete-success-false | `run_complete.success=false` | 1 | `run_complete_failed`, `run_summary_run_complete_mismatch` | Passed |
| run-summary-contradiction | Independent `run_summary.success=false` contradicts complete | 1 | `run_summary_failed`, `run_summary_run_complete_mismatch` | Passed |
| file-summary-success-false | `file_summary.success=false` but outcome=pass | 1 | `file_outcome_inconsistent` | Passed |
| file-summary-counts-missing | `file_summary.counts={}` missing fields | 1 | `report_counts_mismatch` | Passed |
| duplicate-case | Duplicate a case record and recalculate counts | 1 | `duplicate_case` | Passed |
| new-skip | Current case pass→skip and recalculate counts | 1 | `test_skipped`, `new_skip` | Passed |
| shard-nonzero-exit | Shard exitCode=3221226505, report still passes | 1 | `shard_nonzero_exit` | Passed |
| shard-signal | Shard signal=SIGKILL | 1 | `shard_signalled` | Passed |
| report-truncated | Remove final run_complete line from report | 1 | `report_incomplete` | Passed |
| report-malformed | Replace report line with invalid JSON | 1 | `report_invalid_json`, `file_events_missing` | Passed |
| report-empty | Report file is empty | 1 | `report_incomplete`, `missing_file`, etc. | Passed |
| stale-run-id | One report case mixes in old runId | 1 | `stale_report` | Passed |
| environment-mismatch | Manifest environment node changed to another version | 1 | `report_environment_mismatch`, `environment_mismatch` | Passed |
| manifest-digest-conflict | Environment productDigest changed to another value | 1 | `manifest_digest_conflict`, `product_digest_mismatch`, `environment_mismatch` | Passed |
| duplicate-shard | Manifest appends duplicate shard | 1 | `duplicate_shard_index`, `duplicate_report_file`, etc. | Passed |
| missing-shard | Manifest removes one shard | 1 | `missing_shard`, `missing_file`, `missing_case`, etc. | Passed |
| cleanup-failure | Manifest cleanup.ok=false | 1 | `cleanup_failed` | Passed |
| cleanup-nonblocking-allowed | Append `blocking:false` cleanup note | 0 | None (`equivalent=true`) | Passed |
| extra-case | Shard report inserts new case not in baseline and recalculates counts | 1 | `extra_case` | Passed |
| missing-manifest | Delete manifest.json | 1 | `manifest_missing` | Passed |
| missing-report | Delete one shard report file | 1 | `report_missing`, `file_events_missing`, etc. | Passed |
| file-hash-mismatch | Modify manifest file hash | 1 | `fileset_digest_mismatch`, `file_hash_mismatch` | Passed |
| file-complete-nonzero | `file_complete.exitCode=7` and outcome=pass | 1 | `file_nonzero_exit` | Passed |

### 2.4 N01 silent and isolation review

| Check | Expected | Actual | Result |
| --- | --- | --- | --- |
| Source static scan (runner/reporter/validator/duration tool) | No `notify-send`/`terminal-notifier`/`osascript`/`OCTODAY_NOTICE_PAYLOAD`/`desktop-notification-probe`/`Notification(`/`OCTODAY_TEST_NOTIFICATIONS='real'` | All not found | Passed |
| Runner argument injection | No `--test-timeout`, `--test-retries` | Not found | Passed |
| Real CLI child process environment | Green test specs assert `OCTODAY_TEST_NOTIFICATIONS=silent` and `OCTODAY_DISABLE_COLLAB_NOTICES=1` | All spec assertions passed | Passed |
| Baseline run artifacts | No real notification records produced (`logs/shard-0.notifications.jsonl` does not exist) | Does not exist | Passed |
| `tests/support.ts` default `serve()` | Default `notificationMode=silent`, log in temporary directory, dynamic port `127.0.0.1:<0 assigned>` | mode=silent, log inside-temp, dynamic port | Passed |
| Explicit `undefined` notification setting | Remains silent | mode=silent | Passed |
| Explicit `record` | Remains record, log path `<temp>/test-notifications.jsonl` | mode=record, path matches temporary directory | Passed |
| Invalid notification values (empty string, unknown, null) | Throws and rejects before spawning child process | All throw with message `OCTODAY_TEST_NOTIFICATIONS 只接受 silent、record 或 real` | Passed |
| Temporary resource cleanup | Temporary directory deleted after temporary service stops; script temporary root deleted | All `removed`; no residue in `%TEMP%/octoday-independent-final-review-*` | Passed |
| Existing temporary directories | Review does not touch leftover `front day test-*` directories from other dates | No new residue within this run's time window | Passed |

N01 conclusion: the runner/validator/reporter chain does not trigger real system notifications; ordinary tests default to silent; dedicated `record` remains in local-recording mode; no browser was started and no production instance or user data was touched during this review.

## 3. Non-blocking observations

1. Diagnostic difference semantics: when a non-formal/diagnostic run differs from the baseline, the current validator puts the differences in `differences` and exits with code 1 (`verdict=diagnostic`, `equivalent=false`, `comparison=diagnostic`); the conclusion is never upgraded to formal. If the main Agent expects "diagnostic comparison with differences still exits 0," that needs a separate agreement, but it does not affect the formality determination.
2. The validator treats historical manifests without an `acceptance` field as formal-qualified when `mode=serial/shard` (compatibility with old reports), and rejects explicit `mode=concurrency`, `acceptance.mode=diagnostic`, `formalEquivalence=false`, and `qualified=false`; negative cases are covered in the samples.
3. The runner now passes `--formal` to the independent validator for formal sharded/concurrent entries with a baseline; serial internal validation has no baseline, but the runner itself checks skip/todo/cancel/timeout/fail against the structured report and writes back `acceptance.qualified/formality`, with consistent conclusions.
4. This review did not run `pnpm build`, implementer unit tests, or the full `pnpm test:browser:serial` serial suite; these are executed by the main Agent in the final stage. Full serial requires zero skipped, zero todo, zero cancelled, zero timeout.
5. The review script itself was only added under `verification/t01/`, without modifying implementation, tests, business code, docs, or `package.json`; the script cleans temporary directories and temporary services, and no residue from this run was found.

## 4. Rerun and acceptance recommendations

- If implementation scripts change after snapshot `649fb0…`, first run:
  `node verification/t01/independent-final-review.ts`
  Require exit code 0, `failed=0`, and check `[snapshot] sha256` matches the final implementation.
- The main Agent is recommended to then run `pnpm build`, targeted tests (`tests/browser-test-*.test.ts`, etc.), the full `pnpm test:browser:serial` serial regression, and `git diff --check`; only after formal serial passes completely with zero skipped/todo/cancelled/timeout can the T01 stage research and acceptance be formally closed.
