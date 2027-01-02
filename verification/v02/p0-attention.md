# P0 Attention Scroll Restoration Closure

Status: Implemented and verified with targeted browser tests (full serial suite pending on main Agent)

Snapshot: `C:/Users/ayooo/AppData/Local/Temp/octoday-v011-v02-final`
Date: 2026-12-31

## Scope and files changed

- `src/components/Select.tsx`: derives legacy `children` options synchronously during the
  first render for plain `option`/`optgroup`/fragment/array children (including disabled
  inheritance and HTML option text/value semantics), and initializes the uncontrolled
  value from the same first-render items. The hidden native select mirror remains
  authoritative for helper-component options and later child updates.
- `src/styles/layout.css`: reserves a stable count box (`min-width: 8em; text-align: right`)
  for `.history-count`; removed the `.workspace-scroll[data-inbox] { overflow-anchor: none; }`
  masking rule.
- `src/App.tsx`: removed the `data-inbox` attribute that only existed for the masking rule
  (file now matches HEAD).
- `tests/browser/attention-preparation.spec.ts`: added restore-time toolbar-height
  assertions to the existing regression test (line 52 assertion unchanged) and added a
  multi-viewport/filter/loading/count/clamp test.
- `verification/v02/p0-attention.md`: this record.

`src/tasks/TaskAttentionList.tsx`, `src/tasks/AttentionNavigation.tsx`,
`src/tasks/TaskHistory.tsx`, and `src/styles/task-notifications.css` were not changed in
this closeout; existing scope/scroll-restoration semantics are preserved.

## Root cause

1. **Transient toolbar reflow from custom Select initial measurement.**
   With legacy `children`, `Select` started with `domItems = []`; the trigger therefore
   rendered an empty label on the first commit. A child `useLayoutEffect` then copied
   options from the hidden native `<select>` and set state, producing a second commit
   with the real labels. The toolbar's wrapped height changed from 94.25 px (empty
   labels) to 134.25 px (labels). The App's scroll reset and attention scroll restoration
   ran in the first commit, before that second layout; with browser scroll anchoring
   enabled (the default), the toolbar growth above the list adjusted `scrollTop` by
   +40 px (691 → 731). Adding only `overflow-anchor: none` hid the scrollTop adjustment
   but left the restore-time layout change in place.
2. **Loading/count wrapping jitter at narrow widths.**
   The `history-count` text width decided whether it shared the filter row or wrapped to
   its own row at 390 px: loading `待处理` was 45 px wide and fit beside the 265 px
   filters (toolbar 108 px), while loaded `12 项待处理` was 81.16 px and wrapped to a
   third row (toolbar 134.25 px). Count changes could similarly flip the row.

## Measurements

Before fix (fresh snapshot build; CSS `overflow-anchor: none` was overridden at runtime
to `auto` in the diagnostic probe to observe the underlying reflow):

- 390x650 return: saved `top = 691`; restored `scrollTop = 731` (+40 px); first list row
  top `-321.09 px` (correct `-281.09 px`); final toolbar height `134.25 px`.
- Prior failing V02 run (`verification/v02/raw/final-browser-serial/rerun-1/logs/shard-0.stdout.log`):
  `assert.ok(Math.abs(await scroll() - top) < 2)` at spec line 52 failed; earlier
  probe recorded toolbar `94.25 px` at restore then `134.25 px` later.
- Loading vs loaded at 390x650 before count reservation: loading toolbar `108 px`
  (`history-count` width 45 px, top 304 px) vs loaded `134.25 px` (width 81.16 px,
  top 337 px).
- Shrink clamp probe at 390x800 (12 items): saved `top = 516`; after resolving 8 items
  (4 rows) legal max = `69`, restored `scrollTop = 69` (clamped).

After fix:

- 390x650 return: saved `top = 691`; restored `scrollTop = 691` (delta 0); toolbar height
  `134.25 px` at first painted frame, at scroll restoration, and at final layout; first
  list row top `-281.09 px`; computed `overflow-anchor` is the browser default `auto`.
- Loading/loaded at 390x650: toolbar `134.25 px` in both states; `history-count` width
  `120 px` in both; child rows stable (switch top 257, filters top 297, count top 337).
- Multi-viewport probe (24 rows, 390x650 / 390x580 / 390x800 / 1280x900): return deltas
  all `0 px`; toolbar heights stable at `134.25 px` (narrow) and `68 px` (1280x900).
- Clamp probe at 390x800: saved `top = 516`, new max `69`, restored `69`.
- Regression test records every `.workspace-scroll.scrollTo` call during return and
  asserts the toolbar height at restore equals the final height (would be 94.25 vs
  134.25 on the old code).

## Regression coverage added

`tests/browser/attention-preparation.spec.ts`:

- Existing pending-sequence test now also patches `main.scrollTo` and asserts restore-time
  toolbar height equals final toolbar height; original `<2 px` scroll assertion is
  unchanged.
- New `inbox navigation keeps toolbar layout stable across viewports, filters, and
  loading states` covers:
  - 390x650, 390x580, 390x800, 1280x900;
  - consecutive items (`下一项` twice), browser back/forward, link return;
  - project, iteration, and action type filter changes, including empty project/kind
    results and selected custom Select values;
  - empty, loading (gate-delayed attention request), loaded, and live count changes;
  - content shrink clamping to the legal max scroll (saved offset > new max);
  - restore-time toolbar-height equality, toolbar height stability, and no horizontal
    overflow.

## Commands and results

Run in the snapshot (isolated harnesses clean themselves; diagnostic probe scripts were
removed):

```text
pnpm build
node --test --test-concurrency=1 tests/browser/attention-preparation.spec.ts
node --test --test-concurrency=1 tests/browser/task-history.spec.ts tests/browser/accounts-view.spec.ts tests/browser/model-options.spec.ts tests/browser/preferences-view.spec.ts
node --test --test-concurrency=1 tests/browser/engines-view.spec.ts tests/browser/experiences-view.spec.ts
node --test --test-concurrency=1 tests/browser/collaboration.spec.ts
pnpm style:check
```

Observed (Node v24.15.0, Windows 11 x64, snapshot):

- `pnpm build`: exit 0 (baseline snapshot 13.41 s; final after fix 4.76 s).
- `attention-preparation.spec.ts`: **3 passed, 0 failed** (~18.6–19.9 s across runs).
- task-history / accounts-view / model-options / preferences-view: **6 passed, 0 failed** (23.4 s).
- engines-view / experiences-view: **4 passed, 0 failed** (17.7 s).
- collaboration: **3 passed, 0 failed** (28.3 s).
- `pnpm style:check`: all baselines unchanged; no new color/font/radius/z-index/property
  violations.

## Residual risk

- `Select` helper-component option providers (`TaskTypeOptions`, `ApprovalOptions`,
  `EngineOptions`, `ExecutorOptions`) are still mirrored from the hidden native select
  after mount, so those selects retain a post-mount state update. They are not used in
  scroll-restored attention/task-history toolbars today; if they later move there, the
  same first-render guarantee should be extended to structured options.
- `.history-count` reserves 8em; extreme count strings wider than that could still
  exceed the reservation and change wrapping at a boundary width. Typical zh/en counts
  and loading text fit unchanged and stay right-aligned.
- Targeted coverage is zh-CN at the four listed viewports plus the listed page flows;
  main Agent still runs the full serial browser suite for formal acceptance.
- No full suite or full browser suite was run here per instructions.
