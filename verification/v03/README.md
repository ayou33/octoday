# V03 Verification Efficiency Evidence and Decisions

> Historical run paths in this phase refer to the [archived snapshot](https://github.com/ayou33/octoday/tree/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03). See the [retention policy](../README.md) for local fixtures and current validation.

Date: 2026-12-31 (runs); report captured 2027-01-01. Scope: V03 bounded Node regression concurrency exploration and browser test sharding qualification on frozen inputs. No product behavior, default command, formal acceptance policy, source, or test file was changed by this reporting work.

This directory records the V03 investigation and decision for [V03 — Find the fastest reliable schedule](../../docs/system-optimization/verification-efficiency.md#v03--find-the-fastest-reliable-schedule). V01 and V02 evidence remains historical and unchanged.

## Result

| Suite | Decision | Evidence |
| --- | --- | --- |
| Node regression (`pnpm test`) | Retain the current default (Node default concurrency = 7 file workers on this 8-logical-CPU host). No tested candidate beat default, so no candidate qualifies for the three-pair promotion gate. | [node-concurrency.md](node-concurrency.md), [raw/node-experiments](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/sequence.log) |
| Browser acceptance | Formal fresh-delivery acceptance remains serial (`pnpm test:browser:serial`). A two-shard duration-scheduled candidate (`--shards 2 --strategy duration --max-parallel 2`) passed three formal serial/2-shard comparison pairs with a median saving of 321,039.793 ms (39.98%, target >= 25% met) and is recommended for explicit comparison against a matching validated serial baseline, including the existing `pnpm test:browser:parallel` entry. It does not shorten a fresh formal delivery because it still requires a same-input serial baseline. | [browser-sharding.md](browser-sharding.md), [qualification.md](qualification.md) |
| Browser 3-shard and 4-shard candidates | Not adopted / excluded. The 3-shard formal series failed on its third first-attempt run (`management-access.spec.ts`), so the candidate is not qualified. The one 4-shard diagnostic passed but was only 5.4% faster than the 3-shard diagnostic with higher resource peaks. | [browser-sharding.md](browser-sharding.md), [qualification.md](qualification.md) |

## Reports

- [node-concurrency.md](node-concurrency.md) — Node default/c1/c2/c4 runs, timing, commands, limitations, and decision.
- [browser-sharding.md](browser-sharding.md) — serial, 2-shard, 3-shard, 4-shard runs, scheduling, failure record, recommendation, and non-formal rerun.
- [resource-analysis.md](resource-analysis.md) — shared-host sampler method, process/working-set peaks, and caveats.
- [qualification.md](qualification.md) — frozen input identity, pair equivalence, qualification outcome, X1/X2/X3 status, and residual limits.

Supporting audits and measurement change:

- [node-analysis.md](node-analysis.md) — V03 static audit of Node discovery, concurrency, wrapper semantics, and stopping criteria.
- [browser-analysis.md](browser-analysis.md) — V03 static audit of browser sharding, duration planning, verification gates, and safety limits.
- [isolation-review.md](isolation-review.md) — V03 isolation and resource ownership static review.
- [measurement-changes.md](measurement-changes.md) — browser version detection change (Windows metadata probe) that changed source identity after the V02 baseline.

## Frozen identity

All browser runs used the same frozen inputs and environment:

| Item | Value |
| --- | --- |
| Git revision / status | `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845` on `main`; working tree dirty, status SHA-256 `0d88e18110daf0115382a19d564b44386faccaed5f274c4f857854b7ed3d369d` |
| Source inputs (format 2) | digest `d7aa05f3160387e52d5c585a477b237af1d08d2f49a3b35daab6b2583426091c` |
| Browser specs | 53 files, directory SHA-256 `e6576e4160e44e90a3ef582e338a1da1785b9ffc9f97dde87f32676e37d48aba`, file-set digest `f9ed6119d5f1d045186ca9c77a23952f72fc50c92bc5f8932c0d5ecc63d91ec2` |
| Build (`dist`) | SHA-256 `d2bb04f670b55fecad918998cc87e47690470877be5bf293d9ca3a8f72d8b5cb`; 121 files, 7,367,192 bytes; [build.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/build.log) |
| Product digest | `5241403c3eba107d6407e09feac3c8372889b4cdcd3bce13a87ba202f0c1b970` |
| Dependencies | `pnpm-lock.yaml` SHA-256 `6e6a6ed7857447c06ded0472aa256a1153dd1ff31059a88a3292efb1092a39eb`; `package.json` SHA-256 `aefea8ed52b5e9e8a670b6960c5fcabedffe55a963524ed674be4d4ea8799f52` |
| Runtime | Node `v24.15.0`; pnpm `12.5.1`; playwright-core `1.65.1`; Chrome `159.0.8154.113` (`detected`) |
| Host | Windows 11 Pro `10.0.26300` x64; 8 logical CPUs (`availableParallelism` 8); 34,192,400,384 bytes total memory (~31.85 GiB) |
| Frozen input record | [raw/browser/inputs.before.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/inputs.before.json) |

## Quick numbers

- Current regression inventory at report time: **130 files** (119 `tests/*.test.ts` + 11 `verification/collaboration/*.test.ts`), 786 tests in every analyzed Node mode.
- Node regression, 786/786 tests passed in every analyzed mode (all exit 0): default **268.914 s**, c1 **725.674 s**, c2 **409.066 s**, c4 **282.622 s**. Default is fastest; c4 is 5.1% slower. See [node-concurrency.md](node-concurrency.md).
- Browser serial, 3 formal runs: 794,947.698 / 803,039.085 / 825,445.005 ms; median **803,039.085 ms**; 123/123 cases each.
- Browser 2-shard, 3 formal runs: 482,338.544 / 481,999.292 / 464,990.601 ms; median **481,999.292 ms**; 123/123 cases each; pair savings 312,609.154 ms (39.32%), 321,039.793 ms (39.98%), 360,454.404 ms (43.67%); median saving **321,039.793 ms (39.98%)**.
- Browser 3-shard formal: 383,634.846 / 398,804.890 / 399,600.733 ms; first two passed, third failed `management-access.spec.ts` (122/123). Not qualified. Diagnostic 3-shard passed once in 381,216.496 ms.
- Browser 4-shard diagnostic: passed once in 360,582.012 ms, 5.41% faster than 3-shard diagnostic, with higher resource peaks. Not qualified or recommended.
- Resource peaks: serial host-wide total working-set peak up to 3.65 GiB; 2-shard up to 5.00 GiB; 3-shard formal up to 5.69 GiB; 4-shard diagnostic 6.45 GiB. See [resource-analysis.md](resource-analysis.md).

## Decision and limitations

1. Retain Node default concurrency. All candidates were slower than default in one exploration run per mode; exact three-pair paired qualification is not required because no candidate beat the current default. Single exploration samples do not provide variance estimates.
2. Recommend the two-shard duration strategy with `--max-parallel 2` only for explicit comparisons against a matching validated serial baseline. Fresh formal delivery acceptance remains serial. Daily non-formal development benefit without a baseline is separate from formal equivalence and is not claimed as shorter formal delivery.
3. Keep 3-shard and 4-shard candidates excluded/not adopted. Preserve the 3-shard formal failure and do not replace it with the later non-formal rerun (3/3 passed in 15.05 s, `selected-strict`, `qualified=false`).
4. X1 (`execution-observation.spec.ts` / `cursor-mcp-overview.spec.ts`, exit `3221226505`) and X2 (`web-login-browser.test.ts` c4 file abort) were not reproduced by V03 full runs and remain unresolved/unqualified as before. X3 remains co-location only (serial groups are not machine-wide locks). The 3-shard `management-access.spec.ts` failure is a new parallel-only observed failure that remains open; no retry masks it.
5. `measurement-changes.md` records the browser version detection change and identity implications; the V02 baseline is not same-input for V03 formal comparisons because of that change.



## Final acceptance and the observed X1-family failure

The final integrated tree was verified on the frozen source/dist digests above:

- `pnpm build` passed ([raw/build.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/build.log)); `pnpm style:check` passed ([raw/style-check.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/style-check.log)); `node verification/t01/independent-final-review.ts` passed 57/57 (31.2 s, [raw/t01-independent-final-review.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/t01-independent-final-review.log)).
- The first complete `pnpm test` after experiment integration failed 785/786 in 241.5 s: `tests/workspaces.test.ts` line 129 received child exit `3221226505` from `server/cursor-workspace-hook.ts`. The original log is preserved at [raw/final/pnpm-test.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/final/pnpm-test.log). Five isolated runs of `tests/workspaces.test.ts` then passed 5/5 (logs: [workspaces-isolated-1.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/final/workspaces-isolated-1.log) through [workspaces-isolated-5.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/final/workspaces-isolated-5.log)). A second complete `pnpm test` passed 786/786 in 232.5 s with exit 0 ([raw/final/pnpm-test-2.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/final/pnpm-test-2.log)).
- This is recorded as an open X1-family Windows child-process exit issue (same `3221226505` code, different process than the historical browser cases), not as fixed or explained. It is non-blocking for the Node decision because the current default is retained and no V03 change is proposed; it remains a reliability risk that must be investigated before changing the default or claiming Windows concurrency stability. No retry replaces the recorded first failure.
- `git diff --check` remains exit 2 only for pre-existing mixed CRLF additions in `src/styles/layout.css` and `src/styles/views.css` from parallel UI work; [raw/final/diff-check.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/final/diff-check.log) is preserved. V01/V02 evidence and other agents' files were not modified.

## Later independent acceptance

Final independent acceptance: **ACCEPTED** by the independent reviewer after reviewing the integrated files, raw evidence, frozen identity, failed and passing full-regression logs, and other-task preservation. See [independent-review.md](independent-review.md). This report records decisions and evidence; it does not change the formal serial acceptance policy or claim that a parallel profile replaces a fresh serial baseline.
