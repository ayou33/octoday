# V04.1 Closeout

Status: Implemented and accepted. Scope: resolve all four P0 and four P1 findings from V04 independent review without redesigning V04.

## Problem closure

| ID | Finding | Fix | Regression evidence |
| --- | --- | --- | --- |
| P0-1 | Missing/invalid execution evidence could still return full pass | Executor validates Node structured evidence (`--evidence`, `validateRegressionEvidence`) and Browser manifest/report/selection/cleanup/input identity via independent verifier before success. Exit codes alone never qualify. Formal completeness is centralized and requires full fallback, no omission, no gap, no stale, valid evidence and clean cleanup. | `tests/verify-execution.test.ts`, `tests/run-regression-tests.test.ts` |
| P0-2 | Browser-only changes planned no build | Planner adds `build` whenever any Browser test remains after `--no-browser`; estimates include it; executor rejects a Browser plan without build. | `tests/verify-plan.test.ts`, `tests/verify-execution.test.ts` |
| P0-3 | Input identity missed docs/config/map and added/deleted files | Executor hashes bounded plan-relevant docs/config/public/source/test/script inputs, detects added/deleted/modified/renamed/unreadable paths, excludes only precise report/run paths, and reports changed files as stale exit 4. | `tests/verify-execution.test.ts` (docs/map/config/test add-delete/unreadable/dist/report cases) |
| P0-4 | `verify:plan --out` could overwrite existing files | Exclusive create (`wx`) after path/symlink/junction/alias/protected-path validation; failures exit 2, leave existing files and Git state unchanged; concurrent creation has one winner. | `tests/verify-plan.test.ts` |
| P1-1 | Deleted test coverage gap still allowed formal pass | Unresolved unclassified/deleted-test gaps block formal completion and force incomplete exit 5; explicit resolved disposition is allowed. | `tests/verify-plan.test.ts`, `tests/verify-execution.test.ts` |
| P1-2 | `--no-browser` incomplete returned exit 0 | A real omitted Browser requirement now yields `incomplete=true`, exit 5, omitted files/remaining checks; no Browser requirement remains successful; failure/stale precedence is preserved. | `tests/verify-execution.test.ts`; real browser `--no-browser` run exited 5 |
| P1-3 | Planner and executor selected different tests | i18n and docs expansion moved into shared planner; executor consumes normalized plan only, never adds tests, rejects missing build, and deduplicates. | `tests/verify-plan.test.ts`, `tests/verify-execution.test.ts`; JSON plan matched execution |
| P1-4 | Unborn Git repository unsupported | Default discovery supports true unborn HEAD staged/unstaged/untracked/ignored/empty cases without mutations; dependent history modes fail clearly; corrupt HEAD remains an error. | `tests/verify-plan.test.ts` |

## Verification

- Targeted V04.1 suite: 75/75 passed before final additions; full regression: 858/858 passed in 311.3 s (`raw/v041-pnpm-test.log`), 0 failed/skipped/cancelled.
- T01 fault matrix: 57/57 passed; V02/V03 compatibility suites passed in full regression.
- Historical replay on current planner: 40/40 commits, 207/207 necessary checks matched, 0 missed; full fallback 22/40 (55.0%), pure module-only 0/11 fallback; explicit i18n/docs entries rose appropriately without changing selected scope; artifacts under `raw/replay/`.
- Real command checks (`raw/v041-*`): browser-only plan has `checks=['build']` and affected run passed locally; docs-only plan expands docs tests and passed; browser `--no-browser` was incomplete and exited 5. Browser formal serial evidence remains run `20270101T103942Z-5b6fcdca` (53 files/123 cases, qualified) on unchanged product/build inputs.
- Performance regression (single post-fix samples, same frozen full reference 1104.6 s = build 15.21 s + style ~1 s + full Node 858 311.3 s + full serial Browser 777.1 s): plans 122.0 s (~89.0% saving), UI 130.7 s (~88.2%), i18n 48.0 s (~95.7%), style 162.5 s (~85.3%), browser-test-only 58.4 s (~94.7%), docs-only 1.9 s (~99.8%). Local results are non-formal.
- Real full-fallback `pnpm verify:affected --out verification/v04/raw/v041-full-fallback` passed: `status=full_pass`, `success=true`, `exitCode=0`, `formalComplete=true`, `fullFallback=true`, `stale=false`, `cleanup.ok=true`, duration 1196.4 s; build ran once (tsc+vite), style passed, full Node evidence passed, formal serial Browser evidence passed (`verification/v04/raw/v041-full-fallback/browser-run`), inputs/source/dist stable before/after (`408559f3…`, `d7aa05f3…`, `d2bb04f6…`), `remainingFormal=[]`.
- `git diff --check` only flags pre-existing mixed-CRLF `layout.css`/`views.css`; no new V04.1 whitespace issues.

## Limits

Explicit-path performance scenarios simulate changes; full reference is shared frozen input. `verify:plan` does not hash a snapshot of every file before execution; mutation between planning and first executor snapshot is outside the observable window and is documented. Older V04 reports remain historical; this closeout supersedes their exit-0 `--no-browser` and executor-only expansion descriptions. X1/X2/X3 and the V03 3-shard failure remain open.
