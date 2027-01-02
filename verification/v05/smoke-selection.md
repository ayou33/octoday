# V05 Browser Smoke Selection and Wrapper

Date: 2027-01-02. Status: Implemented for the smoke manifest, wrapper, tests, and local measurements. Package script, workflow/CI smoke job, artifact/observation tooling and module docs are integrated; real Linux CI runtime observation remains pending.

## Result

- Fixed single-source manifest: [`scripts/browser-smoke-files.json`](../../scripts/browser-smoke-files.json) with schema version `1` and exactly 3 real browser spec files (8 cases total).
- Wrapper: [`scripts/browser-smoke.ts`](../../scripts/browser-smoke.ts) validates the fixed manifest against `discoverBrowserTestFiles`, then delegates to the existing structured serial runner (`scripts/browser-tests.ts`) as `--mode serial --selection-origin smoke --file ... [--out ...]`. It never falls back to a full suite and has no environment or file-list override.
- Tests: [`tests/browser-smoke.test.ts`](../../tests/browser-smoke.test.ts) — 11/11 passed in 1.16 s (`node --test tests/browser-smoke.test.ts`); `pnpm exec tsc --noEmit` passed.
- Local smoke runs on the final 3-file selection: 3/3 first-attempt passes, 8/8 cases each, runner/manifest wall 59.89–62.47 s (median 61.66 s), wrapper wall 61.06–63.55 s. The 90 s test-step budget is met in all three runs; worst test-step time is 62.47 s, leaving 27.53 s of budget.
- A measured 4-file candidate (including `continuation-handoff.spec.ts`) passed 12/12 cases but took 94.27 s runner wall / 95.82 s wrapper wall, exceeding the 90 s budget. It was replaced by the 3-file selection below; the trial evidence is retained under `raw/smoke-trial-4files/`.

## Selected files and scenarios

| File | Cases | Product scenarios covered |
| --- | ---: | --- |
| `tests/browser/task-creation-ux.spec.ts` | 3 | Creation/preparation: launch check with blockers, warnings, loading failure/recovery and layout stability; context-preview loading, refresh failure/recovery and clearing while preserving manual entries/selections; authenticated online resource stays on-demand with no prefetch or extra authorization requests. Desktop and narrow viewports, zh-CN UI. |
| `tests/browser/run-delivery.spec.ts` | 2 | Delivery/results and review: live facts and summary bar stay stable across widths/locales; delivery confirmation and review item focus; recording failed acceptance and opening the follow-up modification dialog; failed automatic check surfaces test evidence without retrying the successful agent stage. Desktop and 390 px, zh-CN/en. |
| `tests/browser/management-access.spec.ts` | 3 | Session/access recovery: management pairing persists across reloads/new tabs and invalidates old code; idle session re-pair preserves draft, focus and selection and resumes the same run; lost credentials are re-paired in place with multi-tab recovery and single save. |

Total: 3 of 53 discovered browser spec files, 8 cases, 50 files excluded. All three files use `browserHarness` with local services, wrapper engines and isolated temporary state; no external accounts or real notifications are used. `task-creation-ux.spec.ts` starts a temporary loopback `127.0.0.1` HTTP server for the authenticated resource case; it is local only.

### Selection decision

The preferred 4-file candidate added `tests/browser/continuation-handoff.spec.ts` (4 cases: handoff executor selection, quick follow-up handoff, pasted images, read-only handoff restriction). Its single measured trial was 95.82 s wrapper wall, so the 90 s rule selected the best 3-file subset:

- Keep `management-access.spec.ts` (session/access recovery), `run-delivery.spec.ts` (delivery/results/review), and `task-creation-ux.spec.ts` (creation/prep).
- Drop `continuation-handoff.spec.ts`: it was the slowest file in the trial (30.08 s vs 17.47 s in the V04 manifest, +72%) and removing it leaves comfortable budget margin (3-file current sum 58.48–60.93 s versus 4-file trial sum 92.38 s).
- Uncovered by this trim: dedicated continuation/handoff coverage and handoff image/read-only cases.

## Historical timing estimates

Per-file durations (seconds) from existing serial manifests before this task; sums are arithmetic over the named files, not separately measured runs. V01 and V02 full runs ended `failed` due to other files (`approval-position.spec.ts` in V01, `attention-preparation.spec.ts` in V02; none of these smoke files failed) and are used as timing estimates only; V03 serial 1–3 and V04 passed.

| Historical run (UTC start) | Status | management-access | run-delivery | task-creation-ux | 3-file sum | continuation-handoff | 4-file sum |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| V01 `2026-12-31 08:50` | failed | 13.03 | 19.77 | 26.65 | 59.45 | 16.76 | 76.21 |
| V02 `2026-12-31 11:38` | failed | 12.50 | 19.18 | 19.24 | 50.92 | 15.07 | 65.99 |
| V03 serial-1 `2026-12-31 16:08` | passed | 14.81 | 19.93 | 23.25 | 57.99 | 18.03 | 76.02 |
| V03 serial-2 `2026-12-31 16:30` | passed | 14.53 | 20.15 | 23.45 | 58.13 | 18.02 | 76.15 |
| V03 serial-3 `2026-12-31 16:51` | passed | 14.36 | 22.06 | 28.55 | 64.97 | 17.75 | 82.72 |
| V04 `2027-01-01 10:39` | passed | 15.18 | 19.93 | 22.37 | 57.48 | 17.47 | 74.95 |

Historical 3-file sums: median 58.06 s, range 50.92–64.97 s. Historical 4-file sums: median 76.08 s, range 65.99–82.72 s. All historical 4-file sums were under 90 s, but the current 4-file trial measured 94.27 s, so the historical estimate was not treated as sufficient for the budget decision.

## Current local measurements

Host: Windows 11 Pro (`10.0.26300`), `win32` x64, 8 logical CPUs (`12th Gen Intel(R) Core(TM) i3-12100F`), 32 GB RAM. Runtime: Node `v24.15.0`, Chrome `159.0.8154.113` detected at `C:/Program Files/Google/Chrome/Application/chrome.exe`, playwright-core `1.65.1`. Repository head `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845` on `main` with a dirty working tree (142 changed and 33 untracked files at run time). `dist` existed and matched V04 digest `d2bb04f670b55fecad918998cc87e47690470877be5bf293d9ca3a8f72d8b5cb`; source input digest `d7aa05f3160387e52d5c585a477b237af1d08d2f49a3b35daab6b2583426091c`; product digest `094a4c1d6093609686220c17ac9bb6c8a7471c71c2a6ba3a228f657aa0d62448`; test file-set SHA-256 `89ad6484966af8f7ee5ba145509025893be4bb17dfe55bc3544c3a08a5f08137`. No `pnpm build` was run by this task (typecheck only); dist freshness beyond the matching digest was not re-verified here.

Local timestamps are UTC+8 (UTC+8 from the host clock and manifest UTC times). Run commands:

```text
node scripts/browser-smoke.ts --out verification/v05/raw/smoke-local-1
node scripts/browser-smoke.ts --out verification/v05/raw/smoke-local-2
node scripts/browser-smoke.ts --out verification/v05/raw/smoke-local-3
```

| Run | Run ID | UTC start–finish | Local start–finish | Wrapper wall | Manifest wall | Shard duration | management-access | run-delivery | task-creation-ux | Cases | Exit |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| 1 | `20270102T133604Z-4ec33c39` | `13:36:04.714Z`–`13:37:07.187Z` | 21:36:04–21:37:07 | 63.55 s | 62.47 s | 61.65 s | 16.79 s | 20.53 s | 23.61 s | 8/8 pass | 0 |
| 2 | `20270102T133707Z-675de10d` | `13:37:08.465Z`–`13:38:08.352Z` | 21:37:08–21:38:08 | 61.06 s | 59.89 s | 59.10 s | 14.99 s | 20.60 s | 22.89 s | 8/8 pass | 0 |
| 3 | `20270102T133808Z-238298f9` | `13:38:09.639Z`–`13:39:11.297Z` | 21:38:09–21:39:11 | 62.88 s | 61.66 s | 60.84 s | 15.65 s | 20.28 s | 24.34 s | 8/8 pass | 0 |

Final 3-file summary: wrapper median 62.88 s / mean 62.50 s; manifest median 61.66 s / mean 61.34 s; mean per-file times 15.81 s (management-access), 20.47 s (run-delivery), 23.61 s (task-creation-ux), all 8 cases passed in every run. Acceptance was `mode=formal`, `qualification=selected-strict`, `strict=true`, `formalEquivalence=false`, `qualified=false`, `baseline=none`, `verify=passed` (strict selected check; non-formal), and `selection.source=smoke`, `fullSuite=false`, `counts={discovered:53,selected:3,excluded:50,requested:3}`. These are non-formal results and cannot serve as a baseline or formal acceptance evidence.

### 4-file trial (rejected for budget)

| Run | Run ID | UTC start–finish | Local start–finish | Wrapper wall | Manifest wall | Shard duration | File times (s) | Cases | Exit |
| --- | --- | --- | --- | ---: | ---: | ---: | --- | --- | ---: |
| trial | `20270102T133339Z-cd28d133` | `13:33:40.430Z`–`13:35:14.716Z` | 21:33:40–21:35:14 | 95.82 s | 94.27 s | 93.41 s | continuation-handoff 30.08; management-access 15.97; run-delivery 20.78; task-creation-ux 25.54 (sum 92.38) | 12/12 pass | 0 |

Trial acceptance was also selected-strict/non-formal with cleanup passed. The trial directory was originally created as `smoke-local-1` and was relocated to `raw/smoke-trial-4files/` after measurement; its manifest retains the original recorded run directory.

## Config and wrapper interface

### `scripts/browser-smoke-files.json`

```json
{
  "schemaVersion": 1,
  "files": [
    "tests/browser/management-access.spec.ts",
    "tests/browser/run-delivery.spec.ts",
    "tests/browser/task-creation-ux.spec.ts"
  ]
}
```

Validation (`validateSmokeConfig`) rejects before spawning:

- missing/unreadable/invalid JSON manifest file, non-object documents, unknown top-level fields;
- `schemaVersion` other than `1`; non-array or empty `files`;
- fewer than 3 or more than 5 entries; duplicates;
- non-string, empty, whitespace-padded, NUL-containing, backslash/Windows-separator, absolute or drive-letter paths;
- `.`/`..`/empty path segments (traversal), non-normalized paths, non-`tests/browser/` paths, subdirectories, and non-`.spec.ts` names;
- entries absent from `discoverBrowserTestFiles` (missing, deleted, or unknown files).

Validated entries are returned in canonical sorted order. `loadSmokeSelection` reads the fixed path `scripts/browser-smoke-files.json` relative to the supplied repository root and uses the existing `discoverBrowserTestFiles`; the executable root is derived from the script location (`import.meta.url`), with no command-line or environment override.

### `scripts/browser-smoke.ts`

```text
node scripts/browser-smoke.ts [--out DIR]
node scripts/browser-smoke.ts --list
node scripts/browser-smoke.ts --dry-run [--out DIR]
node scripts/browser-smoke.ts --help | -h
```

- Only `--out <DIR>` (or `--out=<DIR>`), `--list`, `--dry-run`, and `--help`/`-h` are accepted. Unknown options, positional arguments, duplicate `--out`, missing/empty `--out` values, and `--list` combined with `--out`/`--dry-run` exit `2` with stderr guidance and never spawn the runner.
- `--list` prints the fixed validated paths one per line. `--help` prints usage. `--dry-run` validates and delegates `--dry-run` to the existing runner so the runner's plan JSON is returned without running tests.
- Normal execution spawns `process.execPath` with `scripts/browser-tests.ts` and args `--mode serial --selection-origin smoke --file <file>` for every fixed entry plus `[--out DIR]`; it uses `cwd` of the repository root, `stdio: 'inherit'`, and `shell: false`.
- Child exit codes are propagated unchanged; if the child exits by signal, the wrapper re-raises that signal on itself and falls back to `128 + signal number` if the signal does not terminate it. Child spawn errors return `1`; manifest/CLI/config errors return `2`. Invalid or empty selections are rejected before spawn and never fall back to a full-suite invocation.
- The runner records the selected run as `selection.source=smoke`, `fullSuite=false`, and acceptance `selected-strict` (`strict=true`, `formalEquivalence=false`, `qualified=false`), never formal or diagnostic.

## Verification evidence

- `node --test tests/browser-smoke.test.ts`: 11/11 passed in 1.16 s. Covers valid 3–5 selections, deterministic ordering, schema/size/schema-version/unknown-field failures, duplicate/non-spec/unknown/absent/traversal/absolute/Windows-separator/non-normalized entries, missing/malformed/stale manifest rejection before runner startup with zero spawn calls, argument parsing (including override attempts such as `--file`, `--config`, `--mode`, `--selection-origin`), actual CLI bad-argument exit `2` with no output directory created, `--list`/`--help`, fake-spawn delegation/exit-code/signal/error paths, and an actual wrapper `--dry-run` through the runner confirming `selection.source=smoke`, 3 selected files, `acceptanceQualification=selected-strict`, `acceptanceStrict=true`, `acceptanceFormal=false`.
- `pnpm exec tsc --noEmit`: passed after the final manifest trim.
- Actual smoke runs 1–3: all passed first attempt, 8/8 cases each, verification passed, cleanup passed. Each manifest records `shard-0:report` (14,367–14,368 bytes), `shard-0:logs`, `shard-0:durations`, `shard-0:resources` (examined 0, removed 0, absent 0 — matching V04 manifests), `notifications-silent` (no notification log written), `subprocesses` (0 active children), and `orphan-processes` (none).
- Post-run process check found no leftover `browser-smoke`, `browser-tests.ts`, `octoday-browser-tests`, Playwright or headless browser processes from these runs. No real desktop notifications or external accounts/network were used; runner child environments strip notification overrides and force `OCTODAY_TEST_NOTIFICATIONS=silent`.
- Raw evidence: [smoke-local-1/manifest.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v05/raw/smoke-local-1/manifest.json), [smoke-local-2/manifest.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v05/raw/smoke-local-2/manifest.json), [smoke-local-3/manifest.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v05/raw/smoke-local-3/manifest.json), corresponding `.log` files and per-run `reports/`/`logs/`; 4-file trial at [smoke-trial-4files/manifest.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v05/raw/smoke-trial-4files/manifest.json) and `smoke-trial-4files.log`.

## Risks, uncovered scenarios, and other guarantees

- **Uncovered continuation/handoff:** `continuation-handoff.spec.ts` is excluded to stay under the 90 s budget; its 4 cases (executor handoff selection, quick follow-up handoff, pasted image preservation, read-only handoff restriction) are not in the smoke set. Run-delivery still opens the follow-up modification dialog but does not create a handoff run.
- **Partial product coverage:** smoke selects only 3 of 53 files and 8 cases (historical V04 full suite: 53 files/123 cases). It does not cover approval positions/restricted approvals, task history/filtering, plans, experiences, knowledge reuse/maintenance, collaboration/MCP integrations, engines/models/templates/prompts/preferences, language switching, notifications, storage/workspace usage, or other browser specs. It cannot replace full browser acceptance or `pnpm test`.
- **Non-formal guarantee:** smoke passes are selected-strict, non-formal records (`qualified=false`, `formalEquivalence=false`); they are not baselines and cannot be used as formal acceptance evidence. `verify` only checks selected strict semantics.
- **Known historical risks:** X1/X2 child-process exits (`3221226505`) historically affected `execution-observation.spec.ts` / `cursor-mcp-overview.spec.ts` and web-login browser tests; `execution-observation.spec.ts` is excluded and these runs did not reproduce the issue. X3 serial groups remain co-location-only. The V03 parallel-only 3-shard `management-access.spec.ts` failure remains open; smoke is serial and passed management-access 3/3 times locally, but serial smoke does not resolve the parallel risk.
- **Platform and CI scope:** measured only on this Windows 11 host and working tree; no Linux CI job or cross-platform timing exists yet, and the package script/CI workflow/docs are outside this change. Promotion to a required CI gate still needs at least 20 valid first-attempt runs across multiple commits with no unexplained instability/cleanup failures and a separate promotion decision.
- **Budget margin and drift:** current 3-file test-step times were 61.65, 59.10 and 60.84 s shard duration (59.89–62.47 s manifest wall), with worst wrapper wall 63.55 s. Load from other processes or slower CI runners could reduce the ~27.5 s margin; this report does not claim a CI budget pass.
- **Unverified paths:** signal re-raise/forwarding and spawn-error behavior were tested with a fake child and pure `resolveSmokeExit` only; real signal termination, real missing-runner spawn, Linux behavior, and `pnpm build` freshness were not exercised here. `--out` path handling is delegated to the existing runner and was exercised on Windows only.
