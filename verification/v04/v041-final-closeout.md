# V04.1 Final Convergence Closeout

Status: Implemented and accepted. This closes the three findings from the V04.1 final independent review. Historical V04/V04.1 reports remain unchanged; this file and the final independent review are authoritative for the final convergence.

## Closed findings

- **P0-1 deleted-test coverage bypass.** The planner now derives the comparison base per mode (working tree HEAD, `--base` merge-base, `--commit` parent/root-aware, `--range` start, explicit HEAD), reads base test inventory and base `scripts/verification-map.json` with read-only Git, and retains original test ownership even when the current test and map reference are removed together. Unresolved deletions remain coverage gaps and block formal completion/`full_pass`; Git-recognized verifiable renames/moves become `replacement-verified` only when the new runnable target is discovered and validly mapped. Evidence: `v041-final-deleted-tests.md`; planner 46/46 tests.
- **P0-2 Node `--evidence` overwrite.** The wrapper validates the destination before spawning, rejects existing files/empty files/history/directories/symlink/junction/hardlink/aliases/protected paths, writes to an exclusively created private scratch file, verifies identity, and publishes with exclusive `linkSync`. Existing content is never deleted or truncated; concurrent creators have at most one winner. Evidence: `v041-final-evidence-safety.md`; wrapper/evidence 18 tests (17 pass + 1 POSIX-only skip on Windows).
- **P1-1 plan-to-execution input window.** `executeVerification` recomputes the normalized plan from the saved mode/options before any build/test and returns stale exit 4 with no commands and changed-path reasons when scope changed. Explicit `--file` remains scoped. The residual content-only edit to an already-dirty file with unchanged plan scope is documented. Evidence: `v041-final-plan-binding.md`; executor 33/33 tests.

## Verification and integration

- Combined targeted run: 97 tests, 96 passed, 1 Windows-skipped POSIX permission test, 0 failed (`raw/v041-final-targeted.log`).
- Independent review reproduced all three original issues and extra boundaries with a temporary harness: 214/214 assertions passed; no blocking functional defect; code/test/backup integrity verified (`v041-final-independent-review.md`). The review required final post-fix full regression and full-fallback evidence.
- Backup before final convergence: `C:/Users/ayooo/AppData/Local/Temp/octoday-v041-final-backup` (1187 file hashes verified). Only the three verification scripts, their three tests, and V04.1 docs were changed; other tasks' working-tree changes and V01-V04 historical evidence were preserved. Staged state remains empty.
- Product source/build identity remains `d7aa05f3160387e52d5c585a477b237af1d08d2f49a3b35daab6b2583426091c` / `d2bb04f670b55fecad918998cc87e47690470877be5bf293d9ca3a8f72d8b5cb`; the existing formal serial browser run `20270101T103942Z-5b6fcdca` remains on these product inputs.
- Final post-fix real full fallback passed: `pnpm verify:affected --out verification/v04/raw/v041-final-full-fallback-2` => `status=full_pass`, `success=true`, `exitCode=0`, `formalComplete=true`, `fullFallback=true`, `stale=false`, `remainingFormal=[]`, cleanup ok, duration 1184.2 s. Build passed (two steps), style passed, full Node evidence valid (132 files, 879/879 tests, 0 fail/skip), formal serial Browser evidence valid (53 files, 123 cases, runId `verify-myd3ucx2-6079f4c3`); inputs/source/dist unchanged before/after. Log: `raw/v041-final-full-fallback-2.log`. The POSIX-only non-writable-parent test is now conditionally registered only on POSIX non-root, so Windows has 0 skipped tests and 17/17 wrapper tests pass.

## Limits

The plan binding compares plan scope/status, not file content hashes for every already-dirty unchanged-scope file; during-execution identity still detects content edits after the first snapshot. Windows does not enforce POSIX non-writable directory denial, so that one test is conditionally skipped. Existing X1/X2/X3 and V03 3-shard risks remain open. `git diff --check` still reports only the pre-existing mixed-CRLF style files.
