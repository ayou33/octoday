# V03 Qualification and Open Items

Date: 2026-12-31 (runs); report captured 2027-01-01. Scope: qualification status for V03 Node concurrency and browser sharding candidates, plus open failure and limitation tracking. This is an investigation/decision record; formal independent acceptance may append separately.

## Frozen inputs and identity

All recorded browser runs share one frozen identity; the formal comparison runs were independent directories with distinct run IDs and matching manifests. V02's baseline is **not** same-input for these runs because `scripts/browser-tests.ts` changed after it for browser version detection ([measurement-changes.md](measurement-changes.md)), changing source inputs and product digest; the V03 serial runs are fresh baselines.

| Item | Value |
| --- | --- |
| Git revision | `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845` on `main`; dirty working tree (status SHA-256 `0d88e18110daf0115382a19d564b44386faccaed5f274c4f857854b7ed3d369d`) |
| Source inputs (format 2) | `d7aa05f3160387e52d5c585a477b237af1d08d2f49a3b35daab6b2583426091c` |
| `dist` | `d2bb04f670b55fecad918998cc87e47690470877be5bf293d9ca3a8f72d8b5cb` (121 files, 7,367,192 bytes) |
| Product digest | `5241403c3eba107d6407e09feac3c8372889b4cdcd3bce13a87ba202f0c1b970` |
| Browser specs | 53 files, file-set SHA-256 `f9ed6119d5f1d045186ca9c77a23952f72fc50c92bc5f8932c0d5ecc63d91ec2` |
| Runtime / browser | Node `v24.15.0`, pnpm `12.5.1`, playwright-core `1.65.1`, Chrome `159.0.8154.113` |
| Host | Windows 11 Pro `10.0.26300` x64, 8 logical CPUs, 34,192,400,384 bytes memory |
| Build record | [raw/build.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/build.log); frozen input record [raw/browser/inputs.before.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/inputs.before.json) |
| Browser version change | [measurement-changes.md](measurement-changes.md): Windows version metadata probe (Chrome resolved `159.0.8154.113`, Edge `159.0.4402.78` during that change's read-only check) |

All formal serial and 2-shard manifests show identical source digest, dist digest, product digest, browser version, file set, and environment identity. Serial baselines and shard runs each had `selection.source=full`, `selection.fullSuite=true`, 53/53 files, 123/123 cases, exit 0, `cleanup.ok=true`, independent verification passed.

## Node regression qualification

| Mode | Wall (ms) | Tests | Exit | Outcome |
| --- | ---: | --- | ---: | --- |
| Default (7 file workers) | 268,914 | 786/786 | 0 | Fastest; retain |
| c1 | 725,674 | 786/786 | 0 | Slower; not a speed candidate |
| c2 | 409,066 | 786/786 | 0 | Slower; not a speed candidate |
| c4 | 282,622 | 786/786 | 0 | 5.1% slower than default; not a speed candidate |

The current regression inventory at report time is 130 files (119 top-level `tests/*.test.ts` + 11 `verification/collaboration/*.test.ts`), with 786 tests in each analyzed run. Every mode passed all tests with identical total count (786/786) and exit 0. Because no candidate beat the current default, the V03 condition for a candidate promotion series is not met: **no candidate requires three-pair qualification**, and the default is retained. The runs are one exploration sample per mode; they do not establish variance. See [node-concurrency.md](node-concurrency.md).

## Browser two-shard qualification

The V03 gate asks for at least three alternating complete serial/candidate pairs on frozen inputs, every pair first-attempt green, identical file/case/outcome coverage, no skips/todos/cancellations/timeouts/missing/duplicates/unexpected exits/residue, and independent verification. The two-shard candidate was run in exactly that alternating order with fresh baselines:

| Pair | Serial run | Serial wall (ms) | 2-shard run | 2-shard wall (ms) | Saving (ms) | Saving (%) | Formal / verify / cleanup |
| ---: | --- | ---: | --- | ---: | ---: | ---: | --- |
| 1 | `v03-serial-1` | 794,947.698 | `v03-shard2-1` | 482,338.544 | 312,609.154 | 39.32% | pass / pass / pass |
| 2 | `v03-serial-2` | 803,039.085 | `v03-shard2-2` | 481,999.292 | 321,039.793 | 39.98% | pass / pass / pass |
| 3 | `v03-serial-3` | 825,445.005 | `v03-shard2-3` | 464,990.601 | 360,454.404 | 43.67% | pass / pass / pass |

Medians: serial 803,039.085 ms; 2-shard 481,999.292 ms; saving **321,039.793 ms (39.98%)**, meeting the >= 25% target. Each 2-shard run was independently verified as formal equivalence (`acceptance.qualification=formal`, `qualified=true`, `formalEquivalence=true`, `verify.passed=true`, 53/53 files, 123/123 cases); each paired baseline validated before the shard run started. Raw manifests are linked in [browser-sharding.md](browser-sharding.md).

**Status: qualified candidate for explicit comparison, not adopted for formal fresh-delivery policy.** Formal fresh-delivery acceptance remains serial (`pnpm test:browser:serial`) because a matching serial baseline is still required in the comparison workflow; a 2-shard run does not by itself shorten a fresh formal delivery. The existing `pnpm test:browser:parallel --baseline "<green serial runDir>"` is the explicit comparison entry for the validated 2-shard duration/max-parallel-2 configuration. Daily non-formal diagnostic gains without a baseline are distinct and are not claimed as formal equivalence or shorter formal delivery.

## Three-shard candidate: not qualified

Three formal 3-shard runs were attempted against fresh serial baselines:

| Run | Serial baseline | Wall (ms) | Cases | Result | Verify |
| --- | --- | ---: | --- | --- | --- |
| `v03-shard3-1` | `v03-serial-1` | 383,634.846 | 123/123 | formal pass | pass |
| `v03-shard3-2` | `v03-serial-2` | 398,804.890 | 123/123 | formal pass | pass |
| `v03-shard3-3` | `v03-serial-3` | 399,600.733 | 122/123 | **failed** (exit 1) | **fail** |

The diagnostic 3-shard run `v03-diag-shard3-1` passed once (123/123, 381,216.496 ms, non-formal). The formal candidate is **NOT qualified** because its third first-attempt formal run failed with a new parallel-only failure. The failure is preserved, not retried-to-pass:

- Shard 2/3 failed `tests/browser/management-access.spec.ts` case "credentials lost in place are re-paired on the same page, saves run once, and other tabs recover together" (line 86:1): Playwright `TimeoutError` 8000 ms clicking `保存配置` at line 102:52, blocked by `<dialog open="" class="management-pair" ...>` intercepting pointer events.
- Manifest/verify: 122/123, file outcome pass -> fail, `formalEquivalence=false`, `qualified=false`, cleanup ok; independent verifier exit 1 with `new_failure` and `file_outcome_changed`.
- Later non-formal rerun: `rerun-20261231t174913z-0a843a1f` (`node scripts/rerun-browser-failures.ts ...`) selected `management-access.spec.ts` only, passed 3/3 cases in 15,051.226 ms, serial `selected-strict`, `qualified=false`, `formalEquivalence=false`, input comparison not fully verified. It is preserved under [raw/browser/rerun-shard3-3](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/rerun-shard3-3/manifest.json) and [log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/rerun-shard3-3.log) and **does not** requalify the 3-shard candidate or mask the formal failure.

## Four-shard candidate: not qualified / not recommended

`v03-diag-shard4-1` was a single non-formal diagnostic run: 123/123 passed, 360,582.012 ms, verify passed, cleanup ok. It was only 20,634.484 ms (5.41%) faster than the 3-shard diagnostic and had higher sampled resource peaks (total 6.45 GiB vs 5.75 GiB; 80 vs 73 processes; Node 3.26 vs 2.84 GiB). It is excluded and not recommended; no formal 4-shard series was run.

## X1, X2, X3 and new observed failures

| Item | V03 observation | Status |
| --- | --- | --- |
| X1 — `execution-observation.spec.ts` / `cursor-mcp-overview.spec.ts`, exit `3221226505` | Both files passed in every V03 browser run (serial, 2-shard, 3-shard, 4-shard) and the 786-test Node runs. No `3221226505`, missing summary, or abnormal child exit was recorded. | **Not reproduced; still unresolved/unqualified as before.** Non-reproduction does not prove a fix. |
| X2 — `web-login-browser.test.ts` c4 file-level abort | All Node modes passed 786/786 including c4; no file-level abort or leaked harness record was reported. | **Not reproduced; still unresolved/unqualified as before.** |
| X3 — serial groups are co-location only | Serial groups remained the default (`collaboration` pair, `pipeline` + `run-exec-meta` pair); shard mode co-locates members within a shard only. V03 did not change port/clipboard ownership and did not test a machine-wide lock. | **Unchanged; remains co-location only.** |
| New parallel-only failure — `management-access.spec.ts` | Observed in formal 3-shard run 3 (management-pair dialog intercepting click). Not observed in V03 serial or 2-shard runs; later non-formal single-file rerun passed 3/3. | **Open; keep 3-shard candidate not qualified.** Do not treat the rerun pass as resolution. |

## Residual limits

- The V03 browser evidence is one workstation series on a frozen dirty tree; timings include host background load and verification/cleanup. Sampler values are 10 s system-wide working-set snapshots, not peak-attributed per-run memory ([resource-analysis.md](resource-analysis.md)).
- The Node evidence has one run per mode and no variance estimate. Because no candidate beat default, no paired qualification series was required or performed.
- Serial groups remain same-shard co-location only; X1/X2/X3 remain open as recorded. The new 3-shard failure is also open.
- Browser version detection changed source identity relative to V02; old V02 baselines cannot be used as formal baselines for V03 inputs ([measurement-changes.md](measurement-changes.md)).
- Final independent acceptance/verification may append its result later; this record does not by itself change the formal serial acceptance policy or adopt a parallel profile.

## Related

- [V03 overview](README.md)
- [Node concurrency](node-concurrency.md)
- [Browser sharding](browser-sharding.md)
- [Resource analysis](resource-analysis.md)
- [Isolation review](isolation-review.md)


## Final acceptance note (2027-01-01)

The integrated tree passed `pnpm build`, `pnpm style:check`, the T01 57-check fault matrix, and a complete `pnpm test` (786/786, 232.5 s). An earlier complete `pnpm test` failed 785/786 in `tests/workspaces.test.ts` with child exit `3221226505` from `server/cursor-workspace-hook.ts`; five isolated repeats passed and the second complete run passed. The first failure is preserved in [raw/final/pnpm-test.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/final/pnpm-test.log), is recorded as open X1-family risk, and does not reclassify the browser candidates. Browser formal serial/2-shard qualification above remains unchanged; 3-shard remains unqualified and 4-shard remains excluded.
