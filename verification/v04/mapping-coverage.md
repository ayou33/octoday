# V04 Verification Map Coverage

Date: 2027-01-01. Scope: `scripts/verification-map.json` and this coverage report only. No product behavior, test file, runner script, developer guide, or in-app help was changed.

## Result

The map is valid JSON with version 1, 23 module entries, 53 `publicCore` patterns, 8 `tooling` entries, 4 documentation roots, and 247 module source patterns.

| Test class | Current runnable files | Matched | Unclassified |
| --- | ---: | ---: | ---: |
| `tests/*.test.ts` | 119 | 119 | 0 |
| `verification/collaboration/*.test.ts` | 11 | 11 | 0 |
| `tests/browser/*.spec.ts` | 53 | 53 | 0 |
| **Total** | **185** | **185** | **0** |

Node regression coverage is 132/132 files (121 repository tests plus 11 collaboration verification tests), including 21 tooling/validation-tool tests. Of those 132, 113 match at least one module `nodeTests` pattern and 19 are tooling-only validation tests; tooling-only tests cover the browser test runner/reporter/verifier/rerun and V02/V03/V04 support, regression runner and cleanup, style baseline, documentation language and module index, and public architecture contracts. All 11 collaboration verification tests are assigned through `verification/collaboration/*.test.ts` in the `iteration-collaboration` module.

Every current browser spec is assigned to at least one module; 19 specs intentionally overlap relevant modules (for example task creation/review, collaboration knowledge, storage page, language-sensitive flows, and project/workspace sharing). All referenced test and source patterns match at least one current file, and every `related` ID resolves to a defined module.

Every current file under `server/`, `shared/`, `src/`, `scripts/`, the root build/config inputs, and `todos.html` matches either a module `source` pattern or a `publicCore` pattern (0 unclassified source/config files in the validation pass). Documentation-only paths are listed under `docs`.

## Module coverage

Counts below are distinct current test files per module; overlapping assignments are intentional for cross-module behavior.

| Module | Node files | Browser specs | Checks |
| --- | ---: | ---: | --- |
| `knowledge-reuse` | 11 | 11 | build, style, i18n |
| `experiences` | 2 | 4 | build, style, i18n |
| `project-history` | 7 | 2 | build, style, i18n |
| `iteration-collaboration` | 17 | 3 | build, style, i18n |
| `workspace-mcp` | 3 | 3 | build, style, i18n |
| `engine-mcp` | 6 | 5 | build, style, i18n |
| `agent-resource-access` | 6 | 6 | build, style, i18n |
| `web-login` | 6 | 4 | build, style, i18n |
| `execution-results` | 20 | 13 | build, style, i18n |
| `execution-efficiency` | 3 | 2 | build, style, i18n |
| `instructions` | 2 | 4 | build, style, i18n |
| `todos` | 2 | 1 | build, style, i18n |
| `projects` | 8 | 3 | build, style, i18n |
| `storage` | 3 | 1 | build, style, i18n |
| `engines` | 8 | 3 | build, style, i18n |
| `task-execution` | 7 | 5 | build, style, i18n |
| `notifications` | 3 | 1 | build, style, i18n |
| `plans` | 6 | 2 | build, style, i18n |
| `prompt-templates` | 1 | 1 | build, style, i18n |
| `pipeline-templates` | 2 | 2 | build, style, i18n |
| `preferences` | 2 | 1 | build, style, i18n |
| `i18n` | 1 | 1 | build, style, i18n |
| `workbench-shell` | 0 | 1 | build, style, i18n |

The 11 original module IDs from `docs/features/README.md` are kept unchanged: `knowledge-reuse`, `project-history`, `iteration-collaboration`, `workspace-mcp`, `engine-mcp`, `agent-resource-access`, `web-login`, `execution-results`, `execution-efficiency`, `instructions`, `todos`. The remaining 12 IDs are clear core areas: `experiences`, `projects`, `storage`, `engines`, `task-execution`, `notifications`, `plans`, `prompt-templates`, `pipeline-templates`, `preferences`, `i18n`, `workbench-shell`.

## Fallback and widening policy

- `publicCore` triggers full fallback for shared storage/migrations/transactions, central HTTP routing and SSE delivery, management authentication/access and credential storage, workflow orchestration and prompt assembly, common protocols/schemas, build/dependency configuration, shared test harness/fixtures, and verification map/runner/verifier scripts.
- Global stylesheet entry, tokens, base elements, shared layout, responsive rules, utilities, and the cross-feature `src/styles/views.css` widen checks through `publicCore`. Feature styles remain with local modules: `run.css` (execution results), `plans.css` (plans), `help.css`/`about.css` (i18n/help), `rich-text.css` (instructions), `task-notifications.css` (notifications), `engine-mcp.css` (engine MCP), `model-fields.css` (engines), `workspace-mcp-guide.css` (workspace MCP), and `todos-page/todos.css` (todos).
- Global interface paths `src/i18n/**` and help/about views map to the `i18n` module with the `i18n` check and `tests/browser/language.spec.ts`; the unit coverage is `tests/i18n.test.ts`.
- Documentation roots are explicit in `docs`; documentation language, README-linked translation, module index, link/anchor, and style-baseline guards are selected through `tooling`.
- The only documentation-only edit path is the `docs` list plus `README.md`, `README.zh-CN.md`, and `AGENTS.md`. Those paths do not require product fallback, but their validation tooling runs where applicable.

## Validation performed

- JSON parse check: `node -e "JSON.parse(require('fs').readFileSync('scripts/verification-map.json','utf8'))"` passed.
- Coverage check with the supported simple `*`/`**` matcher: 132/132 Node test files classified, 53/53 browser specs classified, 0 unclassified tests, 0 empty referenced test/source patterns, and all `related` IDs valid.
- Source classification check: 0 unclassified current files under `server/`, `shared/`, `src/`, `scripts/`, and root build/config inputs.

## Maintenance guidance

1. Update `scripts/verification-map.json` in the same change whenever a test is added, moved, renamed, or retired, or when ownership of a source path changes. Test owners maintain their module entries and one-hop `related` links; keep IDs stable and reuse existing module IDs where the responsibility matches.
2. Add new runnable `tests/*.test.ts` and `verification/collaboration/*.test.ts` files to the owning module `nodeTests` (or `tooling.tests` for validation tools); add new `tests/browser/*.spec.ts` files to every relevant module `browserTests`. Cross-module contracts should appear in the related module lists rather than inventing a blanket `tests/**` or `src/**` fallback.
3. Retired tests must be removed from the map with an explicit disposition in the change record; do not leave stale patterns. The map intentionally has no catch-all test glob, so an unclassified new test is visible and must be handled before merging.
4. Keep `publicCore` conservative and specific: add a central file only with a concrete reason, and update the reason when the responsibility moves. Do not route ordinary feature paths through public core merely for convenience.
5. Keep global style/token/layout and global interface changes on their widening paths. Feature styles and feature UI copy should stay on local modules with the appropriate `build`, `style`, and `i18n` checks.
6. Re-run JSON parsing and the coverage/empty-pattern validation after any map edit; report new unclassified tests, always select changed runnable tests, and require a disposition for removed tests. Update this report's counts when the inventory changes.
