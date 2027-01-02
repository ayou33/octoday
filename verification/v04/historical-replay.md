# V04 Historical Replay: Path-Scope Selection Accuracy

Date: 2027-01-01. Status: Completed. Scope: historical replay of the affected-verification planner on the 40 most recent non-merge commits ending at `442d5d1`. This report owns only `verification/v04/historical-replay.{md,json}` and `verification/v04/raw/replay/`; no code, test, map, or documentation file was modified.

Historical replay validates path-scope selection accuracy only. It does not execute historical tests, builds, or services, and it does not establish that old tests would pass at those commits. Expectations were recorded from `git show --stat`/diffs and module responsibilities in [expectations.json](raw/replay/expectations.json) before running the planner for each commit.

## Sample and method

- Tip: `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845`. 40 most recent non-merge commits sampled; 40 available; oldest sampled `5f812f56b5c75e60b22f58af49bbea73d1cc5615`. Repository has 329 non-merge commits reachable from the tip; no merge commit appears in the sample.
- For every commit: inspected `git show --stat`/diff, recorded concrete necessary human checks, then ran `node scripts/verify-change.ts --commit <sha> --json`. Plans are preserved per commit in `verification/v04/raw/replay/<sha>.plan.json`; pre-related-trim plans are in `plans-before-related-trim/` and pre-verify-test-map plans in `plans-before-map-update/`.
- Planner was read-only and exited 0 for all 40 valid refs. One mistyped SHA initially returned `INVALID_REF` (exit 2), confirming invalid-ref handling; the typo was corrected.
- Map snapshots during replay: start `1ed6a507...`; after another agent added V04 planner tests to tooling `e418aaa1...`; after module `related` lists were trimmed except `knowledge-reuse -> experiences`: `9a95239d35e0b6ad71f2b89db45210dde58a2d469e21c67ded05ee352017b6f4`. Final statistics use the trimmed map. The replay was then re-run against the V04.1 planner (`scripts/verify-change.ts` SHA-256 `8ea7eef1656960ade46a27d8fbfe85c4fdbaa4cb6297a89877abff0651f1223d`, same map) using the unchanged saved expectations; before-V04.1 plans/metrics are preserved under `raw/replay/plans-before-v041/` and `raw/replay/*.before-v041.json`.

## Results (final trimmed map)

| Metric | Result |
| --- | ---: |
| Samples | 40 |
| Evaluated / unjudged | 40 / 0 |
| Necessary human checks matched | 207 / 207 |
| Missed necessary checks | 0 |
| Uncertain file checks matched separately | 52 / 53 |
| Uncertain notes (coverage/dependency limitations) | 11 |
| Full fallback | 22 / 40 (55.0%) |
| Full fallback trigger: publicCore only / both publicCore+unmatched / unmatched only | 19 / 2 / 1 |
| Total selected test-file occurrences | 4,356 (avg 108.9/commit) |

Fallback rate by class:

| Class | Commits | Full fallback | Rate |
| --- | ---: | ---: | ---: |
| Docs-only | 6 | 0 | 0% |
| Tests/tooling/translation | 7 | 6 | 85.7% |
| Feature/fix/UI/logic (ordinary module) | 27 | 16 | 59.3% |

Uncertain miss detail: after trimming related lists, `tests/browser/engines-view.spec.ts` is no longer selected for `5f812f5`; it was recorded as an uncertain (not necessary) shared-CSS regression check. No necessary check is missed.

### V04.1 planner re-run

Re-running all 40 commits against the V04.1 planner (same map and unmodified expectations) left every headline result unchanged: necessary checks 207/207 matched with 0 missed, full fallback 22/40 (55.0%; 19 publicCore only, 2 both, 1 unmatched only), uncertain file checks 52/53, and over-selection 273 selected / 230 extra (84.2%) on the 11 non-doc non-full feature commits. All changed runnable tests remain selected (0 omissions).

The V04.1 planner changes are visible in plan fields rather than selected-scope unions: 22 explicit test entries were added to `nodeTests`/`browserTests` (5 x `tests/i18n.test.ts`, 5 x `tests/browser/language.spec.ts`, and 12 documentation tests across the 6 docs-only commits), and 33 commits had commands consolidated by removing the separate i18n command. Checks changed in 0 commits because no sample commit had browser tests without build before or after V04.1; `--out` protection and unborn-HEAD behavior are not exercised by fixed-SHA historical commits.

### Final P0-1/P1-1 planner re-run

Re-running all 40 commits against the final planner (SHA-256 `923fc3d3ca2b0fe5084e4c1660655f7b4069e4716a143b20259f1812a9a8a7c7`, same map and unchanged expectations) produced **0 selection changes, 0 check changes, 0 command changes, and 0 test omissions**: necessary checks remain 207/207 matched (0 missed), full fallback remains 22/40 (55.0%; 19 publicCore only, 2 both, 1 unmatched only), uncertain file checks remain 52/53, and over-selection remains 273 selected / 230 extra (84.2%) on the 11 non-doc non-full feature commits. The only plan-field change is one informational warning on each of the 40 plans: the base verification map is absent at the parent commit, so the planner uses base test-inventory fallback and retains deleted-test gaps.

### Coverage-fix planner re-run

Re-running all 40 commits against the coverage-fix planner (SHA-256 `f2354f84930e99bb25949ef2ea43bcdf0a7e9279a0e7fb179ecdf9fc9363fb85`, same map and unchanged expectations) produced **0 changed plans**: all 40 plan JSON objects were identical to the pre-coverage-fix plans. Necessary coverage remains 207/207 (0 missed), full fallback remains 22/40 (55.0%; 19 publicCore only, 2 both, 1 unmatched only), uncertain file checks remain 52/53, over-selection remains 273 selected / 230 extra (84.2%), and there are 0 selection, check, command, or test-omission changes.

### Ordinary-module fallback investigation

The 59.3% feature-module fallback rate exceeds the 30% investigation threshold and is unchanged by related-list trimming. It is driven by conservative path classification, not by unmatched ordinary module files:

- 15 of 16 feature-module fallbacks contain at least one `publicCore` match; 1 (`dbbd9f3`) is full fallback only because of unmatched `verification/resource-access/real-engine-probe.ts`.
- Commits touching only non-publicCore module paths: 0/11 fall back (0%).
- Using the V04 sample's example core-path list (source-touching but not touching that listed subset): 4/13 fall back (30.8%).
- Main contributors: `server/http/api.ts` (7 commits), `server/storage/index.ts` (5), `src/styles/views.css` (5), `server/storage/migrations.ts` (4), `tests/support.ts` (4), `shared/http-errors.ts` (4), `shared/contracts.ts` (3), `src/styles/layout.css` (3), `package.json` (3), `server/index.ts` (3), `server/run/workflow.ts` (3), `server/run/workflow-context.ts` (3). Shared test fixtures (`tests/fixtures/**`) and package/lock changes also trigger conservative fallback.

### Over-selection (after related-list trim)

Across the 11 non-doc, non-full-fallback feature commits, 273 test files were selected against 43 necessary test-file expectations: 230 extra test files (84.2%), average 24.8 tests per commit. Before the trim this was 781 selected / 738 extra (94.5%), average 71.0. Examples after trim:

| Commit | Change | Necessary checks | Selected tests |
| --- | --- | ---: | ---: |
| `442d5d1` | `src/styles/run.css` only | 1 | 36 |
| `8d2b95a` | `server/knowledge-suggestions.ts` only | 1 | 29 |
| `e3458fa` | collaboration paging | 6 | 24 |
| `1c6ab14` | collaboration UI boundary | 4 | 25 |
| `405acdc` | access/approval UI+logic | 10 | 56 |
| `d1454ad` | inbox/delivery UI+logic | 9 | 44 |

Remaining causes: module test lists are broad (e.g. `execution-results` has 20 Node + 13 browser tests for a single CSS change); the remaining `knowledge-reuse -> experiences` related link adds experiences tests; module checks always add `build`, `style`, and `i18n` (the i18n check adds `tests/i18n.test.ts` and `tests/browser/language.spec.ts` even when no interface copy changed). Style check was selected without CSS changes in 6 non-full commits; i18n check was selected without i18n files in 5 non-full commits.

### Full fallback reasons

Full fallback is conservative as designed: publicCore, package/build config, shared test harness/fixtures, browser-test tooling, and unmatched paths. It selects all 185 current runnable tests (132 Node + 53 browser) and `pnpm build`, i18n tests, `pnpm style:check`, `pnpm test`, and `pnpm test:browser:serial`.

### Missing historical paths

Ten unique historical paths were unmatched and forced conservative fallback:

- `verification/collaboration/REPORT.md`
- `verification/resource-access/real-engine-probe.ts`
- `verification/t01/batch5-analysis.md`
- `verification/t01/formal-acceptance.md`
- `verification/t01/independent-final-review.md`
- `verification/t01/inventory.json`
- `verification/t01/inventory.md`
- `verification/t01/results.md`
- `verification/t01/review-batch4-followup.md`
- `verification/t01/review.md`

Affected commits: `2c792c8` (9 unmatched, already full from script tooling), `0f2467f` (8 unmatched, already full from package/scripts), and `dbbd9f3` (1 unmatched, sole cause of full fallback). By contrast, `verification/collaboration/*.ts`, `verification/engine-mcp/**`, `verification/web-login/**`, and `verification/t01/independent-final-review.ts` are mapped.

Current working-tree unclassified tests before the first map update: `tests/verify-plan.test.ts` and `tests/verify-execution.test.ts`; after the map update: none.

### Renamed and deleted disposition

- Renames: 0 in the sample; the planner's rename path handling was not exercised.
- Deleted files: 3 documentation files in `2c792c8` (`docs/configuration.en.md`, `docs/development.en.md`, `docs/task-workflows.en.md`). Each is preserved with status `deleted` and classified through `docs/**` tooling; docs tests are selected.
- Deleted runnable tests: none; `deletedTests` was empty and no disposition warnings occurred. The deleted/renamed test disposition code path is not exercised by this sample.

### Map updates during replay (before/after)

1. Verify-test map update (other agent): added `tests/verify-plan.test.ts` and `tests/verify-execution.test.ts` to `scripts/**` tooling. Unclassified tests 2 -> 0; `458f424` node tests 50 -> 52; all other selections unchanged; full fallback 22/40 and missed necessary 0 unchanged.
2. Related-list trim (other agent): all module `related` lists trimmed except `knowledge-reuse -> experiences`. Effects: module counts reduced in 29/40 commits; total selected test occurrences 4,864 -> 4,356 (-508); non-full average selected tests 44.1 -> 15.9; non-doc non-full selected tests 781 -> 273; extras 738 -> 230 (94.5% -> 84.2%); necessary matches 207/207 and missed 0 unchanged; full fallback 22/40 unchanged; uncertain file matches 53 -> 52 (`engines-view.spec.ts` for `5f812f5` no longer selected). The replay agent did not edit the map.

## Representative categories covered

UI, pure logic, style, i18n, resources, task creation, attention, execution details, shared types, storage, auth, workflow, tests themselves/helpers, build config, docs, and delete/rename coverage are represented across the 40 commits (see `perCommit[].categories` in [historical-replay.json](historical-replay.json)).

## Coverage gaps not caused by planner selection

- `336b7df`: Windows WinRT/AUMID notification script changed with no test asserting the new script details; existing notification tests are selected.
- `911097f`: `TaskQuality` UI changed without a browser test asserting it; full fallback selects all browser tests but no test targets this component.
- `2c792c8`: log/error strings in several standalone scripts were translated without dedicated tests.
- README-only prose changes are not asserted by docs tests (governance/link checks only).

## Remaining recommendations to main (map/planner not edited by replay)

1. Narrow broad module test lists or split large modules (`execution-results`, `knowledge-reuse`) so a single CSS/logic change does not run dozens of unrelated tests; verify whether the remaining `knowledge-reuse -> experiences` related link is still needed.
2. Make standard checks path-sensitive: run style only for style changes and i18n checks only for locale/help changes instead of every module's checks.
3. Map the unmatched verification artifacts (reports, inventory, resource-access probe) as docs/tooling or owning-module artifacts so they do not force full fallback, or explicitly document verification artifacts as conservative fallback triggers.
4. Revisit broad publicCore contributors that make ordinary feature edits full-fallback: `src/styles/views.css`, `src/styles/layout.css`, `src/components/ui.tsx`, shared fixtures, and dependency files; keep conservative fallback where justified.
5. Re-run this replay after any further map/planner changes; current V04 planner tests are mapped and unclassified tests are zero.

## Evidence

- [historical-replay.json](historical-replay.json) — structured results and per-commit table.
- [raw/replay/expectations.json](raw/replay/expectations.json) — pre-planner human expectations for all 40 commits.
- [raw/replay/final-metrics.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/replay/final-metrics.json) and [raw/replay/analysis-summary.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/replay/analysis-summary.json) — final metrics.
- `raw/replay/plans-before-related-trim/` and `raw/replay/final-metrics.before-related-trim.json`, `analysis-summary.before-related-trim.json` — metrics before the related-list trim.
- `raw/replay/plans-before-v041/` and `raw/replay/final-metrics.before-v041.json`, `analysis-summary.before-v041.json` — plans/metrics before the V04.1 planner re-run.
- `raw/replay/plans-before-final-p0p1/` and `raw/replay/final-metrics.before-final-p0p1.json`, `analysis-summary.before-final-p0p1.json` — plans/metrics before the final P0-1/P1-1 planner re-run.
- `raw/replay/plans-before-coverage-fixes/` and `raw/replay/final-metrics.before-coverage-fixes.json`, `analysis-summary.before-coverage-fixes.json` — plans/metrics before the coverage-fix planner re-run.
- `raw/replay/plans-before-map-update/` — plans before the verify-test map update.
- `raw/replay/<sha>.plan.json` — final per-commit planner JSON outputs.
- `raw/replay/map-sha-before-related-trim.txt` and `map-sha-after-related-trim.txt` — final map snapshots.
