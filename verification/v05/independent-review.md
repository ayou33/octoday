# V05 Independent Acceptance Review

Date: 2027-01-02

Reviewer scope: read-only independent verification of V05 engineering and evidence. No implementation, test, or documentation files were modified by this review except this report. This review did not run the full build, full test, or browser suite; the final full fallback evidence was inspected from `verification/v05/raw/final-full-fallback-2/`. Targeted Node tests (`tests/browser-smoke.test.ts`, `tests/ci-workflow.test.ts`, `tests/smoke-artifact.test.ts`, `tests/smoke-observation.test.ts`) passed 52/52 initially; after the follow-up artifact fix, `tests/smoke-artifact.test.ts` passed 23/23 and `tests/ci-workflow.test.ts` passed 7/7. The final targeted log (`verification/v05/raw/v05-targeted-final.log`) records 57/57 passed, and independent isolated fixture checks were run in temporary directories that were removed afterward.

## Final Verdict

**ACCEPTED FOR ENGINEERING. Full final acceptance/rollout remains pending real GitHub Actions observation (0/20 valid first-attempt CI samples; commit/push authorization required).**

All V05 engineering requirements reviewed here pass independent inspection and fixture checks. Both previously blocking findings are fixed and re-verified: the artifact skip/todo and cleanup-failed false-pass behavior is corrected, and the stale V05 documentation lines are updated and consistent. Final integrated full-fallback evidence (`final-full-fallback-2`) confirms build, style, full Node regression, formal serial browser acceptance, workspace coverage audit, and cleanup passed on the current integrated input.

## Re-review after fixes (2027-01-02)

### B1 (artifact false pass) — RESOLVED

`scripts/prepare-smoke-artifact.ts` now marks `case` outcomes `skip`, `todo`, `cancelled`, `timeout`, `fail`, and unknown non-pass outcomes as report failures (lines ~994-1002), and passes `cleanupFailed` into `computeTestStatus` (lines ~1647-1690).

Independent re-run of the earlier reproducer (passed/complete manifest with a `case outcome=skip` or `todo` and successful file/run completion markers):

- skip/todo: exit `1`, `artifactStatus: "incomplete"`, `testStatus: "failed"`, `errors` includes the manifest-passed/report-failure mismatch.
- cleanup failed with passed manifest/report: exit `0`, `artifactStatus: "complete"`, `testStatus: "failed"`, `cleanup.ok: false` (artifact remains complete for a failed run, but no false `passed`).
- passing control: exit `0`, `artifactStatus: "complete"`, `testStatus: "passed"`.

`node --test tests/smoke-artifact.test.ts` passed 23/23, including the new regression `does not mark skipped/todo or cleanup-failed smoke evidence as passed`.

### B2 (stale V05 documentation) — RESOLVED

- `docs/system-optimization/verification-efficiency.md` now records V05 engineering implemented locally and real CI observation/promotion pending in the status overview, V04/V05 sections, and `### V05 — CI observation and rollout`; the earlier “V05 has not started”/“remains unstarted” lines no longer appear.
- `verification/v05/ci-workflow.md` now shows the integrated smoke test passing (`tests 7, pass 7, skipped 0`), removes the stale pending/skipped statements, and cites the passing final targeted workflow log.
- `verification/v05/smoke-selection.md` now records integrated package/workflow/artifact/observation tooling and pending real CI. Local `v05-docs-final.log` records 11/11 docs + workflow tests passing.

## Final Integrated Full-Fallback Evidence

Verified from `verification/v05/raw/final-full-fallback-2/report.json`, `report.txt`, logs, and `browser-run/manifest.json`:

- Report fields: `status: "full_pass"`, `success: true`, `exitCode: 0`, `scope: "full_fallback"`, `formalComplete: true`, `fullFallback: true`, `incomplete: false`, `stale: false` (all identity checks equal), `coverageGap.unresolved: false`, `remainingFormal: []`, `skippedScope: []`, `cleanup.removed: true`, duration `1,192,674 ms` (~1192.7 s).
- Build: typecheck (`tsc --noEmit`) and bundle (`vite build`) both passed, exit 0. Style check passed exit 0; i18n check passed via Node/browser evidence.
- Node evidence: valid and complete, 136 expected / 136 executed files, 957 tests passed (957 passed, 0 failed, 0 skipped, 0 todo, 0 cancelled, 0 timed out), command exit 0. Note: `verification/v05/README.md` line 37 says “132 files”; the authoritative report/evidence records **136 files** and should be corrected to 136.
- Browser evidence: formal serial run `verify-myei3w5l-58a8a1e6`, 53 files / 123 cases (123/123 passed), manifest `qualification: "formal"`, `formalEquivalence: true`, `qualified: true`, verify ran/passed exit 0, cleanup ok. The verifier log carries the expected no-baseline structural diagnostic warning (not a formal-equivalence comparison claim). Report Browser evidence `valid: true`, `complete: true`, `formal: true`, `selectedStrict: false`.
- Workspace coverage audit: required/performed/available, reused plan binding, no unclassified/deleted tests, no formal blockers.
- Identity: initial/after-build/final inputs digest `b2c31195…`, source digest `d7aa05f3…`, dist `d2bb04f6…` all unchanged.
- Final targeted tests: 57/57 passed (`raw/v05-targeted-final.log`); docs/workflow tests 11/11 (`raw/v05-docs-final.log`).

Minor non-blocking evidence correction: the final report/evidence records 136 Node test files, while `verification/v05/README.md` and the coordinator summary mention 132; update the README count for accuracy.

## Verified items

### Workflow (`.github/workflows/engine-matrix.yml`)

- Preserved `regression` on Windows/macOS/Ubuntu with checkout (credentials not persisted), Node 24, pinned pnpm, frozen install, `pnpm build`, and full `pnpm test`; `fail-fast: false`, timeout, no `continue-on-error`.
- Added real `style` matrix on all three OS runs and `pnpm style:check` with no failure swallowing. `scripts/check-styles.ts` exits non-zero when debt exceeds baseline/hard gates; current local check passed (`exit 0`).
- `browser-smoke` is `ubuntu-latest` only, builds before smoke, uses the fixed serial smoke command, has no `needs`, and has job-level `continue-on-error: true`; the smoke test step itself has no `continue-on-error` or `if`, so its real non-zero exit remains visible. Regression and style failures can still fail the workflow; smoke failure does not fail the workflow by design.
- Prepare and upload steps have `if: always()`. Artifact name is `browser-smoke-${run_id}-${run_attempt}`, path is `smoke-artifact`, retention 7 days, `if-no-files-found: warn`; prepare is `continue-on-error: true` so upload is still attempted.
- Only read permissions (`contents: read`), no `secrets`, no `GITHUB_TOKEN`, no `pull_request_target`, no write permissions, only checkout/setup-node/upload-artifact actions. No branch-protection or required-check configuration change is present in the repository; external GitHub settings were not inspectable.
- Workflow tests use a custom YAML subset parser, not full YAML schema validation or actionlint. `ci-workflow.md` states this limitation, and no report claims real CI/Linux validation. Real GitHub Actions execution is pending.

### Fixed smoke selection and wrapper

- `scripts/browser-smoke-files.json` is a single fixed manifest with 3 real files (`management-access.spec.ts`, `run-delivery.spec.ts`, `task-creation-ux.spec.ts`; 8 cases), within the 3-5 bound.
- `scripts/browser-smoke.ts` validates schema, count, duplicates, normalized repository-relative paths, traversal, missing/discovered inventory, and rejects invalid/empty/missing/malformed selections before spawning.
- No file-list/config/mode override; `--list`/`--dry-run`/`--out`/`--help` only. `--formal` and other override options are rejected with exit `2`.
- Dry-run plan confirmed `mode: serial`, `selection.source: smoke`, `selection.fullSuite: false`, `acceptanceQualification: selected-strict`, `acceptanceStrict: true`, `acceptanceFormal: false`. Manifests record `qualified: false`, `formalEquivalence: false`, `source: smoke`. Official verify `--formal` upgrade with a baseline was rejected.

### Artifact helper and real sample

- Allowlist behavior was confirmed independently: sensitive/raw fixture files (shard stdout/stderr logs, profile, `.env`, notes, env dump, token fields, case/verify token strings) did not appear in the artifact; only manifest/report/verify/summary files were written, with paths normalized and secrets redacted or omitted.
- Missing report, truncated/crash report, and failed report produced diagnostic summaries with `failed` or `incomplete` status and non-zero exit; missing run produced an incomplete summary with non-zero exit. Missing/non-empty/linked artifact directories and traversal/escape/junction cases are covered by 23 targeted artifact tests; file-symlink subtests are skipped on this Windows host where creation returns EPERM, while directory junction rejection ran. Skipped/todo and cleanup-failed false-pass reproducers are fixed as re-verified above.
- Real sample `verification/v05/raw/smoke-artifact-1` is safe: only `manifest.json`, `reports/shard-0.jsonl`, `reports/shard-0.durations.jsonl`, `verify.log`, `summary.json`, `summary.md`; no raw logs/profiles/env; grep found no local user/home/workspace path or credential markers, only normalized placeholders such as `<workspace>`/`<run>`. Summary is `artifactStatus: complete`, `testStatus: passed`, qualification `selected-strict`, cleanup ok, verify passed.

### Observation helper

Independent CLI fixtures confirmed:

- 20 valid first attempts across 2 commits -> `recommendation: promote`; 19 -> `hold` (`minimumSamples: false`); 20 on one commit -> `hold` (`multipleCommits: false`).
- First-attempt failure remains a failure even when attempt 2 passes; retries tracked separately and cannot replace first attempts.
- Duplicate `(workflowRunId, runAttempt, smokeConfigVersion)` rejected with exit 1; same run/attempt under another config version is distinct.
- Cleanup `failed`/`unknown`, missing/incomplete artifacts, and unexplained failures block promotion; classified test/infrastructure failures are reported separately.
- Local records are excluded and counted; version selection defaults to the latest natural version; `--config` isolates one version.
- Over-90s test duration is reported as budget data but is not a hard promotion gate (documented behavior; the local evidence only claims the 90s smoke budget separately).

### Local evidence and backup

- `smoke-local-1/2/3` manifests all: 3 files, 8/8 passed, `status: passed`, `complete: true`, `verify.passed: true`, cleanup records all ok, `selection.source: smoke`, `qualified: false`, `formalEquivalence: false`. Manifest `wallMs`: 62,469.215 / 59,885.162 / 61,655.069 ms; median 61.66 s, under the 90 s test-step budget. Wrapper logs show selected-strict non-formal results. These are local Windows runs, not Linux CI samples.
- Rejected 4-file trial is preserved under `verification/v05/raw/smoke-trial-4files/` with 12/12 passed but `wallMs` 94,271.956 ms (>90 s).
- Backup `C:/Users/ayooo/AppData/Local/Temp/octoday-v05-backup` is present and intact: 1,392 checksummed files, 1,385 still match exactly; the 7 changed after backup are `AGENTS.md`, `docs/development.md`, `docs/development.zh-CN.md`, `docs/system-optimization/README.md`, `docs/system-optimization/verification-efficiency.md`, `package.json`, `scripts/verification-map.json` (all V05-related). New files not in the backup are V05 workflow/script/test/evidence files. No non-V05 implementation/test file changed after the backup snapshot.

### T01 historical correction

`docs/development.md` and `docs/development.zh-CN.md` correctly clarify that T01’s two-shard attempt was not adopted at that time, V03 later qualified the local 2-shard duration comparison (3/3 alternating formal pairs, ~39.98% median saving) for explicit comparison only, formal complete acceptance remains serial, and CI has no parallel qualification.

### Residual acceptance limits

- Real GitHub Actions observation is **0/20** valid first-attempt samples; promotion is not eligible and real Linux runner/Chrome availability and timings are unverified.
- Workflow YAML validation is limited to the repository’s custom structural parser; no actionlint/schema validation or actual CI execution was performed.
- Local timing evidence is Windows-only and does not qualify CI parallel execution.
