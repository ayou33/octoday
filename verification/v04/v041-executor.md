# V04.1 Executor Evidence and Integrity Fixes

Date: 2027-01-01. Scope: `scripts/verify-execute.ts`, `tests/verify-execution.test.ts`, and this report. Planner, regression wrapper, map, docs, and package scripts were owned by other agents and were not edited.

## Changes

### P0-1: Test evidence is required and validated independently of exit codes

- **Node evidence**: invokes `scripts/run-regression-tests.ts --evidence <reportDir>/node-evidence.jsonl` for local and full runs, then requires exit 0, no error/signal, and `validateRegressionEvidence({ file, expectedFiles, mode })` ok. Full mode validates the full plan Node inventory; local validates exact planned Node files. Missing/empty/corrupt/incomplete/skipped/failed/duplicate/missing-file evidence fails even on exit 0.
- **Browser evidence**: local runs pass `--run-id <executionRunId>`; full runs use `--mode serial`. Executor calls independent `verifyRun({ runDir })` and validates manifest raw fields:
  - manifest exists/readable and matches this execution `runId`;
  - files/selection match planned browser list exactly (`source=affected` local, `source=full`/`fullSuite=true` full);
  - `complete=true`, `status=passed`, `exitCode=0`, no interruption/errors;
  - complete/passed cases/files, zero failed/skipped/todo/cancelled/timed-out, no duplicates/missing/extra files;
  - cleanup and resource cleanup pass;
  - manifest `environment.sourceInputs.digest`, `environment.dist`, and `package.json`/`pnpm-lock.yaml` hashes match executor snapshots; `fileHashes` match current planned files;
  - local selected runs are `selected-strict`, `formalEquivalence=false`, `qualified=false`, `strict=true`, `runFormalEligible=false`;
  - full fallback runs are standalone formal serial runs (`qualification=formal`, `formalEquivalence=true`, `qualified=true`, `runFormalEligible=true`) with no skip/todo/formal warnings; no shard baseline is required.
- Evidence failures set `failure.testFailed`, populate `evidence.node`/`evidence.browser` in JSON/text/report, and exit 1. Browser exit 2 stays infra (3); nonzero test command stays test failure (1).

### P0-3: Input identity covers plan-relevant inputs and reports changed paths

- Always-hashed: `src`, `server`, `shared`, `tests`, `scripts`, `docs`, `config`, `public`, `verification/collaboration`, plus root config/doc files (`package.json`, lockfiles, workspace, `vite.config.ts`, `tsconfig.json`, `index.html`, `AGENTS.md`, `README.md`, `README.zh-CN.md`).
- Plan-relevant paths from `plan.files`, `plan.nodeTests`, `plan.browserTests` add bounded containing directories outside core roots.
- Snapshots store per-file SHA-256/bytes and unreadable entries; diffs report added/deleted/modified/renamed (`input:*`) and unreadable paths plus `dist` replacement. Unreadable inputs fail (stale exit 4) instead of being skipped.
- Exclusions are precise: only current report dir and browser run dir; a report under `docs/` does not hide docs mutations.
- Docs-only, map, config, added/deleted test, and dist mutations are detected between initial, post-build, and final snapshots.

### P1-1: Coverage gaps block formal completion

- Unclassified runnable tests and deleted mapped tests with missing/`requires-owner-disposition` disposition force incomplete exit 5, `formalComplete=false`, `coverageGap.unresolved=true`.
- An explicit non-`requires-owner-disposition` disposition counts as resolved and may pass; reported in `coverageGap.resolvedDeletedTests`.

### P1-2: `--no-browser` omissions are incomplete

- If required browser checks (planned browser files, i18n language coverage, full browser acceptance) are omitted, report is incomplete exit 5, `formalComplete=false`, with `omittedBrowser`, `notRun`, `incompleteReasons`, `skippedScope`.
- No browser requirement -> `--no-browser` still exits 0.
- Precedence unchanged: stale (4) > build/infra/cleanup (3) > test/check failure (1) > incomplete (5) > success (0).

### P1-3: Normalized plan consumption

- Executor no longer adds i18n/docs/language tests; consumes `plan.nodeTests`/`plan.browserTests` exactly; `addedByChecks` empty.
- i18n/docs checks require coverage files in the normalized plan or become incomplete.
- Browser execution without planned `build` rejected with `ExecuteError('INVALID_PLAN', ..., exit 2)` before spawning/creating report dir.

## Interfaces and assumptions

- Consumes normalized `VerificationPlan` from planner (`nodeTests`/`browserTests` already include i18n/docs/language tests); validates path normalization, discovery membership, existence, duplicates.
- Node evidence contract: wrapper `--evidence <file>` JSONL reporter records + final `wrapper_complete`, validated via exported `validateRegressionEvidence`.
- Browser evidence contract: `browser-tests.ts --mode serial --run-id <id> --out <runDir>` manifest + shard JSONL, validated by `verifyRun` plus executor checks.
- Fake CLI fixtures now emit valid minimal Node JSONL evidence and valid browser manifests/reports using real shared hash helpers, not exit-code shortcuts.

## Tests

`node --test tests/verify-execution.test.ts`: **30/30 passed, 0 skipped**. Covers positive flows, browser faults (missing/empty/corrupt manifest, wrong runId/input/dist, partial files, missing completion, duplicate case, crash/no summary, skipped/failed on exit 0, selected posing as formal), Node faults (missing/empty/corrupt, skipped/failed, crash/no summary, missing expected file, duplicate), input mutations (docs-only, map, config, added/deleted test, unreadable entry, precise report dir), coverage gaps resolved/unresolved/unclassified, `--no-browser` required/no-requirement/precedence, stripped plan no-added-tests, and browser-plan-without-build rejection.

`node node_modules/typescript/bin/tsc --noEmit`: passed with no errors.

## Risks and notes

- `verification/v04/executor.md` and `verification/v04/README.md` still describe older exit-0 `--no-browser` and non-empty `addedByChecks`; update by docs owner.
- Input hashing includes `public/` and `docs/` each snapshot; bounded for this repo but extra I/O.
- Mutation between `planVerification()` and the executor's first snapshot cannot be detected because the current plan carries no input digest; mutations during execution are detected from first snapshot onward.
- Browser manifest `runId` is now bound to executor-generated `--run-id`.
