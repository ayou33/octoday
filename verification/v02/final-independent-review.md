# Final Independent Review — V01.1/V02 Integrated Main (Agent E)

Date: 2026-12-31 (UTC)
Scope: Read-only review of the integrated working tree in `Z:/Workspace/git@hub/front-day`, using the pre-integration baseline `C:/Users/ayooo/AppData/Local/Temp/octoday-v011-v02-base` and the pre-integration main backup `C:/Users/ayooo/AppData/Local/Temp/octoday-main-backup-20261231-2202` as references, plus the final integrated-main command logs in `verification/v02/raw/final-commands/`.
Method: static code and evidence inspection plus read-only file/hash comparison. No full suites, builds, browser commands, or implementation edits were run. The only file written is this report.

## Verdict (final)

**ACCEPTED.** No blocking code or evidence defect was found in the integrated P0-1, P0-2, P0-3, V02 selection/qualification, rerun, H1-H4, path-safety, redaction, or integration work. Final integrated-main acceptance evidence is present and green:

- `pnpm build`: exit 0; 121 dist files, 7,367,192 bytes; dist SHA-256 `d2bb04f670b55fecad918998cc87e47690470877be5bf293d9ca3a8f72d8b5cb`; log `verification/v02/raw/final-commands/build.log`.
- `pnpm style:check`: exit 0, all baseline counts unchanged (`style-check.log`).
- Targeted V01.1/V02/docs tests: 148/148 passed, 0 fail/skip/todo/cancel, 66.3 s (`targeted-tests.log`).
- `node verification/t01/independent-final-review.ts` on main: 57/57 passed, 0 failed, 27.0 s, exit 0; snapshot SHA-256 `9abff0605b13ed65c98899eea941ca316e0820dc7452e3bbaf5810b9acdbf6d0` (`t01-independent-final-review.log`).
- `pnpm test`: 129 files (118 `tests/*.test.ts` + 11 `verification/collaboration/*.test.ts`), 776/776 passed, 0 fail/skip/todo/cancel, 245.1 s, exit 0 (`pnpm-test.log`).
- Final formal serial browser run `20261231T144100Z-6ff666aa`: 53 files / 123 cases, 123 passed, 0 fail/skip/todo/cancel/timeout, 774.6 s, exit 0, `complete=true`, selection `source=full/fullSuite=true`, `acceptance.qualification=formal`, `strict=true`, `qualified=true`, `formalEquivalence=true`, cleanup ok, independent verifier `ok=true`/`runFormalEligible=true`; `verification/v02/raw/final-browser-serial-2/run/manifest.json` and `verify.json`.
- Input freeze: source digest `831c9c8f62508510dc65f09cdd4a117f2ffcef79fdb9b7361c6cceebc3802ead` and dist digest `d2bb04f6…b5cb` in `inputs.before.json` and `inputs.after.json` are identical (source directories and file maps also identical).
- Historical reruns: V01 approval run `rerun-20261231t145630z-ec935fe6` passed selected-strict (2/2 cases, `qualified=false`, verifier `runFormalEligible=false`) and V02 attention run `rerun-20261231t145740z-d6ec43b8` passed 3/3 selected-strict (`qualified=false`, verifier `runFormalEligible=false`); original manifest/report artifacts remain byte-identical per recorded pre/post hash checks.
- Docs/status: `verification/v02/README.md` records final delivery and acceptance; `docs/system-optimization/verification-efficiency.md` is `Status: Partially implemented`; `docs/development.md`, `docs/development.zh-CN.md`, `AGENTS.md`, and the V01/V02 review records are updated.

Residual items below are non-blocking limits, not acceptance blockers. This report accepts the code and evidence; it does not establish V03 parallel equivalence, which was explicitly out of scope.

## Requirement findings

### P0-1 attention scroll reflow root fix

- `src/components/Select.tsx:66-172` derives legacy `option`/`optgroup`/fragment children synchronously on first render (`readReactItems`) and initializes `domItems`/`uncontrolled` from the same first-render items, while the hidden native select mirror remains authoritative for helper-component children and post-mount updates (`:185-199`). Disabled inheritance, option text whitespace collapse, and option value semantics are handled.
- `src/styles/layout.css:914` reserves a stable count box (`.history-count { min-width: 8em; text-align: right; ... }`).
- Masking is gone from integrated code: no `overflow-anchor` rule remains in `src/`, and `src/App.tsx:244` no longer emits `data-inbox` (`src/App.tsx` matches HEAD). The backup's masking workaround (`data-inbox` attribute plus `.workspace-scroll[data-inbox] { overflow-anchor: none; }`) was deliberately replaced by the root fix.
- `tests/browser/attention-preparation.spec.ts:52` / `:68` keeps the original `Math.abs(await scroll() - top) < 2` assertion unchanged; new assertions verify restore-time toolbar height and multi-viewport/filter/loading/live-count/clamp behavior. No assertion was relaxed or removed. The final browser run passed all three attention-preparation cases, including the previously failing restore test.

### P0-2 T01 script dependency closure and original command evidence

- `verification/t01/independent-final-review.ts:23-32` adds `test-resource-registry.ts` to `SCRIPT_FILES`; `:259-290` adds a fail-fast dependency-completeness guard over every snapshotted script's local relative imports/exports/requires. Other than those additions, the existing 57 checks are unchanged from HEAD.
- `tests/browser-test-input-identity.test.ts:390-455` guards the runtime import closure and every isolated snapshot fixture list (`verification/t01/independent-final-review.ts`, `tests/browser-test-cli.test.ts`, `tests/browser-test-verify-cli.test.ts`, `tests/browser-test-v02-fixture.ts`), and loads the independent snapshot standalone via `browser-tests.ts --mode serial --dry-run`.
- Final direct command evidence: `node verification/t01/independent-final-review.ts` on integrated main passed 57/57 (`passed=57 failed=0 total=57 elapsed=27.0s`, exit 0), logged in `verification/v02/raw/final-commands/t01-independent-final-review.log`, including dependency closure, CLI, verifier, fault matrix, and N01 isolation checks.

### P0-3 source-input identity and legacy baseline behavior

- `scripts/browser-tests-core.ts:954-1113` sets `SOURCE_INPUT_FORMAT_VERSION = 2`, includes `format:2` in the digest, hashes `browser-test*` files, `tests/support.ts`, `scripts/browser-tests-serial-groups.json`, and the transitive local-import closure from runtime roots (including `scripts/rerun-browser-failures.ts` and `scripts/test-resource-registry.ts`). New helper imports are discovered automatically.
- `validateBaseline` (`scripts/browser-tests-core.ts:1983-1999,2077-2136`) rejects baseline schema > supported, requires a selection for schemaVersion 2, rejects malformed/null selection, rejects selected baselines, and rejects a baseline whose `environment.sourceInputs` is absent, has an older format, differs in digest, or lacks current input files (including when `productDigest` is forged). Legacy schemaVersion 1 manifests without `selection` remain readable when their source inputs are current.
- `tests/browser-test-input-identity.test.ts:215-388` covers dependency digest changes, new-import discovery, config input, stability, artifact exclusion, legacy schema-1 compatibility, and rejection of legacy/missing-dependency baselines with forged product digests. Final source digest before/after the browser run matches.

### V02 selection and qualification isolation

- `scripts/browser-test-report-shared.ts:6` introduces `BROWSER_TEST_MANIFEST_SCHEMA_VERSION = 2`; new manifests record schema 2 (`scripts/browser-tests-core.ts:1338`). `parseSelectionRecord` (`:186-378`) treats a missing field as legacy absence (`undefined` only) and rejects explicit `selection: null` as `selection_invalid` (`:190-191`), validates every field/digest/count/coverage/origin/requested-file relation, and cross-checks `manifest.files`.
- Runner (`scripts/browser-tests.ts:390-407,629-669,913-966`) forces selected runs (including explicit all-files) to `qualification='selected-strict'`, `strict=true`, `qualified=false`, `formalEquivalence=false`, records a strict non-formal note, and prints qualification/strictness in terminal output and dry-run JSON. Diagnostic mode preserves diagnostic semantics; strict selected failures/skips/todos fail through the same inspection issues.
- Verifier (`scripts/browser-test-verify.ts:407-420,595-651,659-671,724-739`) requires selection for schemaVersion 2, rejects null/malformed selection, treats any non-`full` or malformed selection as non-formal, rejects selected baselines and explicit `--formal` with selected runs, treats selected non-diagnostic skip/todo as errors (`:1267-1276`), and exposes `runQualification`/`runStrict`.
- Core baseline preflight (`scripts/browser-tests-core.ts:1987-2000`) and the rerun driver (`scripts/rerun-browser-failures.ts:1050-1062`) also enforce schema-2 presence and selection validity. Legacy schema 1 manifests without selection remain accepted.
- Coverage exists in `tests/browser-test-v02-selection.test.ts` (full/selected/all-files/CLI rejections/malformed cases including `missing-selection`, `null-selection`, digest/fullSuite/manifest-files mismatch, legacy compatibility, forged acceptance, dry-run, qualification assertions) and `tests/browser-test-v02-faults.test.ts` (strict selected failure/skip/todo/cancel/timeout/crash/cleanup, diagnostic preservation); all passed in final `pnpm test` and targeted tests.

### Rerun consistency and safety

- `scripts/rerun-browser-failures.ts` accepts manifest schema 1 and 2 (`:203`), always parses selection through the shared strict parser (`:1050`), refuses schemaVersion 2 without selection (`:1054-1062`), rejects null/malformed selection, checks manifest files vs selection, duplicate/unknown/deleted scope, `fileHashes` for unknown files, shard assignments outside `manifest.files`, duplicate shard indexes, and records unsafe paths from manifest files, shard files, selection, report issues/lifecycle/state, and diagnostics lists (`:1019-1044,1111-1145,1216-1327,1493-1509`) — all forcing `safe=false` / exit 3 without launching the runner.
- Report paths are contained lexically and by canonical path inside the validated run directory before any stat/read (`:249-294`), with canonical `reports/shard-N.jsonl` fallback; report size is capped. Commands embedded in manifests/reports are never executed; the runner is invoked with `spawnSync(..., { shell: false })` and a code-built argument array (`:1689-1706,1889-1895`). `--out` must not be/overlap the original run directory and must be empty (`:1657-1683`). Original artifacts are not written.
- The previous review's non-blocking `filesFailed` path-validation finding is fixed (`readFailedFileList` accepts `unsafePaths`/`where` at `:486-521`, used at `:959` and `:1290-1310`).
- Final historical reruns confirm end-to-end behavior: V01 `verification/v01/raw/browser-serial/run` selected only `tests/browser/approval-position.spec.ts` and passed under `selected-strict` with `source=rerun`, `sourceRunId` set, `qualified=false`, `formalEquivalence=false`, and verifier `runFormalEligible=false`; V02 failed run selected only `tests/browser/attention-preparation.spec.ts` and passed all 3 cases under the same non-formal selected-strict semantics. Both logs are in `verification/v02/raw/final-commands/rerun-v01*.log` and `rerun-v02-attention*.log`; outputs are under `verification/v02/raw/rerun-v01` and `verification/v02/raw/rerun-v02-attention`, and the original four manifest/report files remained byte-identical.

### H1-H4 cleanup, path safety, and redaction

- `tests/support.ts` implements H1 early harness registration and setup-failure cleanup (`:317-356`), H2 owned-directory validation and ownership records (`:134-164,235-315`), once-only exit/SIGINT/SIGTERM cleanup that only kills tracked `serve()` children and never scans (`:190-223`), and H3 failure-isolated cleanup chain with bounded browser/app stop and repeatable `serve().stop()` (`:47-118,358-411,413-516,531-573`). Other-agent `selectMenu`/`chooseSelectOption`/`selectedOptionValue` helpers are preserved (`:590-620`).
- `scripts/test-resource-registry.ts:38-69` walks every existing path component from the real temp root, rejects symlinks/junctions, and requires each component's real path to remain inside the temp root; the previous B2 symlink-parent escape is fixed and covered by `tests/test-resource-registry.test.ts:70`.
- `scripts/browser-tests.ts:55-81` reads a bounded last 128 KiB, redacts before truncating to the final 4096 chars, and closes the fd; the previous B3 boundary leak is fixed and covered by the 5000-char bearer fixture in `tests/browser-test-v02-faults.test.ts:354-383`.
- `scripts/browser-test-reporter.ts` separates observed Node facts from classification, reports missing summaries/run-level summary as incomplete, bounds/redacts log and diagnostic capture before truncation, and records `run_complete.state` facts; tests are in `tests/browser-test-h4-diagnostics.test.ts`.

### P0-4 integration preserving other-agent changes

- Comparing every file in the pre-integration backup (`octoday-main-backup-20261231-2202/files`, 268 files) with main: 260 are byte-identical and 8 differ, each explained by required work:
  - `docs/system-optimization/README.md`, `docs/system-optimization/verification-efficiency.md`: V01.1/V02 status paragraphs updated.
  - `src/App.tsx`, `src/styles/layout.css`: data-inbox masking attribute/rule removed and stable count box added (P0-1).
  - `src/components/Select.tsx`: first-render legacy children derivation added on top of the other-agent Select component.
  - `src/styles/run.css`: U1 `container-type`/container-query rule on top of other-agent run-view styles (plus whole-file EOL normalization; see non-blocking).
  - `tests/browser/experiences.spec.ts`: T1 animation wait added on top of the other-agent Select migration.
  - `tests/support.ts`: H1-H3 added on top of the other-agent select helpers.
- No backup file is missing from main. Other-agent product changes (BrandLogo assets/component, UI Select migration, run view/recent facts, other specs) remain in main unchanged relative to the backup.
- Main files changed relative to the base snapshot are the integration of those other-agent changes plus our V02/P0 files; no unrelated product source files outside the documented integration set were touched.

### C/D interaction review

- D's `AcceptanceQualification` (`formal` / `selected-strict` / `diagnostic`) and `strict` fields are consistent across runner, verifier, and shared helpers. `scripts/browser-test-verify.ts` resolves non-formal selection to `selected-strict` and keeps diagnostic distinct; `scripts/browser-tests.ts` emits matching dry-run, manifest, and terminal expression.
- E's rerun driver works with both schema 1 and D's schema-2/qualification manifests and invokes the single existing runner with `--selection-origin rerun --source-run`; the new run is selected-strict/non-formal. Verifier and preflight reject rerun manifests as baselines.
- No duplicate executor or reverse dependency was introduced; `scripts/browser-test-report-shared.ts` remains the shared contract.
- Stale wording (non-blocking): `verification/v02/v02-rerun.md` and the rerun help text (`scripts/rerun-browser-failures.ts:116`) still call the rerun "diagnostic/partial", while the actual runner output records strict `selected-strict` (`strict=true`) semantics. The manifest/output and final V02 README are correct.

### `run-regression-tests.ts` sweep safety

- `scripts/run-regression-tests.ts:42-50` uses `process.kill(pid, 0)`; `EPERM` is treated as alive, invalid/non-positive/non-integer PIDs are treated as alive, and only `ESRCH`/other failures are treated as dead.
- `sweepRegressionResources` (`:91-143`) reads only the wrapper-owned `octoday-regression-*` registry, groups by `(runId, shardId)`, and skips the entire group if any owner PID in it is alive. Only groups with all dead owners are passed to the shared `sweepResourceRecords`, which enforces exact run/shard ownership, absolute temp-root containment, per-component symlink/junction rejection, and existence checks before `rmSync`.
- Invalid records are reported and left in place; any residual records keep the registry directory. No process/temp scanning or PID-based killing occurs. PID reuse can only cause a conservative leak (live PID reuse -> skipped), never deletion of a live owner's path.
- `tests/run-regression-tests.test.ts` covers native discovery/output/exit preservation, an abrupt `SIGKILL` test file whose harness dir is swept, a dead owner removed, a live owner preserved with residual record/registry, and invalid-record reporting.
- Claim verified as implemented; final `pnpm test` used this wrapper (776/776 passed). Remaining limits are the documented ones (wrapper hard death, detached grandchildren, PID reuse leaks, unrecorded paths).

### Docs, commands, and tests

- `package.json` adds `test:browser:selected` and `test:browser:rerun` and changes only `test` to `node scripts/run-regression-tests.ts` while preserving the two native targets. `docs/development.md`, `docs/development.zh-CN.md`, and `AGENTS.md` document the new commands and non-formal/rerun semantics; `docs/system-optimization/README.md` and `verification-efficiency.md` (`Status: Partially implemented`) are updated; `verification/v02/README.md` records final acceptance results and residual limits.
- No test weakening found in owned tests: original attention scroll assertion, approval-position assertions, experiences alignment assertions, todos expansion assertions, and all original T01 checks are retained; new checks are added. New browser tests use observable waits/route gating, not sleeps; timers in fault/H4 fixtures simulate timeout/cancel only. `tests/browser-test-runner.test.ts` schema expectation updated 1 -> 2; isolated fixture lists add `test-resource-registry.ts`.

## Residual non-blocking limits

1. **Line ending / diff hygiene:** `src/styles/run.css` is normalized from HEAD's mixed CRLF/LF to LF, producing a whole-file diff for the U1 CSS change. `git diff --check` exits 2 only for mixed-CRLF added lines in `src/styles/layout.css` (115) and `src/styles/views.css` (12) from parallel UI work; `verification/v02/raw/final-commands/diff-check.log` records this and the lines were deliberately not normalized. Behaviorally harmless, but unrelated formatting noise remains.
2. **Legacy manifest compatibility:** schema-1 manifests without selection remain readable by requirement; a schema-2 manifest relabeled schema-1 with selection stripped is a tampering edge outside verifier trust. New schema-2 data cannot silently drop/null selection.
3. **Forged diagnostic marker:** verifier `diagnosticAcceptance` (`scripts/browser-test-verify.ts:1269-1270`) trusts manifest-declared `acceptance.mode/qualification=diagnostic`, so a forged selected manifest can downgrade selected skip/todo to warnings in a no-baseline check; formal eligibility remains blocked by selection checks and explicit `--formal` fails.
4. **Core preflight qualification check:** `validateBaseline` does not inspect `acceptance.qualification` diagnostic/selected-strict if formal markers and a full selection are forged; the verifier rejects such baselines via `assessBaselineManifest`. Partial/malformed selections are rejected by both.
5. **Select edge case:** uncontrolled initialization picks `values[0]` even if the first option is disabled, whereas the native select would select the first non-disabled option. No current uncontrolled Select with a disabled first option was found; helper-component options still mirror post-mount, and counts beyond the 8em reserve could still wrap at boundary widths.
6. **Rerun wording:** rerun help text / `v02-rerun.md` still say "diagnostic/partial rerun" while actual qualification is strict `selected-strict`.
7. **H1-H3 documented limits:** abrupt native death cannot run JS hooks (outer registry sweep covers recorded paths), bounded close/stop may leave an underlying hung operation after reporting, grandchildren/Playwright profiles are not tracked, direct `serve`/`harness` call sites outside `browserHarness` still sequence cleanup manually, and the native regression wrapper covers recorded temp directories only (POSIX orphan child processes after abrupt parent death need owner-PID tracking as noted in the V02 README).
8. **Scope limits:** V03 (parallel qualification), V04 (affected-check map), and V05 (CI rollout) were not implemented; X1/X2/X3 remain open inputs. Formal policy remains serial, and the final serial baseline does not establish parallel equivalence.

## Read-only checks performed

- Compared 268 pre-integration backup files with main (260 identical, 8 explained above).
- Compared base snapshot files with main to identify other-agent vs V02 changes.
- Inspected all changed/new scripts, tests, product files, docs, and verification records listed above.
- Verified `inputs.before.json` and `inputs.after.json` source/dist digests match each other and the final browser manifest/verify result; verified the final command log summaries (`build`, `style:check`, targeted 148, T01 57, `pnpm test` 776, browser 123, reruns) and `diff-check.log` only reports mixed-CRLF added lines in `layout.css`/`views.css`.
- No tests, builds, browser commands, or mutating project commands were executed during this review.
