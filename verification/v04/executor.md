# V04 Affected Verification Executor

Date: 2027-01-01. Scope: `scripts/verify-execute.ts`, execution wiring in `scripts/verify-change.ts`, `tests/verify-execution.test.ts`, and `package.json` scripts. The planner (`planVerification`, `formatPlanText`, plan discovery/map validation) and `scripts/verification-map.json` were not modified.

## Result

`pnpm verify:plan` remains the read-only planner. `pnpm verify:affected` (`node scripts/verify-change.ts --execute`) now executes the plan produced by `planVerification` with the same discovery options (`--base`, `--commit`, `--range`, `--file`, `--no-browser`, `--json`, `--out`, `--help`). A plan is printed first in text mode and included in the JSON report; planning errors still exit 2 without running anything.

## Interface

`scripts/verify-execute.ts` exports:

- `executeVerification(plan, options): ExecutionReport` — synchronous executor used by the CLI and tests. `options` accepts `cwd`, `out`, `json`, `planText`, and optional `hooks` (`runCommand`, `cleanup`, `now`) for command injection in tests.
- `executeCli(plan, options): { exitCode, stdout, stderr }` — formats plan/report output and exit diagnostics.
- `formatExecutionText(report): string`, `formatExitCodesHelp(): string`.
- `EXIT_CODES`, `EXIT_CODE_DESCRIPTIONS`, `ExecuteError`, `isExecutionError`.
- `discoverNodeTests(root)`, `discoverBrowserTests(root)`, and exported report/command types.

`scripts/verify-change.ts` `runCli` calls `executeCli` when `--execute` is set and handles `ExecuteError` like `VerificationError`. The planner exports and plan behavior are unchanged.

`package.json` adds:

```json
"verify:plan": "node scripts/verify-change.ts",
"verify:affected": "node scripts/verify-change.ts --execute"
```

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success: no changes, documentation-only pass, explicit `--no-browser` pass with `incomplete: true`, local affected pass, or full fallback pass. |
| 1 | An executed check or test failed (style check, Node tests, browser tests). |
| 2 | Planning/usage/invalid input error, including invalid `--out` report path or invalid planned test file. |
| 3 | Build failed, infrastructure/runner/report-write error, or cleanup failed. |
| 4 | Stale/invalidated inputs or `dist` detected (reported as `status: "stale"`, `success: false`). |
| 5 | Executed scope incomplete/unmet: missing planned check inputs (for example documentation tests or runner script), `status: "partial"`. |

Priority when several conditions occur: stale (4) > build/infra/cleanup (3) > check/test failure (1) > incomplete scope (5) > success (0).

## Execution behavior

- **No changes:** reports `no_changes`, exits 0, runs no build/tests and does not capture identity.
- **Docs-only:** runs only the discovered documentation test files through the explicit-file regression wrapper; no build or browser run.
- **Build:** when `plan.checks` includes `build`, runs `node node_modules/typescript/bin/tsc --noEmit` and then `node node_modules/vite/bin/vite.js build` once each with argv arrays and no shell. No build is reused as evidence: a build failure stops later checks/tests and exits 3.
- **Style:** runs `node scripts/check-styles.ts` (the existing style script).
- **Node tests:** full fallback invokes `node scripts/run-regression-tests.ts` with no targets (the true full default). Local execution invokes the same wrapper with explicit, validated, discovered Node test files only (planned files plus `tests/i18n.test.ts` for the i18n check and documentation test files for the docs check). The wrapper is never called with an empty target list.
- **Browser tests:** full fallback invokes `node scripts/browser-tests.ts --mode serial --out <reportDir>/browser-run` with no `--file` flags. Local affected execution invokes `node scripts/browser-tests.ts --mode serial --selection-origin affected --file <file>... --out <reportDir>/browser-run`. Browser language coverage for the i18n check is included through the same local runner when discovered. Parallel and shard modes are never used here.
- **`--no-browser`:** skips all browser work, keeps the plan's skipped scope, marks the report `incomplete: true` with `status: "no_browser"`, leaves browser acceptance in `remainingFormal`, and exits 0 when executed checks pass.
- **Validation before spawn:** every planned Node/browser test path is checked for repository-relative normalization, discovery membership, and existence before any command runs. Invalid paths exit 2. Added check files are also discovered inventory. Runner scripts missing before execution are recorded as unmet planned checks (exit 5).
- **Local vs formal:** local and docs-only reports never claim full verification (`formalComplete: false`) and always list full Node regression and full browser acceptance in `remainingFormal`. Full fallback executes the true full entries and reports `full_pass` with `formalComplete: true` when everything passes; local runs report `local_pass`.

## Input identity and staleness

Before running commands, the executor captures:

- `inputsDigest`: directory hashes for `src/`, `server/`, `shared/`, `tests/`, `scripts/`, `verification/collaboration/` (covering `scripts/verification-map.json`, `scripts/verify-change.ts`, `scripts/verify-execute.ts`) plus hashes for `package.json`, lockfiles, `pnpm-workspace.yaml`, `vite.config.ts`, `tsconfig.json`, and `index.html`.
- `sourceInputsDigest`: `captureSourceInputs()` from `scripts/browser-tests-core.ts`.
- `dist`: `hashDirectory(root, "dist")` via the same helper.

It captures identity before the run, after build, and at the end. After build, inputs must still match the initial snapshot; if build is planned, the build-produced `dist` becomes the expected digest, otherwise any `dist` change is stale. At the end, inputs must match initial and `dist` must match the expected post-build/pre-build digest. Any mismatch marks the report `stale`, records `identity.staleDetails`, sets `success: false`, and exits 4.

Report directory, browser run directory, and the executor's temporary work directory are excluded from input hashing (and report directories are refused inside input directories), so executor-generated artifacts do not make a run stale.

## Report and cleanup

Every execution creates a fresh report directory:

- Explicit `--out <dir>`: must not be a file, symlink, non-empty directory, filesystem root, repository root/ancestor, or inside input directories; validation failures exit 2 before spawning. Existing empty directories are accepted.
- No `--out`: a fresh temporary directory is created under the OS temp root and preserved as the report artifact.

Files written with exclusive-create semantics (`wx`) so reports are never overwritten: `plan.txt`, `report.json`, `report.txt`, and `logs/<command>.log` / `logs/<command>.stderr.log`. `browserRunDir` points at `<reportDir>/browser-run` and is always a fresh browser runner `--out` path. Report JSON includes `status`, `success`, `exitCode`, `incomplete`/`incompleteReasons`, `formalComplete`, `scope`, failure flags, the full plan, `planVsExecuted`, `checks`, `commands` with durations/exit codes/status/log paths, `remainingFormal`, `skippedScope`, `coverageGap` (unclassified/deleted tests), identity snapshots/stale details, cleanup result, report paths, and timings.

Cleanup removes the executor's temporary work directory and reports failures as `cleanup_failed`/exit 3 while still preserving the report. It never kills processes or deletes browser run reports; the report directory and browser run directory are preserved for inspection.

## Tests and verification

`node --test tests/verify-execution.test.ts` passes 18/18 covering: no changes, docs-only without build, local build/style/node/browser argv commands, idempotent build-once ordering, full fallback true full commands, `--no-browser`, build failure stopping later phases, Node/browser/style failure propagation, empty selection safety, input-change stale, build-allowed vs post-build dist-replacement stale, missing planned check exit 5, report path validation/immutability, cleanup failure, JSON/text CLI output, and an end-to-end CLI `--execute` test using fake repository scripts and fake local build binaries.

Additional checks run:

- `node node_modules/typescript/bin/tsc --noEmit` passed.
- `node scripts/check-styles.ts` passed with baseline ratios unchanged.
- `node --test tests/verify-plan.test.ts`: 22/23 passed. The single failure is the pre-existing plan-mode assertion `assert.equal(run(['--execute']).status, 2)` (`tests/verify-plan.test.ts:264`), which asserted that `--execute` was unsupported; execution is now implemented and a clean fixture returns 0. Per task ownership, plan-mode tests were not edited.

## Known limitations and risks

- `tests/verify-execution.test.ts` is not yet added to `scripts/verification-map.json` (map changes were out of scope), so the planner will report it as an unclassified runnable test until the map owner adds it.
- Local execution of an i18n check adds `tests/browser/language.spec.ts` to the serial affected browser selection (when discovered and `--no-browser` is not set) so the i18n check's browser coverage runs through the runner instead of a raw `node --test` call. `planVsExecuted.addedByChecks` records this transparently.
- Full fallback with `--no-browser` executes the full Node suite but still exits 0 as explicit no-browser with browser acceptance left in `remainingFormal` and `incomplete: true`.
- Default build uses local Node binaries (`node_modules/typescript/bin/tsc`, `node_modules/vite/bin/vite.js`) rather than a shell `pnpm build`, avoiding unsafe shell interpolation and working without `pnpm` on PATH.
