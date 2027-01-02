# Independent Acceptance Review — V02 Integrated Snapshot (Agent F)

Date: 2026-12-31
Baseline: `C:/Users/ayooo/AppData/Local/Temp/octoday-v011-v02-base`
Reviewed snapshot: `C:/Users/ayooo/AppData/Local/Temp/octoday-v011-v02-final`
Scope: independent review only. No implementation files were edited; only this report was written. No full suites or builds were run; all probes were isolated temp fixtures (cleaned up).

## Verdict

**BLOCKED** (initial review; all three blocking code defects were subsequently fixed — see "Follow-up review after fixes" below)

The core V02 behaviors are largely well implemented and the focused suites pass, but the snapshot still contains: an acceptance-qualification bypass via missing/`null` selection data (explicitly forbidden by the V02 requirement), a cleanup symlink escape that can delete a path outside the OS temporary directory, a credential redaction leak on the stderr-tail boundary, and the V02 gate's required complete structured serial acceptance run on final inputs has not been performed.

## Follow-up review after fixes

**Verdict: APPROVED on the previously blocking code defects (B1, B2, B3); final V02 gate remains contingent on the complete structured serial browser acceptance currently running on the snapshot completing green on unchanged inputs.**

Re-checked by code inspection and isolated reproducers (no full suites/builds):

- **B1 fixed.** New manifests use `BROWSER_TEST_MANIFEST_SCHEMA_VERSION = 2` (`scripts/browser-test-report-shared.ts:6`, `scripts/browser-tests-core.ts:1213`). `parseSelectionRecord` now distinguishes absent (legacy) from `selection: null`, which is invalid (`scripts/browser-test-report-shared.ts:160-161`). Verifier requires a present selection for schemaVersion 2 (`scripts/browser-test-verify.ts:406-411`) and baseline preflight does the same (`scripts/browser-tests-core.ts:1863-1865`), while schemaVersion 1 legacy manifests stay accepted (updated legacy test sets schemaVersion 1). Re-ran the exact B1 reproducer on the new selected all-files run (schemaVersion 2): missing selection -> verifier `ok=false` with `selection_invalid`, preflight exit 2 (`selection_invalid`); `selection: null` -> verifier `ok=false` with `selection_invalid` + `run_not_formal`, preflight exit 2 (`selection_invalid`). Residuals (non-blocking): a tampered manifest can still relabel itself schemaVersion 1 and strip selection, which is the unavoidable legacy-compatibility caveat; and `rerun-browser-failures.ts` `analyzeRun` still skips `parseSelectionRecord` when `manifest.selection` is `undefined`/`null`, so a schema-2 original manifest missing selection would not be flagged by the rerun driver (diagnostic-only path, no eligibility granted).
- **B2 fixed.** `isSafeOwnedPath()` now walks every existing path component from the real temp root, rejects any symlink/junction via `lstatSync`, and requires each component's `realpathSync` to remain inside the temp root (`scripts/test-resource-registry.ts:38-70`). Re-ran the junction reproducer: sweep now reports `skipped: [{ reason: "path contains a symbolic link or junction" }]`, `removed: []`, and the outside `precious.txt` remains intact. The new junction regression test (`tests/test-resource-registry.test.ts:70`) passes.
- **B3 fixed.** `readStderrTail()` now reads only the bounded last 128 KiB using `openSync`/`fstatSync`/`readSync`, redacts before truncating to the final 4096 chars (`scripts/browser-tests.ts:31-63`), and closes the fd. Re-ran the 5000-char bearer reproducer: tail length 3794, starts `Authorization: [REDACTED]`, no `S` fragment, no raw `Bearer`; updated fault test with the 5000-char bearer token passes.
- **Rerun `diagnostics.filesFailed` fix confirmed statically:** `readFailedFileList` now accepts `unsafePaths`/`where` and records non-normalized paths (`scripts/rerun-browser-failures.ts:485-515,959`); manifest schemaVersion 1 and 2 are accepted (`:203`). `test:browser:selected` now passes `--selection-origin explicit` so running it without `--file` fails usage instead of silently running a full formal baseline (still undocumented).
- **Targeted tests run (before the instruction to stop running tests):** `tests/browser-test-v02-selection.test.ts`, `tests/browser-test-v02-faults.test.ts`, `tests/test-resource-registry.test.ts` -> **16 passed, 0 failed** (including new missing/null-schema-2 and junction cases). The running full structured serial acceptance was not inspected or waited on.
- All other non-blocking findings from the initial review remain as recorded; none blocks acceptance. No previously reported blocking defect remains unfixed.

## Blocking defects

### B1. Missing or `null` selection data is treated as a legacy manifest and can grant formal eligibility

Requirement (`verification-efficiency.md:58`): "A selected invocation stays non-formal even if it names every file... Missing or inconsistent new scope data must not grant eligibility. Test old and new schema handling."

Locations:
- `scripts/browser-test-report-shared.ts:160` — `if (raw === undefined || raw === null) return { present: false, ... }`: both an absent key and an explicit `"selection": null` are treated as legacy absence.
- `scripts/browser-test-verify.ts:613` and `:673` — selection/formality checks only run when `manifest.selectionPresent` is true (`:613` in `assessRunFormality`, `:673` in `assessBaselineManifest`).
- `scripts/browser-tests-core.ts:1858-1866` — baseline preflight only rejects selection when `selectionResult.present` and non-eligible.
- `scripts/browser-test-report-shared.ts:5` — manifest/report schema version is still `1`, so new manifests cannot be distinguished from pre-V02 legacy manifests; the requirement's "new schema handling" distinction does not exist.

Reproducer (isolated fixture using the real snapshot scripts):
1. Run full serial baseline (`status 0`).
2. Run explicit all-files selection: `--mode serial --file tests/browser/alpha.spec.ts --file tests/browser/beta.spec.ts --out selected`; observed `selection.source=explicit`, `fullSuite=true`, `acceptance.qualified=false`, `formalEquivalence=false`.
3. Clone `selected` and set `acceptance = { mode: 'formal', formalEquivalence: true, qualified: true, ... }` (the same "forged acceptance" scenario the V02 tests already treat as in scope).
4. In one clone delete `selection`; in another set `"selection": null`.
5. Run verifier with explicit `--formal` against the full baseline, and runner preflight with `--baseline clone`.

Observed:
```
verify forged-missing: ok true formal true reasons [] errors []
preflight forged-missing baseline status 0
verify forged-null: ok true formal true reasons [] errors []
preflight forged-null baseline status 0
verify forged-missing --formal: ok true equivalent true comparison formal verdict equivalent errors []
```
Removing or nulling `selection` removes the only selected-scope defence: preflight accepts the selected all-files run as a formal baseline, and the verifier reports `equivalent: true` for explicit `--formal`. This is acknowledged as a residual in `v02-runner.md` §8, but it directly violates the quoted requirement and the gate that selected all-files invocations stay non-formal. Fix by versioning/marking new manifests (or requiring selection for schemaVersion >= 2) and always rejecting explicit `selection: null` as malformed, while keeping legacy schema manifests readable under existing checks.

### B2. Resource-registry sweep can delete unrelated targets outside the temp directory through a symlink/junction parent

Locations:
- `scripts/test-resource-registry.ts:29-50` — `within()` compares lexical paths only (`:29-32`); `isSafeOwnedPath()` calls `lstatSync(candidate)` only on the final component (`:43-45`).
- `scripts/test-resource-registry.ts:75-121` — sweep runs `rmSync(record.path, { recursive: true, force: true, maxRetries: 5 })` at `:117`.

If an intermediate component of `record.path` is a symlink/junction resolving outside the OS temp directory, `lstatSync` follows the parent and sees a normal directory, so the path passes validation and `rmSync` recursively deletes the target outside the temp root. This also exposes the inconsistency with `tests/support.ts`'s `trackOwnedDirectory()`/`validateOwnedDirectory()`, which resolves `realpath` — the duplicated safety logic is not equivalent.

Reproducer (Windows junction created inside temp dir pointing to a sibling directory outside temp dir):
```
tempRoot= C:\Users\ayooo\AppData\Local\Temp
recordPath= C:\Users\ayooo\AppData\Local\Temp\octoday-review-symlink-...\link\target
outside= C:\Users\ayooo\AppData\Local\octoday-review-outside-...
exists before= true
sweep= {"examined":1,"removed":["...\\link\\target"],"absent":[],"skipped":[],"errors":[]}
precious exists after= false
outside/target exists after= false
```
Expected by `v02-runner.md` §5: "Only recorded resources owned by the matching run and shard under the OS temporary directory are removed; no unrelated processes or paths are touched or killed." Fix: canonicalize/realpath the candidate and its existing parent chain and require containment in `realpath(tmpdir())` before removal (and treat a symlink/junction parent as skipped/error).

### B3. Credential redaction runs after 4096-byte slicing of shard stderr, leaking a secret suffix into `manifest.json`

Location: `scripts/browser-tests.ts:31-43` (`readStderrTail`): reads the full file, slices `buffer.subarray(buffer.length - 4096)` (`:36`), and only then calls `redactSensitiveText(slice.toString('utf8'))` (`:38`).

A credential whose key/prefix (`token=`, `Bearer `) is before the last 4096 bytes and whose value crosses the boundary is cut mid-value; redaction patterns no longer match, so secret bytes are written to `shards[].diagnostics.stderrTail` in `manifest.json`. The H4 reporter correctly redacts before truncating in JSONL; the runner tail does the opposite. Also, reading the entire stderr file into memory is unbounded.

Reproducer (isolated fixture; custom reporter writes `Bearer ` + 5000 `S` chars + newline + 3500 `x` chars to stderr, selected diagnostic run):
```
status 0
tail length 4096 contains S fragment: true contains Bearer: false
tail head: "SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS"
```
Displayed stderr `diagnostics.stderrTail` contains unredacted token material. Fix: read a bounded window, redact before slicing (with margin/line awareness), or redact the full stream before taking the bounded tail.

## Blocking verification/process gap

- The V02 gate requires "After changing runner semantics, run a complete structured serial acceptance on the final inputs" (`verification-efficiency.md:63`). This snapshot has no such run; `v02-runner.md` §8 explicitly says it is still required. This review was restricted to focused tests and cannot substitute for it.
- Gate injection coverage is incomplete for `duplicate assignment` in the rerun driver (only an existing verifier test covers duplicate file assignment; no rerun-driver fixture for duplicate shard assignment) and there is no runner-level `stale build` injection test.

## Non-blocking findings

1. **Rerun driver drops unsafe paths in top-level `shards[].diagnostics.filesFailed`.** `scripts/rerun-browser-failures.ts:954` reads the list without path validation, and `:1285-1286` `continue`s on a non-normalized path without recording it in `unsafePaths` (unlike `runCompleteState.filesFailed` at `:929-934` and report-side `filesFailed` at `:1260-1263`). This contradicts the driver's declared policy that unsafe paths anywhere in diagnostics refuse safe selection (exit 3). The value is never executed/passed; fix by routing through the same validation.
2. **Verifier selected strictness trusts the manifest's self-declared `acceptance.mode`.** `scripts/browser-test-verify.ts:1219-1223` derives `diagnosticAcceptance` from `manifest.raw.acceptance.mode === 'diagnostic'` to decide whether skipped/TODO cases are errors. A forged selected manifest that flips `acceptance.mode` to `diagnostic` downgrades skip/TODO to warnings (it still cannot become formal). Derive diagnostic semantics from a trusted lifecycle/mode marker instead of the same acceptance record being validated.
3. **Input identity omits the new resource registry helper.** `scripts/browser-tests-core.ts:978-987` `captureSourceInputs()` hashes only `tests/support.ts` and files with prefixes `browser-test`/`tests/browser-test`; `scripts/test-resource-registry.ts` (imported by `tests/support.ts`) is not in the source digest or rerun input comparison.
4. **`sameInputs` is effectively always false for real manifests.** `scripts/rerun-browser-failures.ts:803,833,840` marks `pnpm`, `browser.version`, and `git.head` unverified whenever present, and real runner manifests always include them. Conservative (does not claim equivalence) but makes `sameInputs=true` unreachable.
5. **macOS temp-root path mismatch.** `tests/support.ts:120-137` (`validateOwnedDirectory`) checks the lexical `resolved` path plus `realpath` against the realpath temp root; on macOS `/var/...` vs `/private/var/...` makes direct callers passing `mkdtemp(join(tmpdir(), ...))` rejected even when the real path is inside. Current `harness()` uses `realpath(tmpdir())`, so actual callers pass.
6. **Selected dry-run emits misleading `acceptanceMode`.** `scripts/browser-tests.ts:457` outputs `acceptanceMode: options.diagnostic ? 'diagnostic' : 'formal'` even for selected runs, whose actual manifest is non-formal (`qualified=false`, `formalEquivalence=false`).
7. **Duplicated parsing/safety logic.** `rerun-browser-failures.ts`'s `readStateLists`/`readDiagnosticsLifecycle` re-encodes report/diagnostics schema already parsed by `scripts/browser-tests-core.ts:1299-1426` (`readShardReportState`); `tests/support.ts` duplicates registry path safety with different semantics (root cause of B2 inconsistency). Drift risk, not duplicate execution.
8. **Undocumented package scripts.** `package.json` adds `test:browser:selected` (same as serial; with no `--file` it runs the full suite as a qualified formal baseline) and `test:browser:rerun`; `docs/development.md`/agent docs were not updated and `docs/system-optimization/verification-efficiency.md` remains `Status: Planned`.
9. **Rerun cannot pass a spec filename starting with `--`.** `scripts/rerun-browser-failures.ts:1651-1659` emits `--file`, then the path; `parseCli` rejects a value starting with `--` (`scripts/browser-tests-core.ts:141`). Edge case; `--file=<path>` or relaxed value handling would fix.
10. **Line-ending churn in U1 file.** `src/styles/run.css` is normalized from mixed CRLF/LF to LF, yielding a 3187-line diff for a ~5-line CSS change; obscures review but behaviorally harmless. (Other baseline→snapshot browser-spec diffs are the concurrent Select-component migration with equivalent assertions.)
11. **H1-H3 documented residual limits are acceptable for this scope:** abrupt native death cannot run JS hooks (outer sweep covers recorded paths); bounded browser close/app stop can leave an underlying hung operation after reporting; grandchildren/Playwright profiles are not tracked; direct `serve`/`harness` call sites outside `browserHarness` still sequence cleanup.

## Assessment by requested area

- **Acceptance qualification (selected/all-files/rerun/legacy/malformed/forged/--formal):** Normal selected/all-files/rerun paths are forced non-formal in runner finalization, abort handling, `validateBaseline`, and verifier; malformed selection with a present object is rejected; `--formal` with selected input fails `run_not_formal` / `baseline_selected`; legacy manifests remain readable. Blocked by B1 (missing/`null` selection plus forged acceptance fields grants formal equivalence); the selected-scope requirement depends on a manifest field that can be omitted without schema differentiation.
- **Duplicate executors / duplicated parsing:** No duplicate executor: rerun invokes the single `browser-tests.ts`; selection parsing/eligibility and report inspection are shared. Some duplicated state/diagnostics and path-safety logic (non-blocking items 1, 7), and B2 stems from inconsistent duplication.
- **Rerun argument injection / shell execution:** Clean. Argument arrays built from discovery-validated normalized paths; `spawnSync(..., { shell: false })`; embedded manifest/report `command` and `verify.command` are never executed (test with marker file passes).
- **Old manifest / full / diagnostic command compatibility:** Full serial dry-run works (`53/53` files, `selection.source=full`); old V01 manifest (no `selection`, relocated absolute report path) is read via canonical in-run report; legacy baseline accepted by preflight/verifier per tests; diagnostic selected semantics preserve soft skip/TODO warnings and non-formal.
- **Wrong success on failure modes:** Selected non-diagnostic runner fails on assertion failure, skip, TODO, cancellation, timeout, crash without summary, missing/truncated report, nonzero exit/signal, cleanup/resource cleanup failure, and timeout abort (`124`, `complete=false`). Assigned-not-started is caught by the verifier (`file_events_missing`), so the full run fails via verification; the runner shard itself does not independently fail on lifecycle gaps (non-blocking defense-in-depth note). Crashed/missing summaries are not treated as success. Rerun conservatively selects uncertain/corrupt/not-started/cleanup-failed files and never launches when no targets.
- **Cleanup safety (unrelated targets, PID reuse, path/symlink escape, idempotence, lost errors):** No PID-based killing or scanning; sweep matches `runId`/`shardId`; repeated sweeps idempotent; skip/error entries become blocking cleanup records and fail verification; `support.ts` async cleanup is concurrency-safe/retryable and records errors. Blocked by B2 (symlink-parent escape outside temp root). Lost-error handling is good (`combineCleanupErrors`, `runCleanupChain` AggregateError); `removeResourceRecord` silently swallows failures (minor).
- **Log redaction/bounds / report command non-execution:** H4 reporter redacts before truncating, bounds per-record/per-file/run budgets, records metadata, and does not execute report data. Runner stderr tail is bounded but reads full file and redacts after slicing: blocked by B3.
- **Test weakening / sleeps / retries:** No retries, no new fixed sleeps, no timeout increases, no `.skip`/`.only` additions, original assertions retained in U1/T1/T2 tests; U1 adds a viewport regression loop; T2 preserves the failing 3-way run log. Non-UI browser test diffs are the concurrent Select-component migration (`chooseSelectOption`/`selectedOptionValue`), assertions preserved. H4/fault tests use timers only inside fixture specs to simulate timeout/cancel.
- **U1/T1/T2/H1-H4 causes:** U1 addresses the confirmed sticky-toolbar covering the summary below 240 px output height via size container query, keeping sticky behavior/layout height on taller viewports; probe matrix and regression viewport loop added. T1 waits for dialog entrance animations before the two `boundingBox()` reads and keeps alignment/x-order assertions. T2 waits for loaded `.todos-doc` list and observable `aria-expanded` states before click/assertions; documented remaining product nuance (filter enabled before docs load) is outside the test fix. H1 registers harness ownership before fallible setup and preserves original + cleanup errors; H2 validates owned dirs, records run/shard ownership, installs once-only exit/signal hooks for owned children/dirs; H3 isolates cleanup steps, bounds browser close/app stop, makes `serve().stop` idempotent; H4 separates observed Node facts from classification, adds missing-summary/run-complete state evidence, and bounds/redacts logs. Fixes address observed causes.
- **Module coupling:** Scripts dependency graph is acyclic (`report-shared` ← core/verifier/reporter/rerun; core ← runner/rerun; registry ← runner/support); shared report contract is used appropriately, though `rerun` importing `core` couples the driver to a large runner module and duplicates some diagnostics parsing. Product change is only U1 CSS; no product module coupling introduced by V02 tooling.

## Commands and results (snapshot only; no full suites, no build)

| Command | Result |
| --- | --- |
| `node --test --test-concurrency=1 tests/browser-test-v02-selection.test.ts tests/browser-test-v02-faults.test.ts` | 12 pass, 0 fail (43.3 s) |
| `node --test --test-concurrency=1 tests/test-resource-registry.test.ts tests/support-cleanup.test.ts` | 15 pass, 0 fail (1.0 s) |
| `node --test --test-concurrency=1 tests/browser-test-rerun.test.ts` | 14 pass, 0 fail (12.6 s) |
| `node --test --test-concurrency=1 tests/browser-test-h4-diagnostics.test.ts` | 5 pass, 0 fail (1.6 s) |
| `node --test --test-concurrency=1 tests/browser-test-runner.test.ts tests/browser-test-verify-cli.test.ts tests/browser-test-cli.test.ts tests/browser-test-report.test.ts` | 68 pass, 0 fail (91.2 s) |
| `node scripts/browser-tests.ts --mode serial --dry-run` | exit 0; 53/53 files; `selection.source=full`, `fullSuite=true` |
| Isolated junction/symlink sweep reproducer | `removed: [...\link\target]`; outside `precious.txt` deleted (B2) |
| Isolated missing/`null` selection + forged acceptance reproducer | verifier `ok true`, `formal true`, `equivalent true`; preflight status 0 (B1) |
| Isolated stderr-tail redaction reproducer | 4096-char tail contains `SSSS…` suffix; `Bearer` prefix absent (B3) |

Cleanup: all review fixtures/scripts were created under the OS temp directory and removed; no live-repository files were touched.


## Integrated-main final addendum

The blockers found in this initial/follow-up review were fixed before integration: manifest schema 2 requires selection, `selection: null` is invalid, schema 1 remains legacy-compatible; owned-path cleanup validates every component and rejects junction/symlink escapes; stderr tails are bounded and redacted before truncation. The integrated main workspace also adds the P0 attention reflow fix, T01 snapshot dependency guard, dynamic source-input identity, rerun scope validation, selected-strict qualification output and native regression cleanup.

A separate independent reviewer inspected the integrated main workspace and found no blocking code defects; see [final independent review](final-independent-review.md). Final complete acceptance on the integrated main workspace passed: 776/776 regression tests and formal serial browser run `20261231T144100Z-6ff666aa` (53 files, 123 cases, qualified=true). Historical reruns of the two recorded failures passed as selected-strict non-formal runs with original artifacts unchanged. This addendum supersedes only the pending-acceptance status of the earlier follow-up; the original findings and their evidence remain preserved above.
