# V04.1 Planner Fix Report

Date: 2027-01-01. Scope: planner fixes in `scripts/verify-change.ts` and regression tests in `tests/verify-plan.test.ts`. No other source, test, documentation, map, or executor files were modified.

## Changes

### P0-2: browser-test plans always include `build`

- After `--no-browser` filtering, any plan with a non-empty `browserTests` list now adds the `build` check and records a reason (`browser tests selected; build check required (never rely on existing dist)`).
- This covers browser-only modified/added/renamed specs, browser fixtures matched through the map, i18n language coverage, multi-module unions, and full fallback (which already includes standard checks).
- `--no-browser` omits browser tests first, so browser-only changes do not add `build`; `build` is still kept when other selected checks (module checks or full fallback) need it.
- Estimates are computed from the final checks/tests, so an auto-added `build` appears in `checksMs`; missing check duration makes the estimate `partial` with a `missing check durations for build` reason. `totalMs` now sums all selected components (`nodeMs + browserMs + checksMs`) and is `null` when any selected component is unknown.

### P1-3: planner owns all check-required test expansion

- Added exported shared rule:
  - `I18N_NODE_TEST = 'tests/i18n.test.ts'`
  - `I18N_BROWSER_TEST = 'tests/browser/language.spec.ts'`
  - `resolveCheckTestRequirements(check, inventory, { noBrowser? })` returning selected and missing `nodeTests`/`browserTests` for `i18n` and `docs` checks.
- `planVerification` expands selected checks into the final deduplicated sorted `nodeTests`/`browserTests`:
  - `i18n` adds `tests/i18n.test.ts` and, unless `--no-browser`, `tests/browser/language.spec.ts`.
  - `docs` adds discovered `DOCS_TEST_FILES`, including docs-only plans (previously `nodeTests` was empty and only commands mentioned them).
  - Missing check-owned files are reported in `warnings`; missing files are never added to plan arrays.
- `commands` now reflects the actual execution list: check commands are only `build`/`style`; `i18n`/`docs` tests execute through the normal Node/browser command lists. Full fallback emits `pnpm build`, `pnpm style:check`, `pnpm test`, `pnpm test:browser:serial` (browser entry omitted with `--no-browser`) without a duplicate i18n command.
- Plan fields remain `checks`, `nodeTests`, `browserTests`, and `commands`; they now contain the complete execution set so the executor must not add i18n/docs/language tests. The executor can import `resolveCheckTestRequirements`, `I18N_NODE_TEST`, `I18N_BROWSER_TEST`, and `DOCS_TEST_FILES` to share the rule and remove its own additions. Its `planVsExecuted.addedByChecks` should become empty for these checks; `tests/verify-execution.test.ts` assertions expecting non-empty `addedByChecks` (around lines 301-302) will need updating by the executor owner (that file was not modified here).
- Semantics notes for consumers: docs-only plans now expose docs tests in `nodeTests`; full fallback commands no longer include a standalone i18n test command; `estimates.totalMs` now includes `checksMs`.

### P0-4: safe exclusive `--out` for plan export

- Added `resolvePlanOutPath(repoRoot, out, baseCwd)` (validation only) and exclusive writer using `openSync(..., 'wx')` (`O_EXCL`), with cleanup if writing/closing fails after this process created the file.
- Validation before creation: rejects NUL, trailing separator/directory roots, Windows trailing dot/space, reserved names, invalid Windows filename characters, missing parent, non-directory parent, existing target (`lstatSync`, including empty file, directory, symlink/junction, and dangling links), case/alias name collisions in the parent directory, repo-local `.git`, resolved Git dirs/common dir (including linked worktrees), protected source/config directories and known config files, and `verification/collaboration`.
- Relative paths resolve against `options.cwd ?? process.cwd()`; parent is canonicalized with `realpathSync.native`, so relative, case, symlink, and junction aliases to protected or existing paths are rejected. No `existsSync`-only TOCTOU: creation uses `wx` and an `EEXIST` race maps to exit code 2.
- Failures return `VerificationError` exit 2 with `INVALID_OUT`, `OUT_PARENT_MISSING`, `OUT_PARENT_NOT_DIRECTORY`, `OUT_EXISTS`, `OUT_PROTECTED`, or `OUT_WRITE_FAILED`, and never truncate or replace an existing target or create parent directories. Execute mode `--out` remains the executor's report-directory path and is unchanged.
- Help text updated to state plan-mode `--out` writes a new file and never overwrites.

### P1-4: unborn-HEAD default discovery

- Added `detectHeadState`: a normal HEAD commit, or a true unborn symbolic HEAD whose target ref genuinely does not exist (`symbolic-ref` succeeds and `rev-parse --verify --quiet <ref>` reports only the missing ref). Corrupt/invalid HEAD or Git failures throw errors instead of producing a clean plan.
- Default working-tree discovery now uses `git status --porcelain=v1 -z --untracked-files=all` for both born and unborn HEAD, covering staged additions, unstaged changes, staged+unstaged, untracked non-ignored files, and empty repos (clean plan). Ignored files are excluded by Git and untouched; no init/commit/stage/config writes occur.
- `--base`, `--commit`, and `--range` still fail with exit 2 without history; with no refs at all they report `GIT_NO_HEAD` and a clear history requirement. Existing detached HEAD, linked worktree, rename, and delete behavior is preserved.

## Tests added/updated (`tests/verify-plan.test.ts`)

- Updated docs-only, module-union, `--no-browser`, public-core/full-fallback, and estimates expectations for expanded check tests, full commands, and inclusive `totalMs`.
- Added regressions for:
  - Browser-only modified/added/renamed plans requiring `build` (P0-2).
  - Browser fixtures, i18n auto-browser coverage, and multi-module unions requiring `build`, expanded/deduplicated/sorted tests, and no duplicate i18n command (P0-2/P1-3).
  - Estimates including auto-added build; missing build duration marked partial/unknown total; `--no-browser` browser-only omits build.
  - Full fallback commands and `--no-browser` full commands.
  - Unborn initial branch discovery: empty repo clean, staged addition, staged+unstaged, untracked, ignored preserved, no Git state/index/config/commit mutation, corrupt HEAD rejected, history modes rejected (`GIT_NO_HEAD`), detached HEAD and linked worktree still supported.
  - `--out` rejects existing README/source/config/report paths/empty file/directory, relative/absolute/case/Windows aliases, protected non-existing paths, missing parent; hashes and full repo snapshot including Git state unchanged; no target created.
  - `--out` rejects symlink/junction targets and aliases to protected directories and existing files.
  - `--out` success creates new JSON file matching stdout; second attempt fails exit 2 with content hash unchanged; planning failure creates no file; concurrent creators yield exactly one exit 0 and one exit 2 with a valid complete file.

## Verification

- `node --test tests/verify-plan.test.ts`: 35 tests passed, 0 failed (about 43.8 s).
- `pnpm exec tsc --noEmit`: no errors in `scripts/verify-change.ts` or `tests/verify-plan.test.ts`. (The final run reported errors only in `scripts/verify-execute.ts`, which is concurrently modified and outside this task's ownership.)
- Full suites/build/browser tests were not run, per task scope. All destructive Git/out tests used isolated temporary fixtures; the main repository was not mutated.
