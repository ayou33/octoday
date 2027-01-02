# V01 Baselines and Isolation Ledger

> Historical run paths in this phase refer to the [archived snapshot](https://github.com/ayou33/octoday/tree/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01). See the [retention policy](../README.md) for local fixtures and current validation.

Date: 2026-12-31. Scope: the V01 measurement and isolation audit in [Development Verification Efficiency](../../docs/system-optimization/verification-efficiency.md#v01--establish-independence-and-cost). This is evidence, not a change to product behavior or formal acceptance rules.

**Outcome:** the regression baseline is recorded; the browser baseline is **not green**, so no fresh qualified serial baseline exists for this revision. A deterministic narrow-viewport layout defect in `approval-position.spec.ts` blocks it. The isolation ledger separates confirmed defects, test timing problems, unresolved capacity/process failures, and static helper risks. V03 comparison qualification is blocked until the product defect is fixed and a fresh complete serial baseline is obtained; V02 work can proceed in parallel as the plan states.

## Frozen inputs and concurrent-change caveat

All measurements and isolation evidence belong to revision `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845`, Node `v24.15.0`, pnpm `12.5.1`, Chrome `159.0.8154.113`, on `PC001` (Windows 11 Pro, 8 logical CPUs, 31.85 GiB RAM). The baseline build was `dist` SHA-256 `67730a00efebaf179847db0319669d90da73e291e2e43e139ce318ad833242f9` (123 files). Source digest: `01daed368832cd6b1d35cd0a0eaf1a3834335b7832f1d4b693e47fd40fa1f6e4`.

The working tree contained only the two system-optimization documentation changes when measurement began. At `2026-12-31T09:29:19Z`, during the audit, another session began replacing `src/` files and `dist/`; those changes are not part of this baseline. Later diagnostic experiments used a temporary `git archive` snapshot of the committed revision with matching source and `dist` digests, then removed the snapshot. Do not apply these timings or the frozen-build layout result to the newer working tree without rebuilding and re-measuring.

## Baselines

### Regression suite

Complete inventory: 121 files (110 `tests/*.test.ts` plus 11 `verification/collaboration/*.test.ts`), 718 passing cases in the successful runs. Node's test runner was unchanged; no outer scheduler or retry was added. Full method and category lists are in [regression-baseline.md](regression-baseline.md).

| Mode | Wall time | Result | Note |
| --- | ---: | --- | --- |
| Node default concurrency | 226.3 s | exit 0, 718/718 | One sample; default reports `availableParallelism = 8` here |
| `--test-concurrency=1` | 583.3 s | exit 0, 718/718 | Clean per-file cost reference |
| `--test-concurrency=2` | 338.8 s | exit 0, 718/718 | One sample |
| `--test-concurrency=4` | 231.8 s | exit 1, 716 pass + 1 failed file | `web-login-browser.test.ts` died before a case event; one harness directory leaked |

Classification by source evidence: 57 pure-logic files, 60 service-heavy files, 4 nested-runner files. At serial concurrency they represent 5.9%, 82.2%, and 12.0% of summed file time respectively. Default concurrency shows heavy contention inflation (slowest file 122.3 s versus 39.4 s at concurrency 1). These are single runs without median/variance, so they establish cost proportions and a failure, not a stable ranking.

### Browser suite

Built once with `pnpm build` (`23.376 s`, exit 0), then one complete structured serial run: `node scripts/browser-tests.ts --mode serial --out verification/v01/raw/browser-serial/run`, run ID `20261231T085026Z-42afe1ea`. Full method, environment, process samples, and cleanup are in [browser-baseline.md](browser-baseline.md).

| Measurement | Result |
| --- | ---: |
| Full elapsed, invocation through verification and cleanup | 752.895 s |
| Files / cases | 53 files, 122 cases; 52 files and 121 cases passed, 1 failed |
| Skipped / TODO / cancelled / timed out / missing | 0 / 0 / 0 / 0 / 0 |
| Acceptance | exit 1; `qualified=false`, `formalEquivalence=false`; independent verifier failed |
| Peak run-owned process tree (10 s sampling) | 52 processes, about 2.24 GiB working set |
| Residual resources | none attributable to the run |

The failure is deterministic on the frozen build and is a product layout issue: at 390×580 the sticky log toolbar covers the only event summary, and no scroll offset exposes it. Details and geometry are in [isolation-ledger.md](isolation-ledger.md) U1. Because the run failed, 752.9 s is the cost of this failed full attempt, not a qualified green baseline. No retry or diagnostic rerun replaced it.

## Isolation ledger

[isolation-ledger.md](isolation-ledger.md) is the consolidated ledger. Summary:

- **Confirmed product defect:** U1, approval log summary unreachable at 390×580.
- **Confirmed test defects:** T1, dialog entrance animation read during measurement; T2, effect-driven todo expansion asserted before it settles.
- **Confirmed helper defect:** H1, setup failure leaks a harness directory; H2/H3 add abrupt-exit and cleanup-chain gaps, partly static only; H4, crash evidence is missing.
- **Unresolved:** X1, historic `3221226505` exits did not reproduce in five bounded runs; X2, the c4 `web-login-browser` file abort passed in one complete and two bounded fresh c4 runs (1/4 c4 attempts failed overall, only the original).
- **Static scheduling boundary:** X3, serial groups are same-shard co-location, not machine-wide locks for ports or the clipboard.

## Consequences and next actions

- Fix U1 before expecting a green browser baseline; keep the original test requirement and narrow/desktop coverage. After the fix, obtain a new complete serial baseline on frozen inputs. Do not use the current V01 browser timing as a green comparison baseline.
- T1/T2 belong to the owning browser tests and should be fixed by waiting on observable final state or measuring atomically, not by sleeps or larger timeouts.
- H1-H4 belong to test infrastructure and runner/reporting work; they are prerequisites for trustworthy selected runs and crash triage in V02.
- X1/X2 remain unresolved. Use the crash evidence from H4 and a documented topology before proposing a cause; do not merge the two failures just because an exit code matches.
- Keep the current serial formal acceptance and existing serial groups. No measured result here authorizes a default concurrency change, a new formal parallel command, or a CI requirement.
- V03 cannot begin comparison qualification until U1 is fixed, a green complete serial baseline exists, and V02 safeguards are in place.

## Artifacts and cleanup

- Baselines: [regression-baseline.md](regression-baseline.md), [regression-baseline.json](regression-baseline.json), [browser-baseline.md](browser-baseline.md).
- Audit detail: [isolation-ledger.md](isolation-ledger.md), [isolation-ui.md](isolation-ui.md), [isolation-process-static.md](isolation-process-static.md), [isolation-process.md](isolation-process.md).
- Raw evidence: `verification/v01/raw/` contains regression logs/summary events, the preserved browser run directory and summaries, UI probes/logs, and process experiment logs/summaries.
- The temporary frozen snapshot, junction, isolated test roots, experiment scripts, and all run-owned processes were removed. Baseline pre-existing temp entries and processes were left untouched. One c4 harness directory from the original failed regression run was recorded and then removed. No new V01-owned residue was found in post-run checks.

## Remaining gaps

- One sample per regression mode; one failed complete browser run; no median, worst-run spread, or repeatability estimate.
- Workstation runs shared the host with unrelated background processes. Process/memory values are point-in-time working sets from 1 s or 10 s sampling, not per-process peak CPU/memory.
- The browser runner does not read Windows executable version metadata, so the manifest's `browserVersion` is null; the exact Chrome version was collected separately.
- Crash-time server stderr, Windows Error Reporting events, and child exit chains were not available when no crash reproduced; H4 records this tooling gap.
- No V02/V03 work (explicit selection, reruns, bounded parallel qualification, CI) was implemented or claimed here.


## V01.1 closeout update (2026-12-31)

V01 measurements above remain the historical baseline. V01.1 fixed U1 (short-viewport sticky toolbar covering the event row), T1 (dialog animation measurement), T2 (todo expansion synchronization), H1-H3 cleanup/ownership paths, and H4 crash diagnostics. Later closeout work fixed the attention scroll reflow and integrated the results in the main workspace. See [V02 delivery and acceptance](../v02/README.md) and [final independent review](../v02/final-independent-review.md). X1/X2 were not reproduced and remain unresolved; X3 remains a V03 input. The final green serial baseline under the integrated implementation is run `20261231T144100Z-6ff666aa` (53 files, 123 cases).
