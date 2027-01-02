# V03 Browser Test Sharding

Date: 2026-12-31 (runs); report captured 2027-01-01. Scope: qualification of browser test sharding on frozen inputs. No runner, test, or formal acceptance policy was changed.

## Inputs and method

All runs used the frozen inputs recorded in [README.md](README.md) and [raw/browser/inputs.before.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/inputs.before.json): source-input digest `d7aa05f3…26091c`, dist `d2bb04f6…d8b5cb`, Chrome `159.0.8154.113`, 53 browser specs / 123 cases, and the same product digest. Each formal 2-shard run validated the immediately preceding fresh serial baseline; the three serial/2-shard pairs alternated in time:

```text
serial-1 -> shard2-1 -> serial-2 -> shard2-2 -> serial-3 -> shard2-3
```

Shard runs used `--strategy duration`, default in-shard concurrency 1, default serial groups, and `--max-parallel` equal to the shard count. Each shard run matched 53/53 file durations from its paired baseline (0 unknown) and passed baseline validation before starting. Each formal shard run was independently verified with `scripts/browser-test-verify.ts --formal` (manifest `verify.passed=true`, exit 0); serial runs passed verification in baseline-creation mode. All reported cleanups were `ok=true`.

Exact commands (from the repository root):

```text
# Serial baselines
node scripts/browser-tests.ts --mode serial --out verification/v03/raw/browser/serial-1/run --run-id v03-serial-1
node scripts/browser-tests.ts --mode serial --out verification/v03/raw/browser/serial-2/run --run-id v03-serial-2
node scripts/browser-tests.ts --mode serial --out verification/v03/raw/browser/serial-3/run --run-id v03-serial-3

# Formal two-shard comparisons (paired with serial-1/2/3 respectively)
node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --baseline verification/v03/raw/browser/serial-1/run --out verification/v03/raw/browser/shard2-1/run --run-id v03-shard2-1
node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --baseline verification/v03/raw/browser/serial-2/run --out verification/v03/raw/browser/shard2-2/run --run-id v03-shard2-2
node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --baseline verification/v03/raw/browser/serial-3/run --out verification/v03/raw/browser/shard2-3/run --run-id v03-shard2-3

# Diagnostics
node scripts/browser-tests.ts --mode shard --shards 3 --strategy duration --max-parallel 3 --diagnostic --durations verification/v03/raw/browser/serial-1/run --out verification/v03/raw/browser/diag-shard3-1 --run-id v03-diag-shard3-1
node scripts/browser-tests.ts --mode shard --shards 4 --strategy duration --max-parallel 4 --diagnostic --durations verification/v03/raw/browser/serial-1/run --out verification/v03/raw/browser/diag-shard4-1 --run-id v03-diag-shard4-1

# Formal three-shard comparisons (paired with serial-1/2/3 respectively)
node scripts/browser-tests.ts --mode shard --shards 3 --strategy duration --max-parallel 3 --baseline verification/v03/raw/browser/serial-1/run --out verification/v03/raw/browser/shard3-1/run --run-id v03-shard3-1
node scripts/browser-tests.ts --mode shard --shards 3 --strategy duration --max-parallel 3 --baseline verification/v03/raw/browser/serial-2/run --out verification/v03/raw/browser/shard3-2/run --run-id v03-shard3-2
node scripts/browser-tests.ts --mode shard --shards 3 --strategy duration --max-parallel 3 --baseline verification/v03/raw/browser/serial-3/run --out verification/v03/raw/browser/shard3-3/run --run-id v03-shard3-3
```

The existing package entry `pnpm test:browser:parallel` expands to the 2-shard duration/max-parallel-2 command above and requires `--baseline <green serial runDir>` for formal comparison; direct `node` invocations were used to keep raw evidence under `verification/v03/raw/browser/`.

## Aggregate measurements

Wall time is manifest `wallMs` (milliseconds, invocation through verification/cleanup). `min / median / max` use the recorded runs of that configuration.

| Configuration | Runs | Min (ms) | Median (ms) | Max (ms) | Cases | Qualification |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| Serial formal | 3 | 794,947.698 | **803,039.085** | 825,445.005 | 123/123 each | 3/3 formal, qualified, verify pass, cleanup pass |
| 2-shard formal | 3 | 464,990.601 | **481,999.292** | 482,338.544 | 123/123 each | 3/3 formal, qualified, verify pass, cleanup pass |
| 3-shard formal | 3 | 383,634.846 | 398,804.890 | 399,600.733 | 123/123, 123/123, 122/123 | 2/3 pass; third failed; **not qualified** |
| 3-shard diagnostic | 1 | 381,216.496 | 381,216.496 | 381,216.496 | 123/123 | Non-formal diagnostic, passed once |
| 4-shard diagnostic | 1 | 360,582.012 | 360,582.012 | 360,582.012 | 123/123 | Non-formal diagnostic, passed once; not qualified/recommended |

### Per-run detail

| Run | Wall (ms) | Shards: files / planned (ms) / actual (ms) | Result | Verify | Raw manifest |
| --- | ---: | --- | --- | --- | --- |
| `v03-serial-1` | 794,947.698 | 1 shard, 53 files | 123/123 pass, formal qualified | pass | [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/serial-1/run/manifest.json) |
| `v03-serial-2` | 803,039.085 | 1 shard, 53 files | 123/123 pass, formal qualified | pass | [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/serial-2/run/manifest.json) |
| `v03-serial-3` | 825,445.005 | 1 shard, 53 files | 123/123 pass, formal qualified | pass | [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/serial-3/run/manifest.json) |
| `v03-shard2-1` | 482,338.544 | 26/391,439.895/472,125.457; 27/394,491.529/481,348.552 | 123/123 pass, formal qualified | pass | [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/shard2-1/run/manifest.json) |
| `v03-shard2-2` | 481,999.292 | 27/396,534.524/464,788.761; 26/396,712.853/481,020.610 | 123/123 pass, formal qualified | pass | [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/shard2-2/run/manifest.json) |
| `v03-shard2-3` | 464,990.601 | 27/406,624.065/464,111.093; 26/409,641.558/460,406.343 | 123/123 pass, formal qualified | pass | [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/shard2-3/run/manifest.json) |
| `v03-diag-shard3-1` | 381,216.496 | 17/260,769.432/380,373.368; 17/261,567.337/363,760.106; 19/263,594.655/379,853.903 | 123/123 pass, diagnostic | pass | [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/diag-shard3-1/manifest.json) |
| `v03-diag-shard4-1` | 360,582.012 | 13/196,590.360/359,685.995; 13/196,727.218/358,506.093; 14/196,336.333/348,761.401; 13/196,277.513/347,467.868 | 123/123 pass, diagnostic | pass | [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/diag-shard4-1/manifest.json) |
| `v03-shard3-1` | 383,634.846 | 17/260,769.432/382,707.509; 17/261,567.337/368,410.357; 19/263,594.655/380,032.966 | 123/123 pass, formal qualified | pass | [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/shard3-1/run/manifest.json) |
| `v03-shard3-2` | 398,804.890 | 18/265,754.912/394,826.814; 17/264,621.412/363,197.169; 18/262,871.052/397,923.708 | 123/123 pass, formal qualified | pass | [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/shard3-2/run/manifest.json) |
| `v03-shard3-3` | 399,600.733 | 18/273,119.271/389,061.738; 16/269,757.852/365,376.924; 19/273,388.500/398,626.182 | **122/123, 1 failed**; shard 2 exit 1; not qualified | **fail** (exit 1) | [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/shard3-3/run/manifest.json) |

Planned loads come from each validated paired baseline's durations and vary slightly between baselines; they are not the V02 static prediction. The serial baselines' single shard wall times are slightly below manifest `wallMs` (the difference is verification/cleanup overhead).

## Savings

Two-shard pair savings against the immediately preceding serial baseline:

| Pair | Serial wall (ms) | 2-shard wall (ms) | Saving (ms) | Saving (%) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 794,947.698 | 482,338.544 | 312,609.154 | 39.32% |
| 2 | 803,039.085 | 481,999.292 | 321,039.793 | 39.98% |
| 3 | 825,445.005 | 464,990.601 | 360,454.404 | 43.67% |
| **Median** | | | **321,039.793** | **39.98%** |

Minimum saving 312,609.154 ms (39.32%), maximum 360,454.404 ms (43.67%), median 321,039.793 ms (39.98%). The V03 target of at least 25% lower median full browser time is met.

The 3-shard formal pair ratios (saving vs paired serial) were 51.73%, 50.34%, and 51.59%, but the third pair failed and the candidate is not qualified; these numbers are recorded only as context. The 4-shard diagnostic (360,582.012 ms) was 20,634.484 ms (5.41%) faster than the 3-shard diagnostic (381,216.496 ms) and 54.64% faster than serial-1, but it is a single non-formal run with higher resource peaks ([resource-analysis.md](resource-analysis.md)).

## Preserved 3-shard failure

`v03-shard3-3` failed on its first and only formal attempt; no retry replaced it:

- Failing case: `tests/browser/management-access.spec.ts` :: `credentials lost in place are re-paired on the same page, saves run once, and other tabs recover together` (line 86:1). Playwright `TimeoutError` (8000 ms click) at `management-access.spec.ts:102:52`; the target button `保存配置` was covered by `<dialog open="" class="management-pair" ...>` intercepting pointer events.
- Shard 2/3 exited 1 with 41 pass / 1 fail; run totals 122/123. Cleanup was `ok=true`, but independent verification failed with `new_failure` (case pass -> fail) and `file_outcome_changed` (`management-access.spec.ts` pass -> fail). Manifest `acceptance.qualified=false`, `formalEquivalence=false`, exit 1.
- Raw evidence: [outer log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/browser-shard3-3.log), [shard stdout](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/shard3-3/run/logs/shard-2.stdout.log), [shard stderr](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/shard3-3/run/logs/shard-2.stderr.log), [verify log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/shard3-3/run/logs/verify.log), [manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/shard3-3/run/manifest.json).
- A later non-formal rerun (`node scripts/rerun-browser-failures.ts --run verification/v03/raw/browser/shard3-3/run --out verification/v03/raw/browser/rerun-shard3-3`) selected only that file, ran it serially in 15,051.226 ms, and passed 3/3 cases. It is `selected-strict`, `qualified=false`, `formalEquivalence=false`, and its input comparison was not fully verified. It is preserved at [rerun manifest](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/rerun-shard3-3/manifest.json), [rerun.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/rerun-shard3-3/rerun.json), and [rerun log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/rerun-shard3-3.log); it does **not** replace the failed formal run or requalify the 3-shard candidate.

This is a new parallel-only observed failure (`management-access.spec.ts`) and remains open; it is not X1 or X2.

## 4-shard diagnostic

`v03-diag-shard4-1` passed once with 123/123, verify pass, cleanup pass, and 13/13/14/13 files at `--max-parallel 4`. It saved only 5.41% over the 3-shard diagnostic and raised sampled peaks (total working set 6.45 GiB vs 5.75 GiB, process count 80 vs 73, node peak 3.26 GiB vs 2.84 GiB, Chrome peak 3.46 GiB vs 3.32 GiB). It is not qualified and not recommended.

## Recommendation

- **Retain formal browser acceptance serial.** Fresh formal delivery uses `pnpm test:browser:serial` (`--mode serial`), because a matching serial baseline is still required for a qualified comparison; a 2-shard run cannot by itself prove formal equivalence or shorten a fresh formal delivery.
- **Use/offer the two-shard candidate only for explicit comparisons** against a matching validated serial baseline: `--mode shard --shards 2 --strategy duration --max-parallel 2` (existing `pnpm test:browser:parallel --baseline "<green serial runDir>"`). It met the 25% median-saving target (39.98%) and passed three alternating formal pairs with 123/123, verify pass, and cleanup pass.
- **Distinguish daily non-formal benefit.** Diagnostic 2-shard runs without a baseline can provide non-formal development timing/exploration benefit, but they are non-formal, do not prove equivalence, and must not be presented as shorter formal delivery.
- **Exclude 3-shard and 4-shard candidates.** Three shards are not qualified because the formal series failed on its third first-attempt run; four shards are a single diagnostic with only 5.41% incremental gain and higher resource peaks. Do not adopt either without a new qualification series and fixing the observed failure.

## Limitations

- Serial and shard runs are single workstation measurements on a dirty but frozen tree; timings include verification and cleanup and are subject to host background load.
- Three formal pairs satisfy the V03 pair count, but this report is the investigation/decision record; final independent acceptance may append separately.
- Planned load is scheduling-only; correctness and equivalence are decided by the independent verifier against the matching serial baseline.
- See [resource-analysis.md](resource-analysis.md) for sampler limits and [qualification.md](qualification.md) for identity and residual open items.
