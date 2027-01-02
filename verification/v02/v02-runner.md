# V02 Runner, Selection, Strict Results, and Rerun Facts

Status: Implemented (runner, core, verifier, and shared report contract)

Scope: V02 browser runner work in
[`docs/system-optimization/verification-efficiency.md`](../../docs/system-optimization/verification-efficiency.md).
This document covers the explicit file selection contract, selection and
qualification isolation, strict selected results, and the shared H4/rerun facts
consumed from the structured reporter. It does not cover the Agent C reporter
implementation, the Agent E rerun driver, or a complete structured serial
acceptance run.

## Files changed

- `scripts/browser-test-report-shared.ts`: shared selection types, list digests,
  selection record creation, strict selection validation, formal-selection
  eligibility, and the existing redaction helper used for stderr tails.
- `scripts/browser-tests-core.ts`: `--file`, `--selection-origin`,
  `--source-run` CLI parsing and validation; selection normalization and
  resolution; manifest `selection` and `shard.diagnostics` types; extended
  `inspectShardReport`; `OCTODAY_TEST_RESOURCE_DIR` in `buildChildEnv`; baseline
  preflight selection rejection.
- `scripts/browser-tests.ts`: selected serial execution, dry-run selection
  record, selected acceptance finalization, runner-side selection isolation,
  shard diagnostics collection, bounded/redacted stderr tail, per-shard resource
  registry creation and sweep, and blocking resource cleanup records.
- `scripts/browser-test-verify.ts`: selection parsing and validation, selected
  runs and selected baselines forced non-formal, explicit `--formal` rejection
  of selected runs, strict skip/todo handling for selected non-diagnostic runs,
  and legacy manifest compatibility.
- `tests/browser-test-v02-fixture.ts`, `tests/browser-test-v02-selection.test.ts`,
  `tests/browser-test-v02-faults.test.ts`: V02 CLI/fault tests.
- `tests/browser-test-cli.test.ts`, `tests/browser-test-verify-cli.test.ts`:
  minimal fixture updates to copy `scripts/test-resource-registry.ts` into the
  isolated test repositories (required because the runner imports the shared
  registry helper).
- `verification/v02/v02-runner.md`: this record.

No product code, `package.json`, `docs/`, `tests/support.ts`,
`scripts/browser-test-reporter.ts`, or rerun scripts were modified.

## 1. Explicit selection CLI contract

Repeatable `--file <path>` is valid only with the structured serial runner
(`--mode serial`, the default). No `--file` leaves full discovery and execution
unchanged.

Accepted input:

- Repository-relative paths such as `tests/browser/alpha.spec.ts`.
- Windows separators (`tests\browser\alpha.spec.ts`), `./` prefixes, spaces, and
  Unicode file names.
- Absolute paths that canonicalize inside the workspace root.
- Only files present in the current discovered `tests/browser/*.spec.ts`
  inventory.

Rejected with a usage error and exit code 2 (before any run directory or
manifest is written):

- Missing/empty `--file` value.
- Unknown path, non-`.spec.ts` path, or non-top-level file.
- Duplicate selection after normalization.
- Relative or absolute path escaping the workspace root.
- `--file` with `--mode shard` or `--mode concurrency` (non-serial selection).
- `--file` combined with `--baseline` (conflicting selection; selected runs are
  never formal baselines or formal comparisons).
- `--selection-origin` or `--source-run` without `--file`.
- `--selection-origin` outside `explicit | affected | rerun | smoke`.
- `--selection-origin rerun` without `--source-run`, or an invalid run ID.
- `--source-run` with any origin other than `rerun`.

`--selection-origin` defaults to `explicit`. Requested files retain flag order in
`selection.requestedFiles`; execution, `selection.selectedFiles`, and
`manifest.files` are always in deterministic discovery order. Every selected
file is passed once to the existing Node test invocation, reusing existing
timeout, reporter, duration, verification, cleanup, and exit-code handling.

Example commands:

```text
node scripts/browser-tests.ts --mode serial --file tests/browser/alpha.spec.ts
node scripts/browser-tests.ts --mode serial --file tests/browser/alpha.spec.ts --file tests/browser/beta.spec.ts --out <runDir>
node scripts/browser-tests.ts --mode serial --file tests/browser/alpha.spec.ts --selection-origin rerun --source-run <runId> --out <runDir>
node scripts/browser-tests.ts --mode serial --file tests/browser/alpha.spec.ts --dry-run
```

## 2. Selection record contract

Shared type: `SelectionRecord` in `scripts/browser-test-report-shared.ts`.
It is stored as `manifest.selection` and in dry-run JSON as `plan.selection`.

```json
{
  "source": "full | explicit | affected | rerun | smoke",
  "fullSuite": true,
  "discoveredFiles": ["tests/browser/alpha.spec.ts"],
  "selectedFiles": ["tests/browser/alpha.spec.ts"],
  "excludedFiles": [],
  "requestedFiles": [],
  "sourceRunId": null,
  "digests": {
    "discovered": "<sha256 of discoveredFiles.join('\\n')>",
    "selected": "<sha256 of selectedFiles.join('\\n')>",
    "excluded": "<sha256 of excludedFiles.join('\\n')>"
  },
  "counts": { "discovered": 1, "selected": 1, "excluded": 0, "requested": 0 }
}
```

Rules:

- `selection` is independent of `manifest.complete` lifecycle completion.
- Full runs have `source: "full"`, `fullSuite: true`, `requestedFiles: []`,
  `sourceRunId: null`, and select the whole discovered inventory.
- Selected runs have `source` from the requested origin (`explicit` by default),
  non-empty `requestedFiles`, and `sourceRunId` only for `rerun`.
- `fullSuite` is coverage only: true when selected files cover the full
  discovered inventory. Explicit all-files selection is `fullSuite: true` with
  `source: "explicit"` and remains non-formal.
- `discoveredFiles`, `selectedFiles`, and `excludedFiles` are unique sorted
  canonical repo-relative POSIX paths; `requestedFiles` is unique in flag order.
- `excludedFiles` is exactly `discoveredFiles - selectedFiles`.
- Validation rejects malformed or inconsistent records: missing/wrong-typed
  fields, non-object selection, invalid source, unsorted/duplicate/absolute/
  backslash/`..` paths, digest mismatch, count mismatch, selected/excluded
  overlap or gap, inconsistent `fullSuite`, invalid `sourceRunId`, full runs
  with requested files or non-full coverage, selected runs with missing/extra
  requested files, or selection not matching `manifest.files`.

## 3. Qualification isolation

Formal eligibility requires a valid selection with `source: "full"` and
`fullSuite: true` (helper `isSelectionFormalEligible`). Any selected invocation,
including explicit all-files selection, is forced non-formal:

- Runner manifest acceptance: `acceptance.formalEquivalence = false`,
  `acceptance.qualified = false` in the initial record, finalization, and abort
  handling. All selected cases passing still exits 0 with `status: "passed"`,
  `complete: true`, and a note that selected runs cannot serve as a baseline or
  formal acceptance conclusion. Failures exit 1 and are never reported as
  passed.
- Core baseline preflight (`validateBaseline`): malformed/inconsistent selection
  adds `selection_invalid`; valid selected or partial selection adds
  `baseline_selected`. Legacy baselines without `selection` remain accepted
  under the existing checks.
- Independent verifier:
  - `loadManifest` validates selection against `manifest.files`; malformed or
    inconsistent scope yields `selection_invalid` errors.
  - `assessRunFormality` adds reasons for malformed selection, non-`full`
    source, `fullSuite=false`, or empty selection. Such runs are never
    `runFormalEligible`, so comparison stays diagnostic and `equivalent` is
    always false.
  - `assessBaselineManifest` rejects selected baselines with `baseline_selected`
    (or `baseline_selection_invalid` for malformed selection).
  - Explicit `--formal` with a selected current run fails with `run_not_formal`;
    explicit `--formal` with a selected baseline fails with `baseline_selected`.
  - Diagnostics/forged acceptance fields (`formalEquivalence: true`,
    `qualified: true`) do not override selection reasons.
- Diagnostic (`--diagnostic`) selected semantics are unchanged: the run remains
  diagnostic, skips/todos remain warnings, and it is never formal.
- A selected run writes a new run directory and never modifies its source or
  baseline artifacts (covered by a byte comparison test).

Legacy manifests without `selection` remain readable and usable under the
previous formal serial baseline rules. Missing fields inside a present
`selection` object never count as eligible.

## 4. Strict selected results

For non-diagnostic selected runs, all selected files and cases must pass:

- Runner: skipped, todo, failed, cancelled, timed-out cases, missing
  `run_complete`, missing `file_summary`, nonzero child exit, signals, cleanup
  failures, and resource cleanup failures fail the shard/run (`status: "failed"`,
  exit 1 unless aborted by timeout/SIGINT/SIGTERM), with `qualified=false` and
  `formalEquivalence=false`.
- Verifier: for selected non-diagnostic runs, skipped/todo cases and files are
  errors (`test_skipped`, `test_todo`, `file_skipped`, `file_todo`), not
  warnings. Failures, cancellations, timeouts, incomplete reports, structural
  issues, and cleanup failures are already errors. Diagnostic selected runs
  retain warning behavior for skip/todo.
- Existing diagnostic and legacy non-selected semantics are unchanged.

## 5. H4 and rerun shared facts

### `inspectShardReport(reportFile, assignedFiles?)`

Backward-compatible extension of `ShardReportInspection` adds:

- `readable`, `truncated` (`true` when the last non-empty line is malformed,
  `run_complete` is missing, or `run_complete.complete !== true`).
- `startedFiles`, `completedFiles`, `summarizedFiles`, `assignedFiles`,
  `assignedNotStartedFiles`, `startedNotCompletedFiles`,
  `completedNotSummarizedFiles`.
- `lastEventType`, `lastEventFile` from the last successfully parsed record.
- `runCompleteState` parsed from reporter `run_complete.state`:
  `runSummarySeen`, `interrupted`, `lastSourceEvent`, `lastEmittedRecord`,
  `filesStarted`, `filesCompleted`, `filesSummaryRecorded`,
  `filesMissingComplete`, `filesMissingSummary`, `filesCompleteWithoutSummary`,
  `filesFailed` (bounded observed facts and classification kind per failed
  file), `filesTimedOut`, `filesCancelled`, and `fileLastEvents`.
- Existing fields (`counts`, `issues`, `structuralIssues`, `runStartSeen`,
  `runCompleteSeen`, `runCompleteComplete`, `runCompleteSuccess`,
  `runSummarySuccess`, `malformedLines`) are unchanged.

### Manifest `shard.diagnostics`

Every shard receives a `diagnostics` object (null until finalized):

- Report facts: `reportReadable`, `reportTruncated`, `malformedLines`,
  `runStartSeen`, `runCompleteSeen`, `runCompleteComplete`,
  `runCompleteSuccess`, `runCompleteState`.
- File lifecycle: `startedFiles`, `completedFiles`, `summarizedFiles`,
  `assignedNotStartedFiles`, `startedNotCompletedFiles`,
  `completedNotSummarizedFiles`, `filesMissingComplete`, `filesMissingSummary`,
  `filesCompleteWithoutSummary` (reporter `run_complete.state` values when
  present, otherwise event-derived).
- `lastEventType`, `lastEventFile`, `exitCode`, `signal`.
- Bounded/redacted stderr: `stderrBytes`, `stderrTail` (last 4096 bytes/characters,
  credential-redacted via `redactSensitiveText`), `stderrTruncated`.
- Resource cleanup: `resourceRegistryDir`, `resourceCleanup` (`registryDir`,
  `examined`, `removed`, `absent`, `skipped`, `errors`), and `cleanup`
  (`{ ok, errors }`, filled by cleanup summarization).

### Per-shard resource registry cleanup

- `buildChildEnv` sets `OCTODAY_TEST_RESOURCE_DIR` to
  `<runDir>/resources/shard-<index>`.
- The runner creates that directory before spawning the shard child.
- After the child closes, aborts, or is killed by timeout, the runner sweeps
  records for `{ runId, shardId: String(index) }` using the shared
  `sweepResourceRecords` helper. Emergency exit and never-started shards are
  also swept via diagnostics finalization.
- Cleanup adds a blocking record `shard-<index>:resources`. It fails when there
  are skipped/unknown records or sweep errors; its detail lists only the
  skipped/error resource paths (removed/absent counts are summarized on success).
- Only recorded resources owned by the matching run and shard under the OS
  temporary directory are removed; no unrelated processes or paths are touched
  or killed.

## 6. Tests and verification evidence

Commands run in the snapshot (targeted tests only; no full browser suite and no
`pnpm build`):

```text
node --test tests/browser-test-v02-selection.test.ts tests/browser-test-v02-faults.test.ts
node --test tests/browser-test-runner.test.ts tests/browser-test-verify-cli.test.ts tests/browser-test-cli.test.ts
node --test tests/browser-test-report.test.ts tests/browser-test-h4-diagnostics.test.ts tests/test-resource-registry.test.ts
node node_modules/typescript/bin/tsc --noEmit
```

Observed results:

- V02 selection + fault tests: 12 passed, 0 failed. Coverage includes full run,
  one/multiple selection, explicit all-files, empty/unknown/duplicate/escape/
  non-serial/baseline-conflict/invalid-origin rejections, Windows separator,
  spaces, Unicode and absolute-path normalization, rerun origin/sourceRunId,
  dry-run selection, legacy manifest compatibility, malformed selection in
  verifier and baseline preflight, selected-as-baseline, forged acceptance,
  explicit `--formal` bypass attempts, failure/skip/todo/cancel/timeout strict
  results, diagnostic skip preservation, crash without summary, truncated/
  missing `run_complete`, assigned-not-started, bounded/redacted stderr tail,
  owned resource sweep, unknown/skipped resource cleanup failure, timeout abort
  sweep, and unchanged prior artifacts.
- Existing runner CLI tests: 38 passed, 0 failed.
- Report/verifier, H4 diagnostics, and resource registry tests: 38 passed,
  0 failed.
- H4 + runner unit + registry recheck after diagnostics integration: 33 passed,
  0 failed.
- `tsc --noEmit`: exit 0.

## 7. Agent E rerun integration notes

- Invoke the existing serial runner with repeated `--file <path>` for each
  selected rerun file and `--selection-origin rerun --source-run <originalRunId>`;
  do not pass `--baseline`.
- Read `manifest.selection` for `source`, `sourceRunId`, `selectedFiles`,
  `excludedFiles`, `digests`, and `counts`; `complete` only describes run
  lifecycle, not coverage or acceptance.
- Reconcile failures using report `file_start`, `file_complete`,
  `file_summary`, `run_complete.state` (`filesFailed`, `filesMissingComplete`,
  `filesMissingSummary`, `filesCompleteWithoutSummary`, `fileLastEvents`) and
  manifest `shards[].diagnostics` (`assignedNotStartedFiles`,
  `startedNotCompletedFiles`, `completedNotSummarizedFiles`, `reportTruncated`,
  `lastEventType`, `lastEventFile`, `stderrTail`, `resourceCleanup`).
- Never interpret a missing summary, truncated report, or `run_not_formal` as
  success. A rerun directory is a new diagnostic/non-formal run; it never
  changes the original run artifacts or its acceptance result.

## 8. Remaining issues and risks

- **Legacy manifest provenance:** a legacy manifest without `selection` must
  remain compatible, so a forged manifest that strips `selection` from an
  explicit all-files run and also forges formal acceptance fields is
  indistinguishable from an old serial baseline. Selected subset runs still
  fail file-set and coverage checks in preflight/verification. A future schema
  bump could require selection for new manifests if that residual case matters.
- **No complete structured serial acceptance:** per V02, targeted tests and
  typecheck only were run in this snapshot; a complete structured serial pass
  on final inputs is still required before relying on selected workflow
  evidence and as a V03 baseline candidate.
- **Build ownership:** `pnpm build` was intentionally not run here; Agent A
  owns build verification. Type checking (`tsc --noEmit`) passed.
- **Reporter/runner coordination:** runner diagnostics consume the Agent C
  reporter fields (`run_complete.state`, observed/classification, bounded
  logs). If those fields are absent in older reports, diagnostics fall back to
  event-derived lifecycle facts rather than inventing causes.
- **Resource registry coverage:** cleanup only covers resources explicitly
  recorded in `OCTODAY_TEST_RESOURCE_DIR` by test helpers; unrecorded temp
  files remain outside this mechanism and are covered by the existing artifact
  cleanup checks.
- **Emergency exit:** abort/signal emergency exit sweeps as part of cleanup
  finalization, but a hard kill during an emergency exit is best effort; normal
  completion and timeout/abort paths sweep synchronously after child close.
- **Verifier baseline error code prefix:** malformed baseline selection
  surfaces as `baseline_selection_invalid` (via load errors) plus
  `baseline_selection_invalid` from baseline assessment; selected valid
  baselines surface `baseline_selected`. Consumers should match both codes.
