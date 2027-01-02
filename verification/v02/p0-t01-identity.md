# V01.1/V02 P0-2 and P0-3 Closeout: T01 Snapshot Dependency and Input Identity

Date: 2026-12-31
Owner: Agent C

Status: Implemented and verified for P0-2 and P0-3.

## Scope

Files changed:

- `verification/t01/independent-final-review.ts`
- `scripts/browser-tests-core.ts` (source-input, input-identity, and baseline-identity helpers only)
- `tests/browser-test-input-identity.test.ts` (new)
- `verification/v02/p0-t01-identity.md` (this report)

Not edited: rerun driver, runner/verifier/reporter scripts, package scripts, documentation, or existing fixture/test-support files.

## P0-2: Independent snapshot dependency completeness

### Defect

`verification/t01/independent-final-review.ts` copied a fixed `SCRIPT_FILES` list into its isolated fixture. `scripts/browser-tests.ts` had gained a runtime relative import of `scripts/test-resource-registry.ts`, which was missing from that list, so every isolated CLI spawn failed at module resolution and the script exited `2` before running the 57 review checks.

### Fix

- Added `test-resource-registry.ts` to the independent snapshot list.
- Added a dependency-completeness guard in `independent-final-review.ts` immediately after copying the snapshot, before hashing or spawning anything. It extracts local relative import/export/require specifiers from every snapshotted `.ts`/`.js` file and requires every target to resolve to a file inside the snapshot. Any missing target fails fast with `[snapshot] dependency completeness guard failed; missing: ...` and exit code `2`.
- Audited all isolated snapshot fixture dependency lists:
  - `verification/t01/independent-final-review.ts`
  - `tests/browser-test-cli.test.ts`
  - `tests/browser-test-verify-cli.test.ts`
  - `tests/browser-test-v02-fixture.ts`
- Added a repository guard test (`tests/browser-test-input-identity.test.ts`, "dependency guard covers runtime imports and every isolated snapshot fixture list") that parses each fixture's `SCRIPT_FILES` list and compares it with the transitive local-import closure of the runner/verifier/reporter/durations entry points plus `browser-tests-serial-groups.json`. It also copies the independent snapshot into a temporary fixture and runs a real `browser-tests.ts --mode serial --dry-run` to prove the snapshot loads standalone.

### Result

`node verification/t01/independent-final-review.ts` run directly on the repository (no sandbox workaround, no lowered coverage):

```
[summary] passed=57 failed=0 total=57 elapsed=35.6s
EXIT=0
```

All original CLI, verifier, fault-matrix, N01, and support isolation checks remain present.

## P0-3: Source-input identity for runtime dependencies

### Audit result

Runtime/report/resource/verify/rerun dependencies of the browser test tooling are:

- `scripts/browser-tests.ts` imports `browser-tests-core.ts`, `browser-test-report-shared.ts`, and `test-resource-registry.ts`.
- `scripts/browser-tests-core.ts`, `browser-test-reporter.ts`, `browser-test-verify.ts`, and `rerun-browser-failures.ts` import `browser-test-report-shared.ts`; rerun also imports `browser-tests-core.ts`.
- `tests/support.ts` imports `scripts/test-resource-registry.ts`.
- Runtime file-path dependencies are `scripts/browser-tests-durations.ts` (reporter path) and `scripts/browser-tests-serial-groups.json` (serial group config).
- The rerun driver (`scripts/rerun-browser-failures.ts`) affects rerun behavior and is its own runtime entry point.

Previously `captureSourceInputs()` hashed only `tests/support.ts`, files matching `scripts/browser-test*.ts` / `tests/browser-test*.ts`, and the five source directories. It therefore omitted `scripts/test-resource-registry.ts`, `scripts/rerun-browser-failures.ts`, and `scripts/browser-tests-serial-groups.json`.

### Design

- `SOURCE_INPUT_FORMAT_VERSION = 2` is now included in the digest (`format:2`) and returned on `SourceInputs.formatVersion`.
- `captureSourceInputs()` keeps the existing directory and filename-prefix coverage, then computes the transitive closure of local relative imports from:
  - every matched `scripts/browser-test*.ts` and `tests/browser-test*.ts` file,
  - `tests/support.ts`,
  - exported runtime roots (`browser-tests.ts`, `browser-test-verify.ts`, `browser-test-reporter.ts`, `browser-tests-durations.ts`, `rerun-browser-failures.ts`).
- Local dependencies under already-hashed source directories are not duplicated in `files`; other resolved dependencies (for example `scripts/test-resource-registry.ts`, `scripts/input-helper.ts`) are hashed individually.
- `SOURCE_INPUT_CONFIG_FILES` adds `scripts/browser-tests-serial-groups.json` when present.
- There is no manual file list for helpers: a new local import is discovered and hashed automatically.
- New exports: `extractLocalModuleSpecifiers`, `collectLocalScriptDependencies`, `SOURCE_INPUT_FORMAT_VERSION`, `SOURCE_INPUT_CONFIG_FILES`, `SOURCE_INPUT_SCRIPT_ROOTS`.
- Existing behavior is preserved for unrelated files (`scripts/unrelated.ts`, scratch/backup files, report/run/log artifacts remain excluded).

### Old manifest compatibility and stale-baseline rejection

- Existing manifest/report schema versions and legacy schemaVersion 1 manifests (including no `selection`) remain readable; a legacy schemaVersion 1 baseline with current source inputs still passes `validateBaseline` in the new test.
- `validateBaseline` now compares source-input identity in addition to `productDigest`:
  - `baseline_source_inputs_missing` when the baseline has no `environment.sourceInputs`,
  - `baseline_source_inputs_mismatch` when format version or digest differs (or per-file hash mismatch),
  - `baseline_source_inputs_missing_dependency` when any current input file is absent from the baseline identity (for example `scripts/test-resource-registry.ts`).
- A real legacy baseline also fails via the existing product-digest/environment checks. Even if its `productDigest` strings are forged to match current, the missing dependency file still rejects it as a same-input formal baseline.
- Observed repo identity: current digest `271aa57b24050703734bec6f83d645e28e89789c065cc58189e7188ed904b02e`, which differs from the earlier V02 raw run digest `d3f9c392352d57ac1dba0c7a139b7552559d093349417444a4791af5c587f020`; that older run cannot be used as a same-input formal baseline for current code.

## Verification

| Command | Result |
| --- | --- |
| `node verification/t01/independent-final-review.ts` | exit 0, 57 passed, 0 failed |
| `node --test --test-concurrency=1 tests/browser-test-input-identity.test.ts` | 5 passed, 0 failed |
| `node --test --test-concurrency=1 tests/browser-test-runner.test.ts` | 25 passed, 0 failed |
| `node --test --test-concurrency=1 tests/browser-test-cli.test.ts tests/browser-test-verify-cli.test.ts tests/browser-test-v02-selection.test.ts tests/browser-test-v02-faults.test.ts` | 25 passed, 0 failed |
| `node --test --test-concurrency=1 tests/browser-test-input-identity.test.ts tests/browser-test-runner.test.ts tests/browser-test-rerun.test.ts` | 43 passed, 1 failed unrelated |

New test coverage includes:

- modifying `scripts/test-resource-registry.ts` changes the digest;
- adding a new local imported helper is discovered automatically and changes the digest;
- changing `browser-tests-serial-groups.json` changes the digest;
- unchanged inputs are stable;
- report/run/log/temporary writes and unrelated scratch/backup files do not change the digest;
- legacy input identity missing current dependencies cannot be a current same-input formal baseline, including when product digest strings are forged;
- legacy schemaVersion 1 manifest compatibility remains;
- runtime import closure and all isolated snapshot fixture lists are complete;
- the independent snapshot loads and runs standalone.

## Residual risks / shared conflicts

- One unrelated existing test failed while another agent was concurrently editing the rerun area: `tests/browser-test-rerun.test.ts` "V01 real raw run selects only approval-position.spec.ts and leaves raw evidence untouched" expects `reportSource === 'canonical'` but observes `'manifest'` (`scripts/rerun-browser-failures.ts` resolveReportPath prioritizes an existing manifest path inside the run dir). The test line number shifted between runs, confirming concurrent edits outside this task's ownership. This does not involve the changed identity helpers.
- `captureSourceInputs` scans local relative imports with a lightweight source-text matcher (line-anchored static imports plus dynamic/require patterns); unusual generated code that embeds import-like text could theoretically be treated as a dependency, but unresolvable targets are skipped for capture and reported only by `collectLocalScriptDependencies`.
- Identity comparison in the independent verifier still relies on `productDigest`; the explicit source-input dependency check was added to the shared baseline preflight (`validateBaseline`). Old V01/V02 manifests remain readable, but their older digests make them ineligible as same-input formal baselines.
