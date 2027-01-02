# V01.1 / V02 P0 Closeout: Rerun Consistency, Selected-Mode Expression, Native Test Cleanup (Agent D)

Date: 2026-12-31. Workspace: `Z:/Workspace/git@hub/front-day` (Node `v24.15.0`, Windows 11 x64). Scope: rerun driver reconciliation, selected-run acceptance expression, and native `pnpm test` resource cleanup. No product code, docs, `tests/support.ts`, `scripts/browser-tests-core.ts` (or its core types), or attention UI files were modified. No full suites or full browser tests were run and `dist` was not rebuilt.

## Files changed

| File | Change |
| --- | --- |
| `scripts/rerun-browser-failures.ts` | Shared `parseSelectionRecord` validation made unconditional; schemaVersion=2 missing scope rejected; `selection:null` rejected; manifest/selection/shard/fileHashes consistency checks; duplicate/unknown/deleted scope and assignment handling; `source.selectionSource` reports `missing`/`invalid`. |
| `scripts/browser-test-report-shared.ts` | Added `AcceptanceQualification` (`formal`, `selected-strict`, `diagnostic`), `resolveAcceptanceQualification`, `isAcceptanceQualification`, and `isStrictAcceptanceQualification` helpers. |
| `scripts/browser-tests.ts` | Selected runs record `acceptance.qualification='selected-strict'`, `strict=true`, a strict non-formal note, dry-run acceptance fields, and unambiguous terminal summary/verify lines; selected strict failures/skips/todos still fail; formal/diagnostic semantics unchanged. |
| `scripts/browser-test-verify.ts` | Validates qualification/conflicts, schemaVersion=2 missing selection, selected-strict baseline rejection; exposes `runQualification`/`runStrict`; strict selected outcomes preserved; textual output distinguishes selected-strict from diagnostic. |
| `scripts/run-regression-tests.ts` (new) | Minimal outer lifecycle wrapper for native `node --test` used by `pnpm test`: same native targets/runner/output/exit code, owned resource registry env, post-exit sweep of dead-owner recorded temp dirs only. |
| `package.json` | `test` script changed only: `node --test tests/*.test.ts verification/collaboration/*.test.ts` -> `node scripts/run-regression-tests.ts`. |
| `tests/browser-test-rerun.test.ts` | Added schema-2/legacy scope, consistency, duplicate, unknown/deleted, assignment, origin/fullSuite, corrupt-report, and unstarted-file tests; V01 report-source assertion follows the actual in-run manifest path. |
| `tests/browser-test-v02-selection.test.ts` | Manifest, dry-run, terminal, verifier JSON/text assertions for `selected-strict`/`strict` and formal/diagnostic distinctions. |
| `tests/browser-test-v02-faults.test.ts` | Strict selected failure/skip/todo/cancel/timeout/crash/resource/timeout-abort qualification assertions plus diagnostic preservation. |
| `tests/run-regression-tests.test.ts` (new) | Isolated native discovery/output/exit-code, abrupt-kill sweep, and sweep safety (dead owner, live owner, invalid record) tests. |
| `verification/v02/p0-rerun-cleanup.md` (new) | This report. |

## 7.2 Rerun consistency

Resolution in `analyzeRun` / plan output:

- Selection parsing now always goes through `parseSelectionRecord(manifest.selection, rawManifestFiles)`; no duplicate validator was added.
- **schemaVersion=2 missing `selection`**: refused as an unsafe selection (`safe=false`, exit 3, no runner invocation, `rerunNeeded=false`, `noRerunNeeded=false`, `runnerInvocation=null`) even when the report, status, exit code, and `complete=true` look like a perfect full pass. `source.selectionSource='missing'`. It is never analyzed as a complete full run. Schema 1 manifests without `selection` remain accepted as legacy (`selectionSource=null`).
- **`selection:null`**: present-but-invalid for both schema 1 and 2 (`safe=false`, exit 3, issue includes `null is not legacy absence`, `selectionSource='invalid'`).
- **Selection inconsistent with `manifest.files`**: caught by the existing `parseSelectionRecord` expected-selected-files cross-check (`manifest files entry is missing from selection.selectedFiles` / `not in selection.selectedFiles`).
- **Duplicates/unknown/deleted scope**: duplicate `manifest.files` entries, duplicate selection list entries, selection files not in `selection.discoveredFiles`, selection files deleted from `manifest.files`, and `manifest.fileHashes` entries for files no longer listed in `manifest.files` refuse safe selection. Shard assignments to files not listed in `manifest.files` also refuse safe selection. Duplicate shard indexes refuse safe selection. Cross-shard duplicate assignments are handled conservatively (file selected once with `duplicate_assignment` reason); duplicate entries within one shard are deduplicated and recorded as a manifest warning; manifest files not assigned to any shard are still selected conservatively (`unassigned`).
- **Origin/fullSuite conflicts**: `parseSelectionRecord` rejects `source=full` with `fullSuite=false`/requested files, inconsistent `fullSuite` coverage, `source=rerun` without `sourceRunId`, non-rerun origins with `sourceRunId`, non-full origins with empty `requestedFiles`, and missing requested files. Tests cover each class.
- **Corrupt/missing/truncated reports**: existing conservative selection of all assigned files with `corrupt_report`/uncertain shard was re-verified for schemaVersion=2 manifests.
- **Assigned-not-started**: existing `not_started` reconciliation was re-verified for schemaVersion=2 manifests.
- **Missing/deleted selected files against current discovery**: existing `missingSelectedFiles` refusal and `missingOriginalFiles`/`renamedCandidates` reporting remain; non-target deleted originals stay explicitly reported rather than silently ignored.

## 7.3 Selected-mode expression

Selected/explicit/affected/rerun/smoke runs now express strict non-formal semantics explicitly while remaining strict:

- **Manifest acceptance**: `acceptance.mode` remains the legacy-compatible `'formal'`/`'diagnostic'` value defined in `scripts/browser-tests-core.ts` (core type was out of scope), and adds `qualification: 'selected-strict' | 'formal' | 'diagnostic'` and `strict: true | false`. Selected runs record `qualification='selected-strict'`, `strict=true`, `formalEquivalence=false`, `qualified=false`, and a note stating strict selected semantics (all selected cases must pass; failures/skips/todos fail) and non-formal status. Full formal runs record `qualification='formal'`, `strict=true`; diagnostic runs record `qualification='diagnostic'`, `strict=false`.
- **Dry-run output**: `acceptanceMode` is `selected-strict` for selected runs (and adds `acceptanceQualification`, `acceptanceStrict`, `acceptanceFormal`, `acceptanceNote`). Full formal stays `formal`; diagnostic stays `diagnostic`.
- **Terminal summary**: prints `acceptance: mode=... qualification=... strict=... formalEquivalence=... qualified=...`; selected mode description says strict selected semantics/non-formal; verify line says `(strict selected check; non-formal, not a formal equivalence conclusion)` for selected runs; diagnostic keeps its diagnostic-only suffix; selected pass/abort/failure messages state strict selected semantics. Strict selected failure/skip/todo still exit nonzero (`failed`) and are not downgraded to diagnostic warnings.
- **Verifier**: rejects/categorizes `acceptance.qualification=selected-strict`, catches forged `qualification=formal` with non-formal selection, rejects selected-strict baselines, and adds `runQualification`/`runStrict` to JSON summary. Text output reports `Selected strict check/ comparison complete ... strict selected semantics; non-formal ...` and `Acceptance qualification: selected-strict (...)`, distinct from diagnostic output. Strict selected skip/todo/cancel/timeout/failure errors remain errors; diagnostic `skip`/`todo` warnings are unchanged.
- **Qualification isolation preserved**: full formal qualification, selected all-files non-formal, selected baseline rejection, explicit `--formal` rejection, forged acceptance isolation, and diagnostic warning semantics all pass existing and added tests.

## 7.1 / H2 Native `pnpm test` cleanup

### Assessment and isolated fault evidence

Existing `tests/support.ts` behavior, probed with a temporary fixture importing the real `tests/support.ts` (`harness()`, `OCTODAY_TEST_RESOURCE_DIR` set) under native `node --test`:

| Fixture behavior | Node test exit | Harness dir remains | Registry record remains |
| --- | ---: | --- | ---: |
| Normal completion (no explicit cleanup) | 0 | no | 0 |
| `process.exit(0)` without cleanup | 0 | no | 0 |
| Uncaught throw / assertion failure | 1 | no | 0 |
| `process.kill(process.pid, 'SIGKILL')` | 1 | **yes** | **1** |
| `process.abort()` | 1 | **yes** | **1** |

Conclusion: ordinary Node test file failures/crashes whose process exits normally run the synchronous `exit` hook and clean owned temp directories (and remove records). Abrupt death (`SIGKILL`, native abort, hard terminate) cannot run JavaScript exit hooks; without an outer registry sweep the directory remains (and with no `OCTODAY_TEST_RESOURCE_DIR` there is no ownership record). `SIGINT`/`SIGTERM` handlers cover cooperative termination only.

### Minimal outer lifecycle wrapper

`scripts/run-regression-tests.ts` is added and `pnpm test` now runs it. Exact behavior:

- Targets: when invoked with arguments, they are passed as targets to `node --test`; with no arguments (the package script), it uses the same two native globs `tests/*.test.ts` and `verification/collaboration/*.test.ts`. Node's own test runner resolves the globs (verified on Node 24 Windows), so discovery is native.
- Invocation: spawns `node --test <targets>` with inherited cwd/stdout/stderr, no concurrency override (Node's default file concurrency preserved), and no test timeout/retry changes. Output and error reporting come directly from the native runner. `NODE_TEST_CONTEXT` is cleared only in the child env to avoid Node's recursive-runner skip when the wrapper itself is invoked from inside a test; ordinary shell/pnpm invocations do not set it.
- Registry: creates one fresh `octoday-regression-*` directory under the real OS temp root and sets `OCTODAY_TEST_RESOURCE_DIR` for the child process tree, so `tests/support.ts` records owned temp directories from every test file process.
- Lifecycle: forwards `SIGINT`/`SIGTERM` to the child and re-raises/propagates its exit code. After the native runner closes, reads only records in that wrapper-owned registry, groups by `(runId, shardId)`, skips groups with any live `ownerPid`, and calls the shared `sweepResourceRecords` for dead-owner groups (which enforces temp-root containment, symlink/junction checks, and exact run/shard ownership). If no records remain, the registry directory is removed; if residual/skipped/invalid records remain, they and the registry path are reported on stderr and left intact for inspection. No global process/temp scan or kill is performed. A `process.on('exit')` fallback performs the same sweep if the wrapper exits unexpectedly.
- Verified by `tests/run-regression-tests.test.ts`:
  - native two-file glob discovery, both markers in output, `tests 2`, exit 0, empty stderr;
  - failing file exits 1 with native failure output;
  - a test file that creates a `harness()` directory and dies via `SIGKILL` leaves the dir through normal support hooks but the wrapper sweeps it after native exit, with native failure output preserved;
  - `sweepRegressionResources` removes dead-owner recorded resources and the empty registry, leaves live-owner resources/records with a skip message, reports invalid records and leaves them.

### Remaining limits and follow-up

- **Unrecorded resources**: wrapper only sweeps paths recorded via `tests/support.ts` with `OCTODAY_TEST_RESOURCE_DIR` (and only paths inside the OS temp root). Directories created outside `trackOwnedDirectory`/support, caller-owned paths outside temp, and registry writes before registration remain outside cleanup, same as before.
- **Child processes of abruptly killed test files**: the registry records directories, not PIDs. On Windows probes, a non-detached child spawned by a killed test file process died with it, while a detached child survived; POSIX was not exercised and non-detached children can be reparented after a parent `SIGKILL`. Follow-up: add owned-child process records (pid plus creation-time/identity token) to the resource registry in `tests/support.ts`/`serve()`, and have the wrapper (or browser runner) terminate only matching recorded children owned by the same run/shard after the owner dies, verifying process identity before any targeted termination. This needs `tests/support.ts` ownership (out of scope here) and must never fall back to scanning/killing unknown PIDs.
- **Wrapper hard death**: if the wrapper itself is killed with `SIGKILL`/native crash, no sweep runs; its `octoday-regression-*` registry and recorded dirs remain under the OS temp directory for manual inspection. A follow-up could record the wrapper's registry/owner token in an outer runner only.
- **PID reuse**: the wrapper's live-owner check is conservative; if a recorded owner PID has been reused by an unrelated live process, the resource is skipped (leaked/reported), never deleted. Dead-owner sweep still uses the shared safe path validation.

## Commands and results

All commands ran from `Z:/Workspace/git@hub/front-day` (Node `v24.15.0`, Windows 11 x64). No full suite or full browser acceptance was run.

```text
node --test --test-concurrency=1 tests/browser-test-rerun.test.ts tests/browser-test-v02-selection.test.ts tests/browser-test-v02-faults.test.ts tests/run-regression-tests.test.ts
```
Result: **32 passed, 0 failed** (duration 58809.791 ms), including 17 rerun, 6 selection, 6 faults, 3 wrapper tests.

```text
node --test --test-concurrency=1 tests/browser-test-runner.test.ts tests/browser-test-verify-cli.test.ts
```
Result: **26 passed, 0 failed** (duration 6442.2407 ms).

```text
node --test --test-concurrency=1 tests/browser-test-report.test.ts tests/browser-test-h4-diagnostics.test.ts tests/browser-test-cli.test.ts
```
Result: **47 passed, 0 failed** (duration 70779.4947 ms).

```text
node node_modules/typescript/bin/tsc --noEmit
```
Result: exit 0, no output (`TSC_OK`).

```text
node scripts/run-regression-tests.ts tests/run-regression-tests.test.ts
```
Result: exit 0, **3 passed, 0 failed** (duration 1054.7371 ms), exercising the package entry point with an explicit target.

Isolated crash probe (temporary fixture under the OS temp directory, all probe fixtures/leftover harness dirs removed afterward; `OCTODAY_TEST_RESOURCE_DIR` set per run):
```text
normal: status=0, dirExists=false, records=0
exit:   status=0, dirExists=false, records=0
throw:  status=1, dirExists=false, records=0
kill:   status=1, dirExists=true,  records=1
abort:  status=1, dirExists=true,  records=1
```

## Residual risks summary

- Schema 1 legacy manifests remain compatible by design; a tampered manifest that relabels itself schema 1 and strips `selection` is still indistinguishable from legacy (also noted in the V02 independent review). Schema 2 missing/invalid scope is refused.
- `acceptance.mode` stays `'formal'`/`'diagnostic'` for core type and legacy compatibility; consumers must read `acceptance.qualification` (new) and selection to distinguish selected-strict runs. Core baseline preflight was not edited.
- Verifier diagnostic strictness still trusts manifest-declared diagnostic markers in the pre-existing way for legacy compatibility; selected strict runs remain strict unless a manifest self-declares diagnostic, which is the existing documented non-blocking finding.
- Rerun reconciliation remains conservative: corrupt reports/shards/cleanup failures can select more files than strictly failed; wrapper cleanup leaves unrecorded resources and orphan process gaps as detailed above.
