# V01.1 and V02 Delivery and Acceptance

> Historical run paths in this phase refer to the [archived snapshot](https://github.com/ayou33/octoday/tree/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v02). See the [retention policy](../README.md) for local fixtures and current validation.

Date: 2026-12-31. Scope: V01.1 defect closure and V02 selected execution, strict qualification, bounded diagnostics and failure reruns. Formal browser acceptance remains serial; V03-V05 were not implemented.

## Integrated delivery

The V01.1 and V02 implementation was merged into the main working tree on top of the latest existing changes. A pre-integration backup of all modified and untracked main-workspace files was created outside the repository and verified, without changing the Git index. Other agents' Select/BrandLogo/icon/style/help/browser-test work was retained. Shared files were integrated by content:

- `tests/support.ts` keeps the other session's Select test helpers and adds resource ownership/cleanup.
- `src/styles/run.css` keeps the latest UI work and adds the short-viewport toolbar fix.
- `tests/browser/experiences.spec.ts` keeps the Select migration and adds the animation wait.
- `src/App.tsx` and `src/styles/layout.css` retain the latest attention/Select work while removing the scroll-anchoring mask and fixing the root reflow causes in `Select` and `.history-count`.
- `docs/system-optimization/*`, `docs/development*.md`, `AGENTS.md`, and `package.json` carry the delivered command/documentation updates.

The detailed implementation records are [UI and stability](v011-ui.md), [test environment cleanup](v011-support.md), [crash diagnostics](v011-h4.md), [runner and verifier](v02-runner.md), [failure reruns](v02-rerun.md), [attention scroll closure](p0-attention.md), [T01 and identity closure](p0-t01-identity.md), [rerun/mode/native cleanup closure](p0-rerun-cleanup.md), and [final independent review](final-independent-review.md).

## Closed defects and changes

| Item | Root cause and fix | Evidence |
| --- | --- | --- |
| U1 narrow/short toolbar | A wrapped sticky toolbar consumed a short output viewport. The viewport is now a size-query container and the toolbar stays in flow below 240 px while remaining sticky on taller layouts. | `tests/browser/approval-position.spec.ts` viewport/real-click coverage; [UI report](v011-ui.md) |
| T1 experience alignment | Two bounding-box reads straddled the dialog entrance animation. The test now waits for dialog animations to finish; assertions are unchanged. | [UI report](v011-ui.md) |
| T2 todo collapse | Expansion ran after the filter render and could also race list loading. The test waits for the loaded list and observable expanded/collapsed states; real interactions and assertions remain. | [UI report](v011-ui.md) |
| P0-1 attention scroll | Legacy `Select` children were first mirrored by a post-render layout effect, so the toolbar changed from 94.25 px to 134.25 px after scroll restoration; the count text also changed wrapping between loading and loaded states. Legacy plain options are now derived synchronously on the first render, `.history-count` reserves a stable 8em box, and the scroll-anchoring mask was removed. | 390x650 restore `691 -> 691` (was `731`), 24-row viewport probes and clamp probe; [attention report](p0-attention.md) |
| H1 setup cleanup leak | Harness/server/browser setup failures skipped cleanup or left original and cleanup errors conflated. Resources are registered when created and every cleanup step runs, with original failure preserved first. | `tests/support-cleanup.test.ts` |
| H2 abrupt exit cleanup | JavaScript lifecycle hooks cannot run after abrupt death. Browser shards and the native regression wrapper use an owned resource registry and safe outer sweep; recorded paths are validated and dead-owner/resource scoping prevents unrelated cleanup. | `tests/test-resource-registry.test.ts`, `tests/run-regression-tests.test.ts`, [cleanup report](p0-rerun-cleanup.md) |
| H3 cleanup chain | A failed close/stop/directory/custom step could skip later steps. Each step now runs independently with bounded close/stop and all errors aggregated. | `tests/support-cleanup.test.ts` |
| H4 crash evidence | Reports lacked bounded file lifecycle facts and log bounds. Reporter records observed/classified failure facts, file start/complete/summary state, bounded and redacted logs; runner stores bounded stderr tail and lifecycle diagnostics in the manifest. | `tests/browser-test-h4-diagnostics.test.ts`, `tests/browser-test-v02-faults.test.ts` |
| P0-2 T01 snapshot dependency | `verification/t01/independent-final-review.ts` copied runner scripts without `scripts/test-resource-registry.ts`. The file was added and a local-import completeness guard now fails clearly on missing snapshot dependencies. | T01 command: 57/57 passed |
| P0-3 input identity | Source input capture missed the new registry, rerun driver and serial-group config and used fixed prefix lists. Capture now follows transitive local imports and includes runtime/config roots with format version 2; baseline preflight rejects missing/old/mismatched input identity. | `tests/browser-test-input-identity.test.ts`; old V01/V02 raw baselines report input changes |
| V02 selection and qualification | Added repeatable `--file` serial selection; manifest schema 2 requires a valid selection, rejects `selection: null`, records full discovery/selected/excluded/requested files/digests/source; selected runs are always non-formal even when all files are selected or `--formal` is requested. Legacy schema 1 manifests remain readable. | `tests/browser-test-v02-selection.test.ts`, `tests/browser-test-v02-faults.test.ts` |
| V02 reruns | `scripts/rerun-browser-failures.ts` safely reconciles manifest, assignments, events, outcomes, exits and lifecycle diagnostics; rejects unsafe/inconsistent scope; selects failed/uncertain files conservatively; preserves originals; links a new non-formal run; reports input changes; never executes embedded commands. | `tests/browser-test-rerun.test.ts`; historical reruns below |
| Mode expression | Selected runs now use `acceptance.qualification=selected-strict` and `strict=true` with explicit non-formal notes; full formal is `formal/strict=true`, diagnostic remains `diagnostic/strict=false`. Strict selected skips/TODO/failures still fail. | V02 faults/selection tests and terminal/verifier assertions |
| Native regression cleanup | `pnpm test` now uses `scripts/run-regression-tests.ts`, preserving native `node --test` discovery/concurrency/output/exit behavior while sweeping dead-owner recorded resources after a child dies. Unrecorded/POSIX orphan-child limits remain explicit. | `tests/run-regression-tests.test.ts` |

## Commands

```text
pnpm test
pnpm test:browser:serial
pnpm test:browser:verify --run <runDir> [--baseline <baselineRunDir>] [--formal] [--json]
pnpm test:browser:selected --file tests/browser/approval-position.spec.ts [--file <path> ...]
pnpm test:browser:rerun --run <runDir> [--dry-run] [--out <newRunDir>]
```

`test:browser:selected` rejects an invocation without `--file`; it cannot accidentally become a full formal run. Selected and rerun runs may exit 0 when all selected cases pass, but always record `qualified=false`, `formalEquivalence=false`, and `qualification=selected-strict`. They are never valid comparison baselines. `test:browser:serial` and the complete `pnpm test` remain the formal/complete acceptance entries.

## Final acceptance results

Environment: Windows 11 Pro 10.0.26300 x64, Node v24.15.0, pnpm 12.5.1, Chrome 159.0.8154.113, revision `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845` plus the integrated working-tree implementation. Full command logs are under `verification/v02/raw/final-commands/`.

| Check | Result |
| --- | --- |
| `pnpm build` | exit 0; 121 dist files, 7,367,192 bytes; dist SHA-256 `d2bb04f670b55fecad918998cc87e47690470877be5bf293d9ca3a8f72d8b5cb` |
| `pnpm style:check` | exit 0; all baseline counts unchanged |
| `git diff --check` | exit 2 only because existing modified style files contain mixed CRLF additions from parallel work (mostly `layout.css`/`views.css`); no attempt was made to normalize unrelated lines |
| Targeted V01.1/V02/docs tests | 148 passed, 0 failed, 0 skipped/cancelled (66.3 s) |
| `node verification/t01/independent-final-review.ts` | exit 0; 57 passed, 0 failed (27.0 s) |
| `pnpm test` | 129 files (118 `tests/*.test.ts` + 11 collaboration), 776 tests, 776 passed, 0 failed/skipped/todo/cancelled; 245.1 s; exit 0 |
| `pnpm test:browser:serial` | run `20261231T144100Z-6ff666aa`; 53 files / 123 cases, 123 passed, 0 failed/skipped/todo/cancelled/timed-out; 774.6 s; exit 0; `complete=true`, selection `full/fullSuite=true`, acceptance `formal/strict=true/qualified=true/formalEquivalence=true`, cleanup ok, independent verification passed |
| Source/build identity after run | source digest `831c9c8f62508510dc65f09cdd4a117f2ffcef79fdb9b7361c6cceebc3802ead` and dist digest `d2bb04f6…b5cb` identical before and after; `verification/v02/raw/final-browser-serial-2/inputs.before.json` and `inputs.after.json` |
| Independent verifier | `browser-test-verify --run .../run --json`: `ok=true`, 53/53 files, 123/123 cases, `runFormalEligible=true`; saved as `verification/v02/raw/final-browser-serial-2/verify.json` |

The final browser run is the formal serial baseline for these frozen inputs. It does not establish parallel equivalence with a shard run.

## Preserved failures and historical reruns

The original failed browser acceptance and its failed diagnostic rerun are retained unchanged:

- First closeout run `20261231T113807Z-a0baedb3`: 53 files / 122 cases, 121 passed, 1 failed (`attention-preparation.spec.ts`), 699.9 s, exit 1; under `verification/v02/raw/final-browser-serial/run`.
- Pre-fix rerun `rerun-20261231t115034z-b2450780`: same failure, under `verification/v02/raw/final-browser-serial/rerun-1`.

Historical reports validated with the real rerun command (originals remain byte-identical; hashes checked before/after):

| Historical run | Dry-run selected | Actual rerun | Result |
| --- | --- | --- | --- |
| `verification/v01/raw/browser-serial/run` (`20261231T085026Z-42afe1ea`) | only `tests/browser/approval-position.spec.ts` | `rerun-20261231t145630z-ec935fe6` under `verification/v02/raw/rerun-v01` | selected run passed; `selection.source=rerun`, `sourceRunId` set, `qualification=selected-strict`, `qualified=false`, `formalEquivalence=false`; independent verifier `runFormalEligible=false`, diagnostic verdict |
| `verification/v02/raw/final-browser-serial/run` (`20261231T113807Z-a0baedb3`) | only `tests/browser/attention-preparation.spec.ts` | `rerun-20261231t145740z-d6ec43b8` under `verification/v02/raw/rerun-v02-attention` | 3/3 cases passed; `selection.source=rerun`, `sourceRunId` set, `qualification=selected-strict`, `qualified=false`, `formalEquivalence=false`; independent verifier `runFormalEligible=false` |

The rerun driver reported source, test, dist, package and dependency identity changes against both older runs; neither rerun implies the original versions passed.

## Residual limits and unresolved items

- V03 was not started. Formal policy remains serial. X1 (`3221226505`), X2 (historic c4 file-level abort) and X3 (serial groups are not machine-wide locks) remain open inputs for V03; none was proven resolved by non-reproduction.
- Legacy schema-1 manifests without selection remain readable by compatibility requirement; relabeling a schema-2 manifest as schema-1 is a tampering edge outside verifier trust. New schema-2 data cannot silently drop/null selection.
- Select options supplied as helper components still mirror from the native select after mount; current attention/task-history toolbars use plain options. Extremely long counts beyond the 8em reserve could still wrap at boundary widths.
- The native regression wrapper covers recorded temporary directories; unrecorded resources and orphan child processes on POSIX after abrupt parent death require further owner-PID tracking in V03 cleanup work.
- `git diff --check` reports mixed line-ending additions in pre-existing style files from parallel work; this is recorded rather than globally normalized.
- No V03 parallel qualification, V04 affected-check map or V05 CI rollout was performed.
