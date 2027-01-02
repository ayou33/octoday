# V04 Verification Planner (Read-Only)

Date: 2027-01-01. Scope: read-only affected verification planner in `scripts/verify-change.ts` and its tests in `tests/verify-plan.test.ts`.

## Status

Implemented (plan mode). Execution (`--execute` and the `verify:affected` command) is intentionally left to Agent C; `--execute` is recognized by the CLI and currently exits 2 with `EXECUTE_UNSUPPORTED` instead of running anything.

## Files

- `scripts/verify-change.ts` — Git discovery, verification map loader/validator, affected-scope planner, estimates loader, JSON/text rendering, CLI.
- `tests/verify-plan.test.ts` — 23 tests using temporary Git repositories under the OS temp directory.
- `verification/v04/planner.md` — this report.

No other files were modified.

## Public interface for the executor (Agent C)

Export surface of `scripts/verify-change.ts`:

- `planVerification(options?: PlanOptions): VerificationPlan` — synchronous read-only plan calculation. Throws `VerificationError` (exit code 2) for invalid input, map errors, and Git errors.
- `PlanOptions`: `{ cwd?, noBrowser?, base?, commit?, range?, files?, mapPath?, durations?, durationFile? }`.
- `VerificationPlan` (JSON `schemaVersion: 1`): `mode`, `base`, `mergeBase`, `commit`, `commitSha`, `range`, `explicitFiles`, `noBrowser`, `note`, `repoRoot`, `clean`, `files` (`{ path, status, oldPath?, newPath? }`), `modules`, `moduleReasons`, `reasons`, `checks`, `nodeTests`, `browserTests`, `fullFallback`, `fullFallbackReasons`, `unclassifiedTests`, `skippedScope`, `deletedTests`, `warnings`, `estimates`, `commands`, `remainingFormal`, `docsOnly`.
- `runCli(argv): { exitCode, stdout, stderr }` and `main(argv): Promise<number>`.
- `parseCliArgs(argv): CliOptions`.
- `discoverInventory(root)`, `validateVerificationMap(raw, context)`, `loadVerificationMap(root, mapPath, context)`, `loadDurationData(root, options)`, `formatPlanText(plan)`, `globToRegExp`, `matchGlob`, `validatePattern`.
- `VerificationError` exposes `code`, `message`, `exitCode` (2 for all planning failures).

`plan.commands` is the authoritative deduplicated command list: check commands (`pnpm build`, `pnpm style:check`, i18n Node/browser test pair, docs Node tests), then either `pnpm test` (full fallback) or `node --test <selected node tests>`, then either `pnpm test:browser:serial` (full fallback) or `node scripts/browser-tests.ts --mode serial --selection-origin affected --file ...`.

## Behavior implemented

### Git discovery (spawnSync, argument arrays, no shell, NUL output, `GIT_OPTIONAL_LOCKS=0`)

- Default: `git status --porcelain=v1 -z --untracked-files=all` vs HEAD. Handles staged + unstaged deduplication, untracked, additions, deletions, renames (`renamed` + `renamed-from` entries, both sides), copies, spaces/Unicode, and merge conflicts (`unmerged`, forcing full fallback).
- `--base <ref>`: resolves the commit, requires a merge-base with HEAD, diffs merge-base to working tree (`git diff --name-status -z -M <merge-base>`) and adds untracked files (`git ls-files --others --exclude-standard -z`).
- `--commit <c>`: `git diff-tree -r -z -M --root <c>` raw parsing (root/initial commit supported; merge commits use first-parent diff to avoid an empty output).
- `--range a..b`: validates both endpoints and runs `git diff --name-status -z -M <a>..<b>`.
- `--file <path>` (repeatable): explicit repo-relative paths only; mode is `explicit` with note that other local changes are not included; rejects path escape outside repo root.
- Rejects non-repository, shallow repository, missing/invalid refs, missing merge-base, invalid range, malformed Git output, unknown/conflicting CLI args; Git failures are never converted into an empty plan.
- All Git paths are normalized to repo-relative POSIX paths; renames keep both old and new paths.

### Map validation (`scripts/verification-map.json`)

- Supports version 1: `modules[{id,description,source[],nodeTests[],browserTests[],related[],checks[]}]`, `publicCore[{pattern,reason}]`, `docs[]`, `tooling[{pattern,reason,tests[]}]`.
- Glob support (`*`, `?`, `**`) for source/publicCore/docs/tooling patterns and for test entries (Agent A's map uses globs such as `verification/collaboration/*.test.ts` and `tests/browser-test-*.test.ts`).
- Validates unique valid kebab-case module IDs, existing one-hop related module IDs, allowed checks (`build`, `style`, `i18n`), non-empty modules, valid non-absolute/no-`..` POSIX patterns, existing/typed test references, and JSON syntax/version. All map errors are collected and fail planning with exit 2 and clear diagnostics.
- Reports all unclassified runnable tests. A changed new/unclassified test is still selected directly and reported in `unclassifiedTests`.
- A changed/deleted test referenced by the map produces an explicit `deletedTests` disposition (`requires-owner-disposition`), `warnings`, and `skippedScope` instead of being silently ignored; a stale map reference to a non-existent test that was not deleted in this change is a fatal map error.
- Deleted/moved mapped tests use the owning module's original mapped scope. Deleted source paths are still matched against source/publicCore/docs/tooling patterns.

### Scope selection

- Runnable inventory from the actual filesystem: `tests/*.test.ts` (includes `tests/browser-test-*.test.ts` as Node tests), `verification/collaboration/*.test.ts`, and `tests/browser/*.spec.ts` (never classifies `browser-test-*.test.ts` as browser specs).
- Changed runnable tests always select themselves directly.
- Matching module source selects its node tests, browser tests, checks, and one-hop `related` modules (not recursive); checks/tests are de-duplicated and sorted.
- `publicCore` matches trigger full fallback with reasons. Unmatched non-doc paths trigger full fallback. Unmerged paths trigger full fallback.
- Documentation-only changes select `checks: ['docs']` with documentation tests only; no browser tests and no full fallback.
- Map changes (`scripts/verification-map.json`) select all tooling tests and trigger conservative full fallback. Tooling-path changes select matching tooling tests and trigger full fallback.
  - Map compatibility note: Agent A's map includes guard entries under `tooling` for broad paths such as `docs/**`, `src/**`, and `shared/collaboration.ts`. The planner treats tooling entries as guard-test selectors: matching entries always add their tests, while full fallback is forced for tooling matches that are neither module source nor docs paths (e.g. `scripts/**`, map itself, or unmatched guard-only paths). This avoids making every `src/**` or docs change fall back and preserves docs-only selection.
- Full fallback selects all Node tests, all Browser tests (unless `--no-browser`), and the standard checks `build`, `style`, `i18n`, with explicit reasons.
- Non-clean changes can never produce an empty scope: if nothing was selected, conservative full fallback is forced.
- `--no-browser` removes browser tests from `browserTests` and the command list, records each omitted browser test and full browser acceptance in `skippedScope`, and reports full browser formal acceptance in `remainingFormal`.

### Estimates, output, and read-only guarantee

- `estimates` reports `status` (`complete`/`partial`/`unknown`), `nodeMs`, `browserMs`, `checksMs`, `totalMs`, `sources`, and `reason`. It loads available duration data read-only from `verification/v01/raw/run-default.events.jsonl` (Node per-file pass durations) and `verification/**/*.durations.jsonl` (browser per-file max durations), or explicit `durations`/`durationFile` options; when unavailable/missing, values are `null` with a reason.
- JSON (`--json`) and readable text output cover mode/base, files with status, modules/reasons, checks, tests, full fallback reasons, unclassified tests, skipped scope, deleted-test dispositions, warnings, estimates, commands, and remaining formal checks.
- Planning performs no writes, builds, tests, or service starts. Git runs with `GIT_OPTIONAL_LOCKS=0` and read-only commands; the only write is the explicitly requested `--out` destination. Exit codes: 0 plan OK, 2 invalid input/map/Git error.

## Verification evidence

Command: `node --test tests/verify-plan.test.ts`
Result: 23 tests, 23 passed, 0 failed (about 25.5 s). Covered: glob matching, clean tree, staged/unstaged/untracked, rename/delete/addition, spaces/Unicode, explicit files, argument conflicts, invalid base/refs/ranges/shallow/non-repo, merge-base/commit/range modes, read-only snapshot and `--out`, public core fallback, docs-only, unknown path, map/tooling changes, module union + one-hop + deduplicated checks, changed test direct selection, unclassified new/existing tests, missing mapped test error, deleted mapped test disposition, map validation failures, map globs and browser-test node classification, `--no-browser`, JSON/text/estimates, and inventory existence.

Command: `pnpm exec tsc --noEmit`
Result: exit 0 (no TypeScript errors).

Command: `node scripts/verify-change.ts --json` in the repository
Result: exit 0, valid schemaVersion 1 JSON (working tree currently contains many parallel-agent changes, so it naturally reports full fallback and 23 modules).

## Notes / follow-ups

- `tests/verify-plan.test.ts` is a new runnable Node test. `scripts/verification-map.json` (owned by Agent A) currently does not reference it, so it is reported in `unclassifiedTests` until Agent A assigns it (for example to the `scripts/**` tooling entry's tests or a verification module).
- Execution integration (`--execute` / `verify:affected`) remains for Agent C; `planVerification` and `runCli` are ready to consume.
