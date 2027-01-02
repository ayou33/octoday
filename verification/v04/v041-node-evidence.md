# V04.1 Node Regression Evidence

Date: 2027-01-01. Status: Implemented.

Scope: `scripts/run-regression-tests.ts` and `tests/run-regression-tests.test.ts` only. This work adds machine-verifiable Node regression evidence to the existing regression wrapper for `verify:affected`; it does not change native `node --test` discovery, default concurrency, normal stdout/stderr/exit behavior, the resource registry/sweep, or `pnpm test`.

## Result

The wrapper keeps its existing behavior when invoked without `--evidence`. With `--evidence <file>` it additionally runs `scripts/browser-test-reporter.ts` as a file reporter writing JSONL while the native spec reporter remains on stdout. After the child exits and owned-resource cleanup finishes, the wrapper appends one `wrapper_complete` record containing its run ID, child exit facts, duration, and cleanup summary. `validateRegressionEvidence()` reuses `inspectShardReport()` from `scripts/browser-tests-core.ts` and adds the wrapper-level checks needed by the executor.

Evidence mode command forms:

```text
node scripts/run-regression-tests.ts --evidence <file> [native node --test options and targets...]
node scripts/run-regression-tests.ts --evidence=<file> [native node --test options and targets...]
```

`--evidence` is parsed and removed by the wrapper before spawning Node. Every other argument (for example `--test-concurrency=2`, explicit targets, globs, `--`) is passed through in order. Missing/empty/duplicate `--evidence` values or an evidence path that is a directory fail before spawning with exit code 2.

## Evidence file contract

The evidence file is normal JSONL. The existing reporter records:

- `run_start`, then per file `file_start`, `case` / `suite`, `file_summary`, `file_complete`, and run-level `run_summary`, `run_complete` with `files`, `counts`, `durationMs`, `warnings`, and state.
- Every reporter record carries `schemaVersion` and the wrapper-supplied `runId` because evidence mode sets `OCTODAY_TEST_RUN_ID` (and `OCTODAY_TEST_ROOT` to the wrapper cwd) only for that child.
- The wrapper appends a final record:

```json
{
  "type": "wrapper_complete",
  "schemaVersion": 1,
  "runId": "node-...",
  "complete": true,
  "exitCode": 0,
  "signal": null,
  "durationMs": 123,
  "finishedAt": "2026-01-01T00:00:00.000Z",
  "cleanup": {
    "ok": true,
    "removed": [], "absent": [], "skipped": [], "errors": [],
    "residualRecords": [], "registryRemoved": true
  }
}
```

Before spawning, evidence mode deletes any existing file at the evidence path and creates its parent directory, so a stale or previous run's report cannot be reused. The caller chooses the path; it should be a temporary/report path outside inspected source input directories (for the executor, under the report directory it already excludes and refuses inside inputs, for example `<reportDir>/node-evidence.jsonl`). The wrapper does not infer or scan source input directories.

Exit behavior is unchanged: a non-zero child exit code is returned unchanged, a child signal is re-raised as before, and spawn failures return 1. If a child exited 0 but the wrapper cannot append its completion record, evidence mode returns 1. Cleanup failures are still reported to stderr exactly as before and are also recorded in `wrapper_complete.cleanup`; validation rejects them. If the child crashes before the reporter has written (or while writing) the file, the wrapper only appends its record when the reporter file exists; incomplete/truncated evidence is left as-is so validation reports it honestly rather than fabricating completion.

## Validation interface for the executor

```ts
import { validateRegressionEvidence } from './scripts/run-regression-tests.ts'

const validation = validateRegressionEvidence({
  file: evidenceFile,
  expectedFiles,          // exact repository-relative POSIX paths actually executed
  mode,                   // 'full' | 'local'
  runId: expectedRunId,   // optional external run binding; omit normally
})
```

Returns synchronously:

```ts
interface RegressionEvidenceValidationResult {
  ok: boolean
  file: string
  mode: 'full' | 'local'
  issues: Array<{ code: string; message: string }>
  counts: {
    expectedFiles: number
    startedFiles: number
    completedFiles: number
    summarizedFiles: number
    cases: number
    passed: number
    failed: number
    skipped: number
    todo: number
    cancelled: number
    timedOut: number
    suites: number
    files: number
  }
  runId: string | null
  durationMs: number | null
  cleanup: {
    ok: boolean
    removed: string[]; absent: string[]; skipped: string[]; errors: string[];
    residualRecords: string[]; registryRemoved: boolean
  } | null
  wrapper: { exitCode: number | null; signal: string | null; durationMs: number | null } | null
  files: { expected: string[]; started: string[]; completed: string[]; summarized: string[] }
  report: {
    runStartSeen: boolean; runCompleteSeen: boolean;
    complete: boolean | null; success: boolean | null;
    truncated: boolean; malformedLines: number
  }
}
```

Recommended executor flow:

1. Choose a fresh evidence path under the report directory; add `--evidence <path>` to the wrapper arguments. Full fallback: `['scripts/run-regression-tests.ts', '--evidence', evidenceFile]`. Local affected: `['scripts/run-regression-tests.ts', '--evidence', evidenceFile, ...executedNodeFiles]`.
2. Treat the native invocation as passed only when the process exit code is 0, no signal was recorded, and `validation.ok === true`. `expectedFiles` must be the exact file list the wrapper actually executes for that invocation (full native default targets resolve to `tests/*.test.ts` and `verification/collaboration/*.test.ts`; local expected files are the explicit files passed after `--evidence`).
3. If validation fails, report `issues.map(issue => issue.message)` (codes are stable diagnostics such as `evidence_missing`, `evidence_empty`, `evidence_malformed`, `evidence_truncated`, `run_start_missing`, `run_complete_missing`, `run_incomplete`, `run_not_success`, `case_fail`, `case_skip`, `case_todo`, `case_cancelled`, `case_timeout`, `file_fail`, `file_exit_nonzero`, `file_signal`, `file_not_started`, `file_not_completed`, `file_not_summarized`, `extra_file_started/completed/summarized`, `duplicate_file_*`, `run_complete_files_missing/extra/duplicate`, `mixed_run_ids`, `run_id_mismatch`, `report_warning`, `cleanup_missing`, `cleanup_invalid`, `cleanup_failed`, `child_exit_nonzero`, `child_signal`).

Validation checks:

- The report exists, is non-empty, readable, has no malformed JSONL lines, has a single `run_start` and `run_complete`, `complete=true`, `success=true`, no records after `run_complete` except the one wrapper completion record, consistent `runId` and `schemaVersion` values, and is not truncated.
- `expectedFiles` is non-empty and unique. Every expected file started, completed, and summarized; no unexpected extra files in any lifecycle set, `run_complete.files`, or duplicate file event; file lifecycle counts agree.
- Every case and suite passed; no fail, skip, todo, cancel, timeout, missing outcome, or report warning. File outcomes are pass, no file process exit code is non-zero, and no file process signal is recorded.
- `run_complete.state` has no missing complete/summary, failed/timed-out/cancelled/interrupted entries; `run_complete` per-case counts must match the inspected records.
- `wrapper_complete` is present once, last, complete, with `exitCode=0`, no signal, numeric duration, and clean cleanup (`ok=true`, empty `errors`/`skipped`/`residualRecords`, `registryRemoved=true`).

Full and local strictness are the same for acceptance: both require all expected files and all cases to pass with complete evidence and clean cleanup. `local` only records that the caller's run is non-formal; it does not weaken evidence completeness. `mode` is returned on the result for caller reporting.

"Other-run" evidence fails when its file set or wrapper run identity differs from what is validated (including mixed `runId` records and duplicate/missing/extra files). The wrapper's internal `runId` is generated per invocation and is not known by the executor before running; `runId` validation is available for callers that bind runs externally, while the wrapper's stale-file deletion prevents a reused evidence path from keeping an earlier run's file.

## Tests

`tests/run-regression-tests.test.ts` keeps the three existing wrapper/sweep tests and adds seven evidence tests using isolated temp fixtures with the real wrapper and reporter:

- successful local run with explicit targets and `--test-concurrency=2`, successful full default-target run with `--evidence=`, spec-output/exit preservation, counts/duration/run-id evidence checks, and validation in both `local` and `full` modes;
- stale evidence clearing before a new run;
- missing evidence, zero exit after evidence removal, empty file, malformed JSONL, truncated report, and partial/truncated tail;
- wrong/extra/duplicate expected files, wrong file set, `runId` mismatch, mixed-run records, and duplicate `file_start`;
- failing test, skipped/todo cases (Node exits 0 but validation fails), and abrupt child crash/missing summary;
- cleanup failure, missing wrapper trailer, invalid wrapper cleanup, non-zero child exit metadata, and child signal metadata;
- malformed `--evidence` usage (missing value, duplicate, directory path) with no test spawn.

Command and result:

```text
$ node --test tests/run-regression-tests.test.ts
ℹ tests 10
ℹ suites 0
ℹ pass 10
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 5133.4965
```

No full suites, browser suite, or build were run for this task.

## Limits

- Evidence paths are caller-owned; the wrapper does not prevent a caller from choosing a path inside an inspected source input directory (the executor already validates report directories outside inputs).
- Validation residual risk: if a caller supplies a complete, all-passing evidence file from a different wrapper invocation over the exact same expected file set and does not pass an expected `runId`, validation cannot distinguish that run from the current one; the executor should keep evidence paths fresh per invocation.
- `wrapper_complete` is appended after `run_complete`; validation explicitly accepts this single wrapper record and rejects any other post-`run_complete` records.
