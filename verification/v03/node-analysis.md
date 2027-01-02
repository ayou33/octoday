Pre-measurement note: the inventory below (129 files / 776 cases) was captured before the V03 browser-version measurement test was added; the final measured inventory is 130 files / 786 cases, and the browser-version test is included in all V03 Node runs.

# V03 Static Audit — Node Regression Concurrency and Discovery

Date: 2026-12-31. Scope: read-only static audit for the Node regression suite in
`Z:/Workspace/git@hub/front-day`. No tests, builds, browser commands, or source
edits were performed. The only file created is this report. Browser findings are
included only to bound discovery and shared-host scheduling; this report does not
qualify a parallel browser profile.

Sources inspected: `package.json`, `scripts/run-regression-tests.ts`,
`scripts/test-resource-registry.ts`, `tests/support.ts`,
`verification/v01/regression-baseline.md`, `verification/v01/regression-baseline.json`,
`verification/v01/raw/run-*.summary.json`, `verification/v02/README.md`,
`verification/v02/final-independent-review.md`, `verification/v02/v02-runner.md`,
`verification/v02/raw/final-commands/pnpm-test.log`,
`verification/v02/raw/final-browser-serial-2/{inputs.before.json,verify.json}`, and
`docs/system-optimization/verification-efficiency.md`. Host facts and Node's
built-in runner source were read without executing tests.

## 1. Host, runtime, and current default invocation

| Fact | Audited value |
| --- | --- |
| OS / CPU | Windows 11 Pro 10.0.26300 x64; 12th Gen Intel Core i3-12100F; 8 logical processors |
| `os.availableParallelism()` | 8 |
| Memory | 34,192,400,384 bytes total; 14,172,889,088 bytes free at audit time |
| Node / pnpm | Node `v24.15.0`; pnpm `12.5.1` |
| Git revision | `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845` on `main` |
| Working tree | Dirty; `git status --porcelain=v1` had 130 entries and SHA-256 `0d88e18110daf0115382a19d564b44386faccaed5f274c4f857854b7ed3d369d` at audit time (re-capture before runs; the tree is active) |
| Relevant environment | `NODE_OPTIONS`, `NODE_TEST_CONTEXT`, `OCTODAY_TEST_RESOURCE_DIR`, `OCTODAY_TEST_RUN_ID`, `OCTODAY_TEST_SHARD_ID` all unset in the audit shell |

Current default command:

```text
pnpm test
  -> node scripts/run-regression-tests.ts
     -> spawn(node, ['--test', 'tests/*.test.ts', 'verification/collaboration/*.test.ts'],
              stdio: 'inherit', env: {...process.env, OCTODAY_TEST_RESOURCE_DIR: <owned temp registry>})
```

Node's built-in `internal/test_runner/runner` computes the default worker limit as
`effectiveConcurrency === true ? MathMax(availableParallelism() - 1, 1) : ...`.
When `--test-concurrency` is omitted, the option value is `true`, so this host's
default is **7 concurrent test-file workers** (`max(8 - 1, 1)`), not 8 and not 4.
The flag limits test-file/root-level workers in the CLI runner; it does not bound
child processes, servers, or browsers spawned inside a test file.

The wrapper's only behavioral additions are the owned resource registry and
post-exit sweep; it does not force or override concurrency, reporters, timeouts,
or file isolation. `sweepRegressionResources` only considers records in this
invocation's `octoday-regression-*` registry and skips any group with a live
owner PID. Direct `node --test` commands do not set
`OCTODAY_TEST_RESOURCE_DIR`, so abrupt-death resource sweep is unavailable there.

Latest recorded baseline (V02 final `pnpm test`, 2026-12-31): **129 files, 776
tests, 776 pass, 0 fail/skip/todo/cancelled, exit 0, 245.1 s**, using the wrapper
above. V02 final formal browser baseline: 53 files, 123 cases, 123 passed, 774.6 s,
serial; it does not qualify a parallel browser profile.

## 2. Complete discovery inventory

### 2.1 Regression discovery (the two `pnpm test` globs)

| Population | Count | Notes |
| --- | ---: | --- |
| `tests/*.test.ts` | 118 | Top-level only; no recursive discovery |
| `verification/collaboration/*.test.ts` | 11 | Top-level only |
| **Total regression files** | **129** | All 129 currently match the wrapper's two default globs |
| Regression sorted-list SHA-256 | `b760feffcf3638aba5e9110740e10668e45a023a4fbf203fa749086edeb02a8d` | SHA-256 of sorted repo-relative POSIX paths joined by `\n` |

Compared with the V01 baseline (121 files, digest
`c3521c8f2b3e4900586dced47acac638e8340b9f7c6cf8e848f9b54e487c1b4c`), there are
no removals and eight additions:

```text
tests/browser-test-h4-diagnostics.test.ts
tests/browser-test-input-identity.test.ts
tests/browser-test-rerun.test.ts
tests/browser-test-v02-faults.test.ts
tests/browser-test-v02-selection.test.ts
tests/run-regression-tests.test.ts
tests/support-cleanup.test.ts
tests/test-resource-registry.test.ts
```

No other `*.test.ts` files exist outside these two globs in the repository.
`verification/t01/independent-final-review.ts` is a standalone manual script, not
discovered by `pnpm test`. Files under `tests/fixtures/` are fixtures, not tests.

### 2.2 Browser discovery (separate runner; not part of `pnpm test`)

| Population | Count | Notes |
| --- | ---: | --- |
| `tests/browser/*.spec.ts` | 53 | Fixed sorted discovery by `discoverBrowserTestFiles`; no shell glob |
| Browser sorted-list SHA-256 | `db8636094d23a154bb27c68484a964146e9555bf7343653a6a0a3bb0e7b90746` | SHA-256 of sorted repo-relative POSIX paths joined by `\n` |
| V02 source identity | 53 files, digest `e6576e4160e44e90a3ef582e338a1da1785b9ffc9f97dde87f32676e37d48aba` | Also recorded in `inputs.before.json` |

There are no `*.spec.ts` files outside `tests/browser/`. The browser runner keeps
two serial groups (`scripts/browser-tests-serial-groups.json`):
`collaboration.spec.ts` with `collaboration-knowledge.spec.ts`, and
`pipeline.spec.ts` with `run-exec-meta.spec.ts`. All browser specs use the shared
browser harness (OctoDay service + headless Chrome) and must not be overlapped
with a saturated Node pool on this host.

### 2.3 Test-helper isolation facts relevant to concurrency

`tests/support.ts` defaults spawned services to `OCTODAY_TEST_NOTIFICATIONS=silent`
and `OCTODAY_DISABLE_COLLAB_NOTICES=1`, binds with `FRONT_DAY_PORT=0`, and gives each
service isolated temp data/preferences directories. `trackOwnedDirectory` validates
temp-root containment, writes ownership records only when
`OCTODAY_TEST_RESOURCE_DIR` is set, and exit/SIGINT/SIGTERM hooks clean only children
and directories owned by that process (no global process or temp scanning).
`browserHarness` additionally launches Chrome and bounds browser/app close. These
helpers make file-level parallel isolation plausible, but they do not make
machine-wide resources (CPU, memory, Chrome startup, nested runners) isolated.

## 3. Classification

Regression classes below are mutually exclusive and cover all 129 files. **Heavy**
is a cross-cutting overlay (files likely to dominate wall time or contend for
process/browser resources), not a fourth exclusive class.

| Class | Count | Definition / evidence |
| --- | ---: | --- |
| Pure logic | 58 | No import/spawn of `tests/support.ts`, no temporary OctoDay service or child process; includes file/temp-directory and local-storage checks. V01's 57 plus new `test-resource-registry.test.ts`. |
| Service-heavy | 61 | Imports `tests/support.ts` or `verification/collaboration/helpers.ts`, or starts a child process/listener directly. V01's 60 plus new `support-cleanup.test.ts`. Includes all 11 collaboration verification files and `web-login-browser.test.ts`. |
| Nested-runner | 10 | Spawns nested Node test/CLI runners or fixture project scripts via child_process: V01's four plus six new V02/wrapper test files. |
| Browser (separate suite) | 53 | `tests/browser/*.spec.ts`; each spec runs through the shared browser harness/service. |
| Heavy overlay (regression) | 22 | Union of V01 serial files >= 10 s and all 10 nested-runner files. New files have no prior timing; treat as heavy until measured. All 53 browser specs are heavy resource users separately. |

Heavy overlay (22 regression files; overlaps `service` and `nested-runner`):

```text
tests/browser-test-cli.test.ts
tests/browser-test-h4-diagnostics.test.ts
tests/browser-test-input-identity.test.ts
tests/browser-test-report.test.ts
tests/browser-test-rerun.test.ts
tests/browser-test-runner.test.ts
tests/browser-test-v02-faults.test.ts
tests/browser-test-v02-selection.test.ts
tests/browser-test-verify-cli.test.ts
tests/catalog.test.ts
tests/claude-mcp.test.ts
tests/collaboration-notices.test.ts
tests/cursor-mcp-overview.test.ts
tests/cursor-mcp.test.ts
tests/engines.test.ts
tests/knowledge-reuse.test.ts
tests/run-parallel.test.ts
tests/run-regression-tests.test.ts
tests/runs.test.ts
tests/task-notifications.test.ts
tests/web-login-browser.test.ts
tests/workspaces.test.ts
```

V01 serial reference points: `task-notifications` 77.9 s, `runs` 49.3 s,
`browser-test-cli` 39.4 s, `web-login-browser` 33.6 s, `engines` 26.2 s,
`browser-test-report` 25.3 s. At V01 serial concurrency the class shares were pure
5.9%, service 82.2%, nested-runner 12.0%; under default concurrency the total of
file durations inflated from 583 s to 1,322 s, showing substantial contention.

### 3.1 Complete regression class lists

Pure logic (58):

```text
tests/agent-guides.test.ts
tests/api-tool-requests.test.ts
tests/authenticated-resource.test.ts
tests/continuation-outputs.test.ts
tests/continuations.test.ts
tests/credential-access.test.ts
tests/directories.test.ts
tests/docs-language.test.ts
tests/engine-mcp.test.ts
tests/execution-efficiency-events.test.ts
tests/execution-efficiency-live.test.ts
tests/feature-docs.test.ts
tests/fetch-metadata.test.ts
tests/file-preview.test.ts
tests/guest-fonts.test.ts
tests/i18n.test.ts
tests/knowledge-maintenance.test.ts
tests/knowledge-reuse-impact.test.ts
tests/knowledge-reuse-metrics.test.ts
tests/login-address.test.ts
tests/macos-notifier.test.ts
tests/mark-contrast.test.ts
tests/markdown-code.test.ts
tests/native-event-storage.test.ts
tests/notifier-icons.test.ts
tests/octoday-compatibility.test.ts
tests/pipeline-templates.test.ts
tests/plan-report.test.ts
tests/plan-summary.test.ts
tests/project-deletion.test.ts
tests/project-experiences.test.ts
tests/project-history-api.test.ts
tests/project-history-projections.test.ts
tests/project-history-service.test.ts
tests/project-history-storage.test.ts
tests/project-icons.test.ts
tests/project-overview.test.ts
tests/proposal.test.ts
tests/public-contracts.test.ts
tests/raw-events.test.ts
tests/run-alert.test.ts
tests/run-event-stream.test.ts
tests/run-summary.test.ts
tests/run-text.test.ts
tests/storage.test.ts
tests/style-baseline.test.ts
tests/task-focus.test.ts
tests/task-knowledge.test.ts
tests/task-preparation.test.ts
tests/task-quality.test.ts
tests/test-resource-registry.test.ts
tests/three-body-orbit.test.ts
tests/todos.test.ts
tests/turn-title.test.ts
tests/url-document.test.ts
tests/web-login-rules.test.ts
tests/workspace-followup.test.ts
tests/workspace-improvements.test.ts
```

Service-heavy (61):

```text
tests/access-boundary.test.ts
tests/antigravity.test.ts
tests/backend-hot-paths.test.ts
tests/catalog.test.ts
tests/claude-mcp.test.ts
tests/codex-mcp.test.ts
tests/collaboration-http.test.ts
tests/collaboration-lifecycle.test.ts
tests/collaboration-list.test.ts
tests/collaboration-notices.test.ts
tests/context-history.test.ts
tests/continuation-retry.test.ts
tests/credential-access-matrix.test.ts
tests/cursor-execution.test.ts
tests/cursor-mcp-overview.test.ts
tests/cursor-mcp.test.ts
tests/cursor-trust.test.ts
tests/engines.test.ts
tests/experience-usage.test.ts
tests/first-read-only.test.ts
tests/improvements.test.ts
tests/instructions.test.ts
tests/k12-integration.test.ts
tests/knowledge-reuse-capacity.test.ts
tests/knowledge-reuse-correctness.test.ts
tests/knowledge-reuse.test.ts
tests/knowledge-suggestions.test.ts
tests/model-options.test.ts
tests/optimizer.test.ts
tests/plan-state.test.ts
tests/plans.test.ts
tests/policy-block.test.ts
tests/process-cleanup.test.ts
tests/project-directory.test.ts
tests/prompt-templates.test.ts
tests/proposal-flow.test.ts
tests/run-parallel.test.ts
tests/runs.test.ts
tests/skills.test.ts
tests/storage-management.test.ts
tests/strong-isolation.test.ts
tests/support-cleanup.test.ts
tests/task-notifications.test.ts
tests/task-review.test.ts
tests/task-sources.test.ts
tests/todos-api.test.ts
tests/web-login-browser.test.ts
tests/web-login.test.ts
tests/workspaces-usage.test.ts
tests/workspaces.test.ts
verification/collaboration/auto-start.test.ts
verification/collaboration/capacity-recovery.test.ts
verification/collaboration/https-identity.test.ts
verification/collaboration/lifecycle-consistency.test.ts
verification/collaboration/lifecycle.test.ts
verification/collaboration/migration-backup.test.ts
verification/collaboration/production.test.ts
verification/collaboration/progress.test.ts
verification/collaboration/provenance-images.test.ts
verification/collaboration/provenance-policy.test.ts
verification/collaboration/review-consistency.test.ts
```

Nested-runner (10):

```text
tests/browser-test-cli.test.ts
tests/browser-test-h4-diagnostics.test.ts
tests/browser-test-input-identity.test.ts
tests/browser-test-report.test.ts
tests/browser-test-rerun.test.ts
tests/browser-test-runner.test.ts
tests/browser-test-v02-faults.test.ts
tests/browser-test-v02-selection.test.ts
tests/browser-test-verify-cli.test.ts
tests/run-regression-tests.test.ts
```

The new nested-runner evidence: `browser-test-h4-diagnostics` spawns `node --test`
and `browser-test-verify`; `browser-test-input-identity` spawns an isolated
`browser-tests.ts --dry-run`; `browser-test-rerun` spawns the rerun driver and
fixture runner; `browser-test-v02-faults`/`-selection` call `runRunner`/`runVerify`
fixtures that spawn `browser-tests.ts` and `browser-test-verify.ts`;
`run-regression-tests` spawns the wrapper itself.

### 3.2 Browser specifications (53)

```text
tests/browser/accounts-view.spec.ts
tests/browser/approval-position.spec.ts
tests/browser/attention-preparation.spec.ts
tests/browser/branch-composer.spec.ts
tests/browser/claude-mcp.spec.ts
tests/browser/codex-mcp.spec.ts
tests/browser/collaboration-knowledge.spec.ts
tests/browser/collaboration.spec.ts
tests/browser/continuation-handoff.spec.ts
tests/browser/cursor-mcp-overview.spec.ts
tests/browser/cursor-mcp.spec.ts
tests/browser/cursor-trust.spec.ts
tests/browser/engines-view.spec.ts
tests/browser/execution-observation.spec.ts
tests/browser/experiences-view.spec.ts
tests/browser/experiences.spec.ts
tests/browser/history-reference.spec.ts
tests/browser/instruction-input.spec.ts
tests/browser/instructions.spec.ts
tests/browser/knowledge-maintenance-fifth.spec.ts
tests/browser/knowledge-reuse-flow.spec.ts
tests/browser/knowledge-reuse-wrapup.spec.ts
tests/browser/knowledge-reuse.spec.ts
tests/browser/language.spec.ts
tests/browser/management-access.spec.ts
tests/browser/model-options.spec.ts
tests/browser/navigation.spec.ts
tests/browser/pipeline.spec.ts
tests/browser/plans.spec.ts
tests/browser/preferences-view.spec.ts
tests/browser/progress.spec.ts
tests/browser/project-history-settings.spec.ts
tests/browser/projects.spec.ts
tests/browser/prompts-view.spec.ts
tests/browser/proposal.spec.ts
tests/browser/restricted-approval.spec.ts
tests/browser/retry-continue.spec.ts
tests/browser/run-delivery.spec.ts
tests/browser/run-exec-meta.spec.ts
tests/browser/skill-sources.spec.ts
tests/browser/skills.spec.ts
tests/browser/storage-view.spec.ts
tests/browser/summary-settings.spec.ts
tests/browser/task-context.spec.ts
tests/browser/task-creation-ux.spec.ts
tests/browser/task-dialog.spec.ts
tests/browser/task-history.spec.ts
tests/browser/task-notifications.spec.ts
tests/browser/tasks.spec.ts
tests/browser/templates-view.spec.ts
tests/browser/todos.spec.ts
tests/browser/web-login-browser.spec.ts
tests/browser/workspace-usage.spec.ts
```

## 4. Wrapper argument semantics and pitfalls

`scripts/run-regression-tests.ts` uses
`const targets = [...(argv.length > 0 ? argv : DEFAULT_TEST_TARGETS)]`, then spawns
`process.execPath` with `['--test', ...targets]`. Consequences:

1. **Any argument replaces both default globs.** There is no wrapper option parser.
   `node scripts/run-regression-tests.ts --test-concurrency=2` (or the equivalent
   `pnpm test -- --test-concurrency=2`) leaves Node with only the flag and no test
   targets; Node falls back to its own default discovery, not
   `tests/*.test.ts` + `verification/collaboration/*.test.ts`. Never omit the two
   explicit globs when passing any option.
2. **Flags are passed through only because Node parses them.** Placing
   `--test-concurrency=N` first in argv yields
   `node --test --test-concurrency=N <globs>`, which is valid Node CLI syntax.
   This is an accidental pass-through of the wrapper's target array, not a
   documented wrapper contract. Validate the first output/process header (or use
   the direct native commands below) if wrapper scripts change.
3. **Option values must use `=`.** Use `--test-concurrency=2`; avoid a separate
   `--test-concurrency 2` token that could be mistaken for a target or affect
   argument filtering. Reporter options, if added, must also be placed before the
   explicit targets and paired with `=`.
4. **Glob quoting.** In PowerShell, unquoted `tests/*.test.ts` is not expanded by
   the shell for a native executable; Node's own glob does the expansion. In Git
   Bash, unquoted globs are shell-expanded to 129 arguments. Quoting both globs
   (`'tests/*.test.ts' 'verification/collaboration/*.test.ts'`) makes both shells
   pass literal patterns to Node and yields the same 129-file inventory from the
   repository root. Always run from `Z:/Workspace/git@hub/front-day`; relative globs
   resolve against the child cwd.
5. **Direct `node --test` bypasses the wrapper.** It preserves native discovery,
   stdout/stderr, exit code, and file isolation, but does not set
   `OCTODAY_TEST_RESOURCE_DIR`; a test file killed abruptly cannot be swept by the
   post-exit registry (normal JS exit hooks still run). Use direct commands only if
   that cleanup difference is explicitly accounted for, or use the wrapper with
   explicit targets as recommended below.
6. **Wrapper signal/hard-death limits.** The wrapper forwards SIGINT/SIGTERM and
   sweeps after the child closes. If the wrapper itself is hard-killed, its
   post-exit sweep does not run; the registry directory remains. A dead test
   file's recorded temp directory is swept only if its record is valid, inside the
   real temp root, and its owner PID is confirmed dead. Invalid records and live
   PID-reuse cases are conservatively retained.
7. **Do not combine pools.** File-level concurrency N is already the Node worker
   pool; do not multiply it with an outer Node shard runner, and do not run the
   browser suite/browser shards at the same time on this host. Nested-runner tests
   also spawn their own child Node processes, so OS process count can exceed N.
8. **`NODE_TEST_CONTEXT`.** The wrapper deletes an inherited `NODE_TEST_CONTEXT`
   before spawning the native runner. In the normal shell it is unset; do not run
   direct commands from inside another `node --test` process without clearing it.

## 5. Candidate commands and exact sequential run list

### Recommended sequence (preserves current wrapper cleanup behavior)

PowerShell, from the repository root. Single quotes are literal in PowerShell;
the same Node lines also work in Git Bash (use `cd '/z/Workspace/git@hub/front-day'`
or the equivalent working directory first). Run **sequentially**, not concurrently,
with no other heavy suite running.

```powershell
Set-Location 'Z:\Workspace\git@hub\front-day'

# 1. Current default invocation (Node default concurrency = 7 on this host)
pnpm test

# 2. Explicit file concurrency 1, keeping the wrapper and its resource registry
node scripts/run-regression-tests.ts --test-concurrency=1 'tests/*.test.ts' 'verification/collaboration/*.test.ts'

# 3. Explicit file concurrency 2
node scripts/run-regression-tests.ts --test-concurrency=2 'tests/*.test.ts' 'verification/collaboration/*.test.ts'

# 4. Explicit file concurrency 4
node scripts/run-regression-tests.ts --test-concurrency=4 'tests/*.test.ts' 'verification/collaboration/*.test.ts'
```

Why these are comparable: every command uses the same wrapper, the same two target
globs, the same Node binary, inherited stdio, and a wrapper-owned resource registry.
Only the Node file-worker limit changes between steps 2-4; step 1 uses Node's
default (7). Capture stdout/stderr and the process exit code for each step, and
record wall time from invocation through exit.

### Equivalent direct native commands (V01-compatible; no wrapper registry)

Use these only if the main Agent deliberately wants the exact V01 native command
shape. For a like-for-like comparison across all four, run the native default as
step 1 instead of mixing wrapper and native runs.

```powershell
node --test 'tests/*.test.ts' 'verification/collaboration/*.test.ts'
node --test --test-concurrency=1 'tests/*.test.ts' 'verification/collaboration/*.test.ts'
node --test --test-concurrency=2 'tests/*.test.ts' 'verification/collaboration/*.test.ts'
node --test --test-concurrency=4 'tests/*.test.ts' 'verification/collaboration/*.test.ts'
```

Do not use `pnpm test -- --test-concurrency=2` with omitted targets, and do not
pass a separate `2` argument; both can change the target inventory. If a structured
case-event file is needed, add reporter flags (for example
`--test-reporter=spec --test-reporter-destination=stdout ...`) before the explicit
quoted globs, or capture stdout/stderr outside Node. Keep reporter destinations
outside the repository or under `verification/v03/raw/`, and never edit tests or
scripts during the series.

## 6. Identity and equivalence metrics

Record these before and after each run; compare candidates against the current
default (and, for confidence, against a native default/known green run):

| Metric | Required value / comparison method |
| --- | --- |
| Input identity | `git rev-parse HEAD`; SHA-256 of `git status --porcelain=v1`; `captureSourceInputs` format 2 digest (server/shared/src/tests/browser/tests/fixtures + source files); `package.json`, `pnpm-lock.yaml`, `tsconfig.json` hashes; Node version; relevant env unset; working tree otherwise frozen during the series. |
| Inventory identity | Sorted regression paths == 129 and SHA-256 `b760feff...b02a8d` at start and end; split 118/11. Browser inventory remains 53 only for browser runs. Any new/removed file invalidates comparison. |
| File execution set | Every discovered file started and completed exactly once; no duplicates, omissions, or file-level aborts. Compare sorted actual started/completed file sets to the 129-file reference. |
| Case multiset | Parse per-case identities as `(repo-relative file, full test name/path including parent subtests, occurrence index)`; compare exact set and multiplicity. Expected V02 reference total is 776 cases, but derive actual counts from each run; do not assume if source identity changed. |
| Outcomes | Per case: pass/fail/skipped/todo/cancelled; aggregate counts; exit code. All four modes must have identical outcome vectors; requirement is 0 fail, 0 skipped, 0 todo, 0 cancelled, 0 timeouts, exit 0. |
| Lifecycle/cleanup | No malformed/truncated runner output; no new matching Node/browser/service processes; no new `front day test-*`, `octoday-*`, `octoday-collab-*`, or browser-profile directories versus baseline; no residual wrapper registry records; no leftover temp paths after normal exit. Record before/after snapshots using owned-process cleanup only; never kill unknown processes. |
| Performance | Wall time invocation-to-exit, Node `duration_ms`, per-file durations and sum (contention-inflated sums are not wall time), slowest files, median/worst, peak process/memory observations, time spent waiting for slowest worker. |
| Failure history | Preserve every failed attempt, its log, exit code, residue, and recovery cost. A failed run is never replaced by a later green retry in the comparison series. |

Equivalence is stronger than matching exit codes: file set, case multiset, outcome
vector, and cleanup must all match. V01 observed 718 cases/121 files; V02 observed
776/129 after the addition of the eight files and other test changes. Recompute
both inventories and case counts on the frozen current tree rather than copying
either number blindly.

## 7. Stopping criteria

1. **Before starting:** freeze/record the working tree identity and inventory; check
   the baseline snapshot of Node processes and temp entries; ensure no other heavy
   suite is running. If the tree changes, stop the series and start a new identity
   set; do not mix results.
2. **During a run:** let the command finish; do not edit tests, scripts, package
   configuration, or environment. Do not retry inside the same attempt to hide a
   failure.
3. **Stop immediately on a red signal:** nonzero/timeout exit; any failed, skipped,
   todo, cancelled, or timed-out case; missing or duplicate file/case identity;
   file-level abort (the prior `web-login-browser.test.ts` c4 failure is X2 and is
   not proven resolved); malformed/truncated output; unexpected child process or
   temp residue; or resource exhaustion. Preserve the failing log; if continuing
   the audit, record the failure as a candidate result rather than a green retry.
4. **Stop increasing concurrency** when a run is red or unstable, when resource
   pressure appears, or when there is no useful improvement over the current
   default. The Node default already uses 7 workers, so `=4` (and `=2`) must show a
   real reliability/time benefit over default, not merely beat `=1`, to justify a
   profile change. Prefer the lower worker count for comparable times.
5. **Cleanup stop:** after each run, verify no new owned processes/temp entries
   remain; remove only temporary resources recorded as created by this task and
   report any residue as a run defect. Do not stop user or unrelated processes.
6. **Formal qualification (if V03 later promotes a profile):** V03's gate requires
   at least three alternating pairs of complete serial/candidate runs on frozen
   inputs, every pair first-attempt green, identical file/case/outcome coverage,
   zero skips/todos/cancellations/timeouts/missing/duplicates/unexpected exits or
   residue, and preserved independent verification. Single candidate measurements
   in this audit cannot satisfy that gate. Roll back a red profile to serial and
   requalify after repair.

## 8. Predicted tradeoffs

Reference timings are V01 single runs on the same host (121 files/718 cases) and
V02's final default run (129 files/776 cases). They are predictions, not current
measurements.

| Candidate | V01 wall time | Expected current behavior | Tradeoff / risk |
| --- | ---: | --- | --- |
| Default (7 workers) | 226.3 s (exit 0) | Likely fastest single-run wall time; V02 default was 245.1 s | High contention on 8 logical CPUs: 61 service files start isolated servers/DBs, `web-login-browser` starts Chrome, and nested-runner files spawn extra Node processes. File-duration sums inflate sharply (V01 1,322 s vs 583 s serial). Peak memory/process pressure and potential nondeterministic aborts are highest here; no concurrency headroom remains. |
| `--test-concurrency=1` | 583.3 s (exit 0) | Slowest, most deterministic reference; likely ~600-650 s for 129 files | No parallel contention, easiest attribution and cleanup; costs roughly 2.4-2.6x default wall time. Useful as isolation/failure baseline, not a speed improvement. |
| `--test-concurrency=2` | 338.8 s (exit 0) | Likely ~350-380 s | Moderate headroom and less contention than default, but still far slower than default on this 8-core host. Reasonable conservative diagnostic profile only if default proves unstable. |
| `--test-concurrency=4` | 231.8 s (**exit 1**) | Likely near default (~240-260 s) if green | V01 was 2.4% slower than default and failed `web-login-browser.test.ts` at file level with a leaked temp dir; default was both faster and green. Four workers leave CPU headroom versus seven and may reduce contention spikes, but cannot be adopted without reproducing/explaining X2 and showing a reliability or time gain over default. |

Additional predictions and risks:

- The eight new files increase the inventory by six nested-runner files, one
  service file, and one pure file. Nested-runner tests spawn additional CLI/Node
  processes, so contention at default 7 is likely more sensitive than the raw
  129-file count suggests; total OS processes can exceed worker count.
- `tests/support.ts` tracks recorded directories only when the wrapper's
  `OCTODAY_TEST_RESOURCE_DIR` is set; wrapper-based runs should leave less abrupt
  residue than direct native runs, but wrapper hard death remains uncovered.
- V01/V02 timings were single samples on an active workstation with no variance
  estimate; V02's source/working tree differs in test count and integrated code.
  Do not treat the table as a qualification result.
- Browser parallelism is a separate V03 track: `pnpm test:browser:serial` remains
  the formal profile (53 files/123 cases/774.6 s in V02); browser shards or
  concurrency trials require their own frozen inputs, a matching green serial
  baseline, explicit diagnostic/qualification handling, and must not run alongside
  the Node pool.

## 9. Key findings and immediate risks for the main Agent

1. Default `pnpm test` on this host uses **7** Node file workers, not 1/4/8; any
   comparison must label that explicitly. The wrapper forwards arguments after
   `--test`, so always pass both quoted globs alongside any flag.
2. Current regression inventory is **129 files** (118 tests + 11 collaboration),
   digest `b760feff...`; browser inventory is **53 specs**, digest `db863609...`.
   V01's 121-file digest is stale; eight files were added.
3. The 129-file regression tree is mostly service-heavy (61) plus pure (58) and
   nested-runner (10); 22 regression files are heavy by prior timing/nested-runner
   status, and all 53 browser specs are resource-heavy. File-level concurrency does
   not bound nested child processes or Chrome.
4. Primary risks during the sequential series: over-subscription at default 7,
   nondeterministic file-level abort (X2 at c4) with possible residue, wrapper
   target replacement if a flag is passed without explicit globs, and mixing
   wrapper/native or source-identity changes between runs.
5. Run the four wrapper commands in section 5 sequentially, logging identity,
   exit, counts, timing, and cleanup before/after each; stop on any red result and
   keep failed attempts. A green single run per mode is only a candidate
   measurement, not V03 qualification.
