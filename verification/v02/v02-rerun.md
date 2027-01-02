# V02 Failure Rerun Driver

Status: Implemented (rerun driver, selection reconciliation, input comparison, and tests)

Scope: the V02 rerun deliverable in
[`docs/system-optimization/verification-efficiency.md`](../../docs/system-optimization/verification-efficiency.md).
This document covers `scripts/rerun-browser-failures.ts` and its tests. It does
not modify the runner, core, verifier, reporter, support, package, docs, or
product code owned by other V02 agents.

## Files changed

- `scripts/rerun-browser-failures.ts`: new CLI driver that reconciles an
  original run directory, validates safe selection against current discovery,
  compares input identity, and invokes the existing serial runner for selected
  failing files.
- `tests/browser-test-rerun.test.ts`: 14 targeted tests over the real V01 raw
  run, synthetic manifests/reports, and isolated fixture repositories.
- `verification/v02/v02-rerun.md`: this record.

No other file was modified. The V01 raw evidence tree was not modified.

## CLI contract

```text
node scripts/rerun-browser-failures.ts --run <originalRunDir> [--out <newRunDir>] [--dry-run] [--json] [--root <repoRoot>]
```

- `--run <runDir>` (required): validated as a directory containing a readable
  `manifest.json` (kind `octoday-browser-test-manifest`, schemaVersion 1,
  valid `runId`, status/exitCode/complete, `files`, non-empty `shards` with
  file arrays and statuses). Malformed JSON, wrong kind/schema, missing
  manifest, manifest symlink escape, or bad run ID exit 2 with a clear error.
- `--out <newRunDir>` (optional): must not be the original run directory, inside
  it, or contain it; if it exists it must be an empty directory. Default is
  `<os tmp>/octoday-browser-tests/<newRunId>`.
- `--dry-run`: computes and prints the plan; does not create directories or
  invoke the runner.
- `--json`: prints the plan (or plan + execution result) as JSON. `--help/-h`
  prints usage.
- `--root <repoRoot>` (optional): repository root used for current discovery,
  input comparison, and locating `scripts/browser-tests.ts`; default is the
  repository containing the driver script.

Exit codes: `0` plan/dry-run/no-rerun-needed or rerun exited 0; `1` rerun
executed and the runner exited 1 (other non-zero runner codes are propagated);
`2` usage / invalid run directory or manifest / missing runner; `3` safe
selection refused.

## Selection reconciliation

The driver reads only `manifest.json` and shard reports inside the validated
run directory. Report paths are resolved lexically first and never stat-ed or
read when outside the run directory; a canonical `reports/shard-N.jsonl` under
the run directory is used when a manifest report path is missing, relative, or
unsafe (the V01 manifest's relocated absolute report path is ignored this way).
Reports larger than 64 MiB are treated as unreadable. Diagnostics in
`shards[].diagnostics` and report events/state (`inspectShardReport`,
`run_complete.state`) are merged.

Per shard:

- **Corrupt/missing/truncated reports** (`readable=false`, truncated, missing
  `run_start`/`run_complete`, `complete!==true`, malformed JSON lines,
  structural issues, diagnostics `reportTruncated`/`reportComplete=false`,
  missing report file, oversized report): conservatively select all assigned
  files with category `corrupt_report`, record an uncertain shard, and never
  treat missing summaries as success.
- **Case/suite/file outcomes** (`inspectShardReport` issues): failure ->
  `assertion_failure`/`suite_failure`/`file_failure`; timeout -> `timeout`;
  cancelled -> `cancelled`; skip/TODO -> recorded in the separate `skipTodo`
  list (not selected by themselves).
- **Lifecycle**: assigned-but-not-started (`not_started`), started-but-not-
  completed (`incomplete`), completed-without-summary
  (`missing_summary`), state lists `filesMissingComplete` /
  `filesMissingSummary` / `filesCompleteWithoutSummary`, and
  `runCompleteState.filesFailed` with `classification.kind` (`crash`,
  `timeout`, `cancelled`, `file_failure`).
- **Attribution mismatch**: a failure attributed to a file not assigned to the
  shard records the unexpected file and conservatively selects the shard's
  assigned files as `unattributed_failure`.
- **Shard aborts**: status `cancelled`/`timed-out`/`error`, non-empty shard
  `signal`, or `interruptedBy` -> select assigned files (`shard_abort`). A
  non-zero/failed shard exit with a trustworthy report keeps attributed file
  failures (the V01 shard exit 1 selects only `approval-position.spec.ts`); a
  non-zero exit with no attribution selects assigned files conservatively.
- **Cleanup/infrastructure**: `shard.cleanupOk=false`, shard/diagnostics
  cleanup errors, diagnostics resource cleanup errors/skipped entries,
  blocking failing `cleanups[]` entries named `shard-N:*`, and run-level
  blocking failures (`manifest.cleanups` non-shard names, `manifest.cleanup.ok
  =false` without attributable entries) select the affected shard's (or all)
  assigned files and are also reported in the separate `infrastructureFailures`
  list.
- **Run-level**: incomplete manifest (`complete!==true`) selects all assigned
  files (`run_incomplete`); duplicate shard indexes and malformed selection
  records refuse safe selection; duplicate file assignments select the file
  once; manifest files not assigned to any shard are selected conservatively
  (`unassigned`); a failed run with no attributed files selects all assigned
  files (`unattributed_failure`); a failed run whose only non-pass outcomes
  are skip/TODO explains them separately and does not launch a rerun.
- **Unsafe/malformed paths** anywhere in manifest files, shard files, selection,
  report issues, or diagnostics lists are recorded and refuse safe selection
  (exit 3). They are never passed to the runner.

Skip/TODO outcomes are always listed separately (`skipTodo`) with file, kind,
name and outcome. Infrastructure failures are listed separately
(`infrastructureFailures`) with scope, shard, source and message. Cleanup
failures also appear on selected files as `cleanup_failure` reasons.

## Safe selection, discovery, and input identity

- Selected files are normalized repo-relative `tests/browser/*.spec.ts` paths
  validated against current `discoverBrowserTestFiles(root)` and emitted in
  deterministic discovery order. Missing selected files are reported in
  `missingSelectedFiles`; original manifest files missing from discovery are
  reported in `missingOriginalFiles`; exact-hash matches against current
  discovered files are reported in `renamedCandidates`. Any missing selected
  file (or unsafe path/scope issue) sets `safe=false`, exits 3, and never
  launches the runner.
- Input comparison records explicit `changes[]` (kind, field, original,
  current, detail): repository root, source-input digest and per-directory/
  per-tracked-file hashes (`captureSourceInputs`, including `server`, `shared`,
  `src`, `tests/browser`, `tests/fixtures`, `tests/support.ts`,
  `scripts/browser-test*.ts`, `tests/browser-test*.ts`), selected file hashes
  (`manifest.fileHashes`), `dist` digest/count/bytes (`hashDirectory`), Node
  version, runtime platform/arch/modules/v8, platform/arch, OS
  platform/type/release/arch/cpuCount, package.json and pnpm-lock hashes,
  `playwright-core` version, and the recorded browser path's existence.
  Original `pnpm`, browser version (not re-detected without launching the
  browser), git head, and absent original identity fields are listed in
  `unverified`. `sameInputs` is true only when there are no changes and no
  unverified identity fields; the new run is always a diagnostic rerun and the
  text/JSON explicitly state it never implies same-input equivalence.

## Runner invocation and linkage

When a safe selection has files and `--dry-run` is not set, the driver builds
the argument array in code (no shell strings) and spawns only the repository
runner:

```text
<node> <root>/scripts/browser-tests.ts --mode serial
  --file <selected 1> [--file <selected N>...]
  --selection-origin rerun --source-run <originalRunId>
  --out <newRunDir> --run-id <generated rerun run id>
```

The runner performs execution, timeout handling, reporting, verification and
cleanup. It records `selection.source=rerun`, `selection.sourceRunId` and
partial coverage; selected runs are forced non-formal (`qualified=false`,
`formalEquivalence=false`) by the existing runner/verifier contract. The
original run's manifest, reports, logs and acceptance state are never written.
After the runner creates the new run directory, the driver writes
`<newRunDir>/rerun.json` containing source run ID/path/manifest hash, selected
files, reasons, skip/TODO, infrastructure failures, uncertain shards, input
comparison and runner exit code. The original verdict is never changed by a
rerun pass.

With no failure targets (`noRerunNeeded=true`) the driver prints a clear
message, does not invoke the runner, and does not create `--out`.

## Tests and verification evidence

Commands run in the snapshot (targeted tests only; no full browser suite and no
`pnpm build`):

```text
node --test --test-concurrency=1 tests/browser-test-rerun.test.ts
node node_modules/typescript/bin/tsc --noEmit
node scripts/rerun-browser-failures.ts --run verification/v01/raw/browser-serial/run --dry-run
```

Observed results (Node `v24.15.0`, Windows 11 x64, snapshot):

- `tests/browser-test-rerun.test.ts`: **14 passed, 0 failed** (~13.7 s),
  covering:
  - real V01 raw run selection (only `tests/browser/approval-position.spec.ts`,
    non-zero shard exit, relocated manifest report path ignored, raw tree
    unchanged, explicit input changes);
  - synthetic failed assertion;
  - timeout/cancelled selection and separate skip/TODO reporting plus
    skip/TODO-only no-launch;
  - crash without `file_summary` and assigned-but-not-started;
  - truncated, corrupt-line, missing, diagnostics-truncated reports and an
    unsafe outside report path (outside file not read);
  - shard abort, shard cleanup failure, diagnostics resource cleanup failure,
    and run-level infrastructure-only cleanup failure;
  - malformed JSON / missing manifest / wrong kind / unsafe manifest file paths
    / malformed selection / `--out` inside original;
  - missing and renamed selected files refusal;
  - input changes for source inputs, selected hash, dist, node/runtime,
    package/lock and browser identity;
  - no-failure no-op without runner launch or output directory;
  - real fixture rerun: new run ID, `selection.source=rerun`,
    `sourceRunId`, partial selection, non-formal acceptance, pristine original
    tree/verdict, baseline preflight `baseline_selected` rejection, explicit
    verifier `--formal` `run_not_formal` rejection and diagnostic comparison;
  - suite failure and attribution-to-unassigned-file conservative selection;
  - embedded manifest/report commands never executed (marker file absent);
  - CLI argument errors.
- `tsc --noEmit`: exit 0.
- V01 real run evidence (dry-run): selected exactly
  `tests/browser/approval-position.spec.ts` with `assertion_failure` and
  `file_failure` reasons, `safe=true`, no skip/TODO, infrastructure or
  uncertain shards, and 20 explicit input changes (root, source digest,
  directories/files, selected file hash, dist) with
  `sameInputs=false`/`fullyVerified=false`.
  V01 manifest SHA-256 before/after:
  `49e19cba3f77e600b95c63903207b0b2e5c620c00758a49521cfef8dac41698f`;
  V01 `reports/shard-0.jsonl` SHA-256 before/after:
  `6e458f6a4a55507eb8ddfc7d5b183fa4ac473d534c601405b11f095177dfab2e`;
  full V01 run tree hash comparison reported unchanged.

## Risks and remaining gaps

- **Skip/TODO-only runs:** skip/TODO outcomes are reported separately and do
  not by themselves select files for rerun (a rerun reproduces the same skip).
  A run that failed only because of skip/TODO exits 0 from the driver with
  `noRerunNeeded=true` and an explicit explanation; callers wanting a strict
  selected rerun of skip/TODO files must select them explicitly with the
  runner.
- **Browser identity:** the driver never executes manifest-provided paths.
  Browser identity is checked only by recorded path existence and recorded
  version equality when present; version is listed as unverified because no
  browser is launched. `pnpm` and git head are also unverified (not executed).
  Consequently `sameInputs` is normally false unless the original environment
  omitted those fields.
- **Legacy reports without H4 state:** crash classification relies on
  `run_complete.state.filesFailed[].classification` / diagnostics. Legacy
  reports (for example V01) still select crashed/missing-summary files through
  file events and missing-summary detection, but reason labels fall back to
  `file_failure`/`missing_summary` rather than a specific crash kind.
- **Conservative over-selection:** corrupt/truncated reports, shard aborts,
  attribution mismatches, unassigned manifest files, incomplete manifests and
  run-level cleanup/verification failures select all assigned files for the
  affected shard(s), which can include already-passing files. This is
  intentional to avoid missing relevant failures.
- **Report path relocation:** absolute report paths recorded in a relocated
  run directory (like the copied V01 evidence) are ignored as outside the
  validated run directory and the canonical `reports/shard-N.jsonl` inside the
  run directory is used. Runs whose report filename is not `shard-N.jsonl` must
  keep a valid run-local path in the manifest.
- **No full rerun acceptance:** tests use synthetic reports and tiny Node-test
  fixtures; no real browser suite rerun was executed in this snapshot, and the
  complete structured serial acceptance on final inputs remains a V02 gate
  outside this driver's scope.
