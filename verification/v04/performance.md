# V04 Affected Verification Performance

Date: 2027-01-01. Scope: measured local execution times for representative affected-verification scenarios against the V04 owner plan. No source, test, map, or build file was changed for this report.

## Result

All 10 local scenario runs returned `local_pass` (exit 0), with `fullFallback: false`, `formalComplete: false`, no stale inputs, and successful cleanup. The full reference on the same frozen input took approximately **1045.5 s**; local medians saved **86.3% to 96.3%** depending on the scenario.

| Scenario | Explicit path | Node / browser tests | Runs (ms) | Median | Saving vs full ≈1045.5 s |
| --- | --- | ---: | --- | ---: | ---: |
| Plans | `shared/plans.ts` | 6 / 2 | 104517, 103644, 104314 | 104.3 s | ~90.0% |
| UI experiences | `src/experiences/ExperiencesView.tsx` | 3 / 4 | 115084, 114603, 113672 | 114.6 s | ~89.0% |
| i18n | `src/i18n/en/tasks.ts` | 2 / 1 | 38408, 38780, 38187 | 38.4 s | ~96.3% |
| Style notifications | `src/styles/task-notifications.css` | 4 / 1 | 143611 | 143.6 s | ~86.3% (one sample) |

The local plans also include applied build, style, and i18n checks; each selected Node/browser count above is from the saved `plan` object. The executor runs `tsc --noEmit` and the Vite bundle once before other checks, and the i18n check adds its Node/browser pair when not already selected.

### Component medians

| Scenario | build-typecheck | build-bundle | style-check | node-tests | browser-tests | Total median |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Plans | 18.7 s | 5.8 s | 0.8 s | 9.3 s | 68.2 s | 104.3 s |
| UI | 19.1 s | 5.8 s | 0.8 s | 2.1 s | 85.7 s | 114.6 s |
| i18n | 18.7 s | 5.5 s | 0.9 s | 0.5 s | 11.5 s | 38.4 s |
| Style (one sample) | 18.9 s | 5.8 s | 0.8 s | 77.1 s | 39.9 s | 143.6 s |

The style sample is slower on Node because the notifications module includes `tests/task-notifications.test.ts` (77.1 s in this run).

## Full reference (same frozen input)

| Item | Result | Evidence |
| --- | --- | --- |
| Build | 15.21 s, exit 0 | [build.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/build.log) |
| Style check | ~1 s | baseline run reference; local perf style commands measured 0.8–0.9 s |
| Full Node regression (`pnpm test`) | 827/827 passed, 0 failed, 252.228 s | [raw/pnpm-test.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/pnpm-test.log) |
| Full browser serial (`pnpm test:browser:serial`) | run `20270101T103942Z-5b6fcdca`, 53 files / 123 cases, 123 passed, 777.142 s | [raw/final-browser-serial/run/manifest.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/final-browser-serial/run/manifest.json), [run.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/final-browser-serial/run.log) |
| Reference total | ≈1045.5 s | sum of build, style, Node, and browser reference components |

The full browser run passed with `mode=serial`, `complete=true`, `acceptance.mode=formal`, `qualified=true`, `formalEquivalence=true`, 0 failed/skipped/todo/cancelled/timed-out, and product digest `094a4c1d6093609686220c17ac9bb6c8a7471c71c2a6ba3a228f657aa0d62448`. The saved inputs identify head `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845`, source digest `d7aa05f3160387e52d5c585a477b237af1d08d2f49a3b35daab6b2583426091c`, and dist digest `d2bb04f670b55fecad918998cc87e47690470877be5bf293d9ca3a8f72d8b5cb`.

## Scenario commands and artifacts

Each scenario ran:

```text
node scripts/verify-change.ts --execute --file <explicit-path> --out verification/v04/raw/perf/<scenario>-<n>
```

Artifacts preserve `plan.txt`, `report.json`, `report.txt`, command logs, and `browser-run/` per run under `verification/v04/raw/perf/` (`plans-{1..3}`, `ui-{1..3}`, `i18n-{1..3}`, `style-1`). Each report records `status: "local_pass"`, `exitCode: 0`, `incomplete: false`, `formalComplete: false`, `fullFallback: false`, `coverageGap: {unclassifiedTests: [], deletedTests: []}`, stable input/dist digests, and `cleanup.removed: true`.

## Verification support evidence

- `node --test` planner + executor suite: 41 tests passed, 0 failed (23.973 s) in [raw-tests.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw-tests.log); details of covered cases are in [planner.md](planner.md) and [executor.md](executor.md).
- Historical replay (40 commits, map path-scope selection only): 207/207 necessary checks matched, 0 missed, full fallback 55.0%; details and residual over-selection/missing verification mappings are in [historical-replay.md](historical-replay.md).

## Limits and caveats

- **Explicit-path simulation, not actual source mutation.** Scenario runs used `--file` explicit selection against the frozen working tree; no source file was edited per scenario and no failure injection was performed. The timings measure affected selection and execution on that frozen input, not a code-change-specific failure/rerun path.
- **Shared full reference.** Every scenario is compared with the same frozen-input full reference rather than a separately rerun full suite for each scenario. The reference was not re-measured per scenario, and the local builds (typecheck + bundle) are separate from the reference build timing.
- **One style sample.** The style scenario has a single timing (143611 ms); no median or variance claim is made for it.
- **Local only.** All scenario reports are `local_pass` with `formalComplete: false` and list full Node regression/browser acceptance in `remainingFormal`. They are development guidance, not formal acceptance evidence.
- **V03 open risks remain.** X1/X2 child-process exit risks (`3221226505`), X3 co-location-only serial groups, and the parallel-only 3-shard `management-access.spec.ts` failure remain open from V03; the V04 measurements use serial browser execution and do not resolve them.
- **Single host.** Results come from the Windows 11 host and frozen V03/V04 environment; no cross-machine or CI timing claim is made.
