# V05.1 Independent Acceptance Review

Date: 2027-01-03

Reviewer scope: read-only independent verification of the V05.1 fixes and final integrated acceptance evidence. This review modified no source, test, documentation, workflow, configuration, evidence, or other report files; the only file created is this report. No remote calls, GitHub setting changes, commits, or pushes were made. Local checks used isolated temporary fixtures that were removed afterward.

## Final Verdict

**ACCEPTED FOR ENGINEERING. V01–V05 engineering closure is supported with no blocking findings.** Real GitHub Actions execution and promotion of the smoke job remain separate and pending: remote observation is still **0/20 valid first-attempt CI samples**, and the style job remains observation-only until a real three-platform baseline and a separate promotion decision exist.

## Independent Checks Performed

- Fresh targeted run on the current working tree: `node --test tests/smoke-observation.test.ts tests/smoke-artifact.test.ts tests/ci-browser-preflight.test.ts tests/ci-workflow.test.ts` — **98/98 passed** (observation 24, artifact 50, preflight 14, workflow 10), with the documented conditional Windows file-symlink diagnostic skipped.
- `node node_modules/typescript/bin/tsc --noEmit --pretty false` — exit 0.
- Independent isolated fixtures for observation boundaries, artifact sanitization, and preflight behavior (details below); all temporary directories were removed.
- Direct inspection of `verification/v05/raw/v051-final-full-fallback/report.json`, `.log`, `logs/`, `node-evidence.jsonl`, `browser-run/manifest.json`, `browser-run/reports/shard-0.jsonl`, the targeted/build/style/docs logs, the three `v051-smoke-local-*` runs, the artifact prepare/gate logs and summaries, and the rewritten V05 reports.
- Workspace integrity comparison against `C:/Users/ayooo/AppData/Local/Temp/octoday-v051-backup/files.sha256`.

## P0-1 — Smoke Observation and Config Identity (verified)

- Configuration identity is content-derived from fixed manifest schema version 1, normalized sorted files, `serial-smoke`, `selection.source=smoke`, `shardCount=1`, and `inShardConcurrency=1`; the independently computed SHA-256 prefix matched (`smoke-v1-23958fce849373ec` for the test file set).
- Independent fixtures confirmed: 20 zero-file and 20 zero-case success records never promote and stay visible as invalid (`files_count`, `case_count`); mixed file lists sharing one version are invalid (`config_identity_mismatch`) and block; file order invariant identity; exact duplicate sample keys exit 1; reused sample IDs across versions and reused workflow IDs with inconsistent metadata invalidate every involved record; 20 retry-only records never count as first attempts; retry attempts reporting retries are invalid; retry failures block; budget remains reported only, not a promotion gate.
- Fixed P2 edges re-verified: `failureStage`/`failureCategory` values `__proto__`, `constructor`, `toString`, and `hasOwnProperty` are own numeric counters in `byStage`/`byCategory` and serialize correctly; `caseCount` 1000 promotes, while 1001, `Number.MAX_SAFE_INTEGER`, and 0 fail as visible invalid evidence (`case_count`); 20 valid config-A passes plus a config-B failing first attempt, failed retry, failed/unknown cleanup, missing/incomplete artifact, or combined issues all hold when pinned with `--config A`, with `otherVersionFailures` details visible; a clean passing config-B record does not block. Invalid records in any config version still block globally.
- `verification/v05/observation.md` reflects the upper bound, prototype-safe counters, and global cross-version failure visibility; its table correctly describes negative, non-integer, and non-number `caseCount` as structural errors and zero or values above 1000 as evidence validation failures.

## P0-2 — Artifact Preparation, Sanitization, and Upload Gate (verified)

- `node --test tests/smoke-artifact.test.ts` — **50/50 passed**, with the documented conditional Windows file-symlink subtest skipped (`EPERM`); directory junction, hard-link, and path-escape cases ran.
- Independent CLI fixtures reconfirmed: complete passing artifact writes only the allowlisted files (marker, `manifest.json`, `reports/shard-0.jsonl`, `summary.json`, `summary.md`, `verify.log`) and the gate emits `upload_ready=true` with the real artifact path; failed test runs remain uploadable with true `testStatus=failed`; missing runs and corrupt manifests produce safe incomplete diagnostics with a valid marker and are uploadable; hardlinked manifest, reports junction, and manifest report-path escape produce no marker and gate `marker_missing`; relative/workspace/non-temp/non-empty/reused/nested/junction artifact paths exit 2 without touching existing contents; gate rejects extra files/directories/reports, modified files, tampered marker fields, copied artifacts (`location_mismatch`), file hard links, and junctions; empty/missing/bad arguments fail closed; stale output keys are removed and unrelated keys preserved.
- Fixed P2 sanitizer re-verified independently: the earlier reproduction (`db at /srv/secret/octoday.sqlite ... \\fileserver\share\private.db ... token=leak-secret`) now yields exactly `db at <abs> and <abs> failed for user; unc <abs> and <abs> token=[REDACTED]`; quoted, unquoted, parenthesized stack, and manifest fields with spaces become `<abs>`; workspace paths stay `<workspace>`; `https`/`http`/`ws`/`ftp` URLs, `/api/...` and `/mcp/...` routes, relative paths, and placeholders are preserved; `file://` and extended UNC/drive forms are redacted. Nit only: bare `/health` and standalone hash routes such as `#/tasks/456` are over-redacted to `<abs>` (safe direction).
- Real evidence: `v051-artifact-prepare.log` reports exit 0, `artifactStatus: complete`, `testStatus: passed`, `artifactReady: true`, and lists 7 allowlisted files including `.smoke-artifact-ready.json`; `v051-artifact-gate.log` reports exit 0 and `upload_ready=true` for the temp path; the temp artifact directory is absent afterward. `v051-artifact-1-summary.{md,json}` contain no credential or local-user path leaks and show `artifactPath: "<artifact>"`.
- Workflow wiring remains fail-closed: unique `mktemp` directory under `${RUNNER_TEMP}/octoday-smoke-artifact/${GITHUB_RUN_ID}/${GITHUB_RUN_ATTEMPT}`, prepare and verify steps under `if: always()`, upload only when `steps.verify_smoke_artifact.outputs.upload_ready == 'true'`, `if-no-files-found: error`, and `include-hidden-files: true` so the hidden marker is bundled. The unkeyed marker and gate-to-upload same-user TOCTOU window are documented limitations.

## P1-1 — Linux Browser Preflight (verified)

`tests/ci-browser-preflight.test.ts` passed 14/14. Independent CLI fixtures confirmed success writes `OCTODAY_BROWSER=<verified path>` and name/version/source/path/platform outputs; missing candidates report `missing`, directories report `not_executable`, and `GITHUB_ENV` write failure reports `env_write_failed` without exporting a browser; CLI override precedence works. Both `tests/support.ts` (`browserPath`) and `scripts/browser-tests.ts` (`detectBrowser`) still read `OCTODAY_BROWSER` before `FRONT_DAY_BROWSER`/candidates, and `buildChildEnv` preserves it for shard processes. The workflow runs preflight before smoke and installs or downloads no browser.

## P1-2 — Style Observation Boundary (verified)

Workflow diff inspection confirms the regression job is unchanged and blocking, while the three-platform `style` matrix runs the real `pnpm style:check` on Windows, macOS, and Ubuntu with job-level `continue-on-error: true` and no step-level failure swallowing. `verification/v05/README.md` and `raw/v051-build-style-docs-final.log` both state the observation-only boundary and record `style_exit=0`; the earlier stale "real failing job" contradiction has been corrected. Promotion to a required gate remains pending a real three-platform baseline.

## P1-3 — Workflow Validation and Actionlint Evidence (verified)

`tests/ci-workflow.test.ts` passed 10/10, covering the observation-only style boundary, preflight ordering and env, unique runner-temp directory, prepare/gate/upload output wiring, exact upload condition, hidden-file input, pinned actions, permissions, script existence, and balanced expressions. The actionlint log was re-run after adding `include-hidden-files: true`: workflow mtime `23:43:43+08` precedes the log (`Recorded: 2027-01-02T15:44:56Z`, file mtime `23:44:56+08`), the temporary tool directory `tmp.xqPNQRMoYu` is confirmed removed, the recorded actionlint v1.7.12 checksum matches the pinned checksums entry, and ShellCheck v0.12.0 version output plus zero-finding exit are recorded. No contradiction was found. Limits remain: ShellCheck's archive/binary was not checksum-logged, the log is a curated summary rather than raw stdout, and the run cannot be independently re-verified offline without the deleted tools.

## Final Integrated Acceptance Evidence

`verification/v05/raw/v051-final-full-fallback/report.json` and `.log` were inspected directly and independently match the claim:

- Result: `status: "full_pass"`, `success: true`, `exitCode: 0`, `scope: "full_fallback"`, `formalComplete: true`, `fullFallback: true`, `incomplete: false`, `remainingFormal: []`, `skippedScope: []`, `failure` sub-fields all false/no stale reasons, `staleDetails: []`.
- Timing: started `2027-01-02T16:05:08.973Z`, finished `2027-01-02T16:25:43.859Z`, duration `1234886` ms.
- Identity stability: initial, after-build, and final identities are identical (`inputsDigest 4802197eac94d291dc93d7af58fc3b957c18f02e3d874d8da5b2f0831b07aad3`, `sourceInputsDigest d7aa05f3160387e52d5c585a477b237af1d08d2f49a3b35daab6b2583426091c`, dist SHA-256 `d2bb04f670b55fecad918998cc87e47690470877be5bf293d9ca3a8f72d8b5cb`, 121 files).
- Checks and commands: build (tsc + vite), style, and i18n all `passed`; all five executed commands exited 0. Build stderr contains only the expected Rollup annotation warnings from `node_modules` zod files.
- Node evidence: valid and complete; expected = executed = 137 files, 1013 cases, 1013 passed, 0 failed/skipped/todo/cancelled/timed-out; wrapper complete with cleanup ok and registry removed.
- Browser evidence: valid, complete, formal, qualified; runId `verify-myem4qul-bdd1f60e`, mode full serial, manifest 53 files, `run_complete` 123/123 cases passed with 0 failures/skips, verify ran/passed exit 0, `qualification: formal`, `formalEquivalence: true`, `qualified: true`, cleanup ok; verification `runQualification=formal`, `runStrict=true`, with only the expected `diagnostic_only` no-baseline warning.
- Workspace coverage audit: required/performed/available/reusedPlanBinding all true; no unclassified, deleted, unresolved, or formal-blocker entries. `planVsExecuted` shows no added tests, no not-run tests, and no remaining formal checks.
- Cleanup: report cleanup `removed: true`, error null; the recorded work directory `octoday-verify-work-l0tlKw` is absent. Duration and file/case counts match `v051-final-full-fallback.log` (`Remaining formal: (none)`, `Status: full_pass (exit 0, success=yes)`).

## Supporting V05.1 Evidence

- `verification/v05/raw/v051-targeted-final.log`: **168/168 passed**, comprising 109 V05.1 tests (browser smoke 11, observation 24, artifact 50, preflight 14, workflow 10) and 59 V04 planner tests; final log timestamp postdates all code/test edits.
- `v051-build-style-docs-final.log`: build exit 0, style exit 0 (all baselines unchanged), 4/4 docs tests passed. `v051-docs-final.log`: 4/4 docs tests passed after final documentation updates (this review also re-runs the docs tests against the current tree, including this report).
- Three local smoke runs `v051-smoke-local-{1,2,3}`: 3 files / 8 cases passed each, `source=smoke`, `selected-strict`, `qualified=false`, `formalEquivalence=false`, verify passed, cleanup ok; manifest wall times `64618.958`, `64328.892`, and `69475.523` ms (all below the 90 s budget, median `64618.958` ms). Logs confirm `selected 3/53 files` and non-formal semantics. These are local Windows runs and are not CI observation samples.
- Documentation is aligned: `verification/v05/README.md` was rewritten and now consistently records observation-only style, preflight, gate, hidden-marker upload, V05.1 fixes, final evidence, and 0/20 remote status; `docs/development.md`, `docs/development.zh-CN.md`, and `AGENTS.md` describe the same boundaries. Real CI observation remains **0/20** in all documents and no observation sample JSON with `workflowRunId` exists under `verification/v05`; no CI samples were fabricated.

## Workspace, Backup, and Temporary-Resource Integrity

- Backup comparison (`sha256sum -c` against `C:/Users/ayooo/AppData/Local/Temp/octoday-v051-backup/files.sha256`): 16 files differ, all V05.1-owned: `.github/workflows/engine-matrix.yml`, `AGENTS.md`, `docs/development.md`, `docs/development.zh-CN.md`, `docs/system-optimization/README.md`, `docs/system-optimization/verification-efficiency.md`, `scripts/prepare-smoke-artifact.ts`, `scripts/smoke-observation.ts`, `scripts/verification-map.json`, `tests/ci-workflow.test.ts`, `tests/smoke-artifact.test.ts`, `tests/smoke-observation.test.ts`, and `verification/v05/{README,artifact-safety,ci-workflow,observation}.md`. No unrelated existing file changed.
- Expected new files are present: `scripts/smoke-config.ts`, `scripts/smoke-artifact-upload-gate.ts`, `scripts/ci-browser-preflight.ts`, `tests/ci-browser-preflight.test.ts`, and the V05.1 raw evidence/report files. The backup directory remains intact.
- No workspace `smoke-artifact` directory or stray artifact output exists in the repository. Temporary artifact and verification work directories used by the final run (`octoday-v051-artifact-6779f5fd01314a3b8b587871e593e036`, `octoday-verify-work-l0tlKw`) are absent; only the intended backup matches `*v051*` in the OS temp root.
- Observed non-blocking test hygiene: the OS temp directory contains many generic `octoday-verify-report-*` directories (1865 total, mostly from earlier V04/test runs; 90 created on 2027-01-03 during the full Node regression) produced by `scripts/verify-execute.ts` automatic report directories in tests. They are not V05.1 artifact/work directories, contain no user data, and do not affect acceptance; future test cleanup could remove them.

## Residual Limits (unchanged, non-blocking)

- Real GitHub Actions runs: **0/20** valid first-attempt CI samples; hosted Ubuntu Chrome availability/version, real Linux timing, action tag resolution, artifact service behavior, and remote job annotations remain unverified. Promotion is not eligible and no branch protection/required check was changed.
- Style job is observation-only pending a real three-platform `pnpm style:check` baseline and a separate promotion decision.
- Windows file-symlink creation was unavailable (`EPERM`); that one artifact subtest is conditionally skipped. Directory junction, hard-link, and path-escape cases ran; POSIX file-symlink behavior remains to be exercised where symlinks can be created.
- Actionlint evidence limits as above (ShellCheck archive not checksummed; curated log; offline non-reproducibility).
- Artifact readiness marker is an unkeyed integrity/location marker, not a cryptographic signature; the documented gate-to-upload same-user TOCTOU window remains inside the runner trust model.
- Historical risks BF/Windows X1/X2/X3 and the V03 3-shard failure remain recorded; smoke is serial and does not claim parallel CI qualification.
- The instruction/observation schema still does not bind `files` to the repository's current `scripts/browser-smoke-files.json` contents or cross-check `caseCount` against actual test counts; both are explicitly documented limitations.

## Blocking Findings

None. All previously reported P0 and P1 findings, the follow-up P2 fixes (prototype-safe counters, `caseCount` upper bound, global visibility of other-version failures, embedded POSIX/UNC path sanitization, hidden-marker upload), and the final full-fallback acceptance evidence are independently verified. Real CI observation and promotion remain separate pending work.
