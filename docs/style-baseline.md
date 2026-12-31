# Style Baseline and Regression Matrix

This file is the shared baseline for style convergence and applies to the main workbench, the standalone Todo page, and the public collaboration guest page. Design principles follow the [project style layer conventions](../AGENTS.md#styling-layers-and-reuse): prefer reusing `src/styles/tokens.css` and shared classes in `src/styles/`, and do not create a parallel palette or component set in feature styles.

Existing deviations are frozen in `scripts/style-debt-baseline.json`; later batches may only reduce debt and must not add equivalent new patterns. This file and the check script do not replace visual acceptance; each batch of changes still requires manual review against the matrix below.

## Minimum standard baseline

### Colors and themes

- Canvas, surface, border, and text use only `--canvas`, `--surface*`, `--line*`, `--ink*`, and `--muted*`.
- Interactive colors use `--brand-ink` (links/text), `--brand-500/600` (borders/focus/icons), and `--brand-tint*` (soft background); solid primary buttons keep `--primary-1/2` and `--on-brand`.
- Semantic colors use only `--ok*`, `--warn*`, `--danger*`, `--alert*`, `--info*`, and `--violet*`; plan and schedule states use `--schedule-*` as the single source and do not define separate `--plan-tone/fill/ink` in `plans.css`.
- Theme switching overrides only through `[data-theme="dark"]` in `tokens.css`; feature CSS does not hardcode light- or dark-specific color values. Dynamic user data and canvas drawing colors (such as plan marker colors and run borders/decorations) are exceptions but must state the reason in code.
- Body and caption text maintain readable contrast: small-size semantic text targets ≥ 4.5:1. Light success text uses `--ok: #0f7a43`; the running badge uses a high-saturation green background with white text `--status-running-ink: #ffffff` (background `#008745`, identical in light and dark, text contrast 4.61:1; this is the brightest usable high-saturation green that meets 4.5:1), and orange warning small text uses `--alert` (dark orange text on a light background; borders/emphasis still use `--orange`). Future semantic colors must likewise meet small-text contrast requirements.

### Typography

| Role | Baseline |
| --- | --- |
| Page main title | `clamp(25px, 2.4vw, 30px)`, `24px` on mobile |
| Dialog / primary card title | `18px` / `650` |
| Panel title | `15px` / `650` |
| Subsection title | `14px` / `650` |
| Default body text and controls | `13px` |
| Secondary body text and help | `12.5px` |
| Captions and metadata | `12px` |
| Badges and status | `11.5px` |
| Counts and eyebrow text | `11px` (the smallest size is used only in this context) |

- Prefer `--text-xs/sm/base/md/lg/xl/2xl` for font sizes; do not add near-neighbor values such as `10px`, `10.5px`, `13.5px`, or `14.5px`.
- Font weights uniformly use `--weight-*` tokens from `tokens.css` and no longer write numeric weights directly (except `inherit`): `--weight-regular` (400 body), `--weight-medium` (500 weak emphasis), `--weight-emphasis` (550 label emphasis), `--weight-control` (600 buttons and interactive controls, unified across the main workbench, Todo, and guest pages), `--weight-title` (650 panel/card/subsection titles), `--weight-strong` (700 page main titles and strong headings).
- Unitless line heights uniformly use `--leading-*` tokens: `--leading-solid` (1 single-line track/badge), `--leading-tight` (1.2 compact single line/eyebrow), `--leading-heading` (1.35 card and subsection titles), `--leading-compact` (1.4 compact labels), `--leading-ui` (1.5 interface captions), `--leading-body` (1.55 default body), `--leading-reading` (1.6 inputs and paragraphs), `--leading-longform` (1.65 long-form text and help), `--leading-markdown` (1.7 Agent Markdown). Only fixed geometric dimensions keep pixel line heights (such as `20px` for badge/button tracks), `0`, or `var(--rich-line-height)` / `calc(...)` geometric values.
- Chinese UI uses no negative letter spacing by default; uppercase eyebrow text may keep letter spacing around `.12em`.

### Space, geometry, and layering

- Layout spacing uses `4 / 8 / 12 / 16 / 20 / 24 / 32px`; `2–6px` micro-spacing is allowed between icons and text.
- Page gutters follow `.main-content`: desktop `32px 34px 56px`, `≤1050px` horizontal `24px`, `≤760px` `20px 14px 36px`; the gap between the page title area and content below is uniformly `24px` on desktop and `16px` on mobile.
- Horizontal padding for panels/rows: `20px` on desktop, `14px` on mobile; nested areas use `14–16px`.
- Corners use `--radius-check 4` (checkbox) and `--radius-xs 6 / sm 8 / md 10 / card 12 / lg 14 / xl 18 / pill 999`; `50%` is only for circles.
- Control heights use `28 / 32 / 34 / 38px`; `28` for compact icons/labels, `32` for small controls, `34` for compact buttons/filters, `38` for standard buttons/inputs. Row containers may reach `40–44px`; do not add isolated intermediate values.
- Borders are uniformly `1px`; selection and emphasis use color or `inset box-shadow` without changing border width. Dashed borders express only "pending/placeholder."
- Shadows use only `--shadow-xs/sm/md/lg` and `--primary-shadow`; overlays use `md/lg`, and panels use `sm`.
- Global shell and overlay layering uses tokens: `--z-sticky` (fixed action dock) → `--z-topbar` (desktop top bar) → `--z-chrome` (narrow-screen sidebar navigation, guest sticky navigation) / `--z-chrome-front` (narrow-screen fixed shortcut group) → `--z-popover` (dropdown and popover overlays) → `--z-tooltip` (tooltip overlay) → `--z-menu` (global/context menus); add a token before using a new overlay layer.
- Local stacking inside components (text/icon elevation, pseudo-element backers, sticky headers or corner badges inside a component, local dragging elevation) allows only bare integers `-1` to `3` or `auto`; local bare values must not cover overlays across components; the gate already forbids bare `z-index` values of `4` and above and `-2` and below.
- Main workspace maximum width is `1440px`; Todo `880px` and Guest `840px` are retained as standalone page widths, and form dialogs keep `700 / 900 / 1000px`.

### Components and states

- Base components: Button, IconButton, Input/Select/Textarea/Search, Checkbox/Radio, Panel/Card, ListRow, Status, Chip/Badge, Segmented Tabs, Dialog/ConfirmDialog, Notice/Error, Empty, Progress, Disclosure.
- States must cover default, hover, active, selected, focus, disabled, loading, error, and empty; the same component must not create different appearances on different pages.
- Keyboard focus uses an opaque 2px outline via `:focus-visible` (`--focus-outline`); input-like focus uses a `brand-500` border and 3px `--ring`; low-opacity outlines are forbidden as the only focus indicator.
- Confirmation dialogs on all three surfaces (main app `ConfirmDialog`, standalone Todo delete confirmation, guest `confirmDialog`) put initial focus on the **cancel button**; after closing with Esc/cancel, focus returns to the control that opened it (restored at the end of a macrotask after unmount, without overriding new user focus); dialogs with body text associate it through `aria-describedby` (the guest confirm dialog uses `aria-labelledby` pointing to `<h2>` and no longer sets a duplicate `aria-label`); all three lock background scrolling under `html:has(dialog:modal)` (`overflow: hidden; overscroll-behavior: none`).
- Guest card padding is `20px` on desktop and `14px` on narrow screens (`≤560px`), with card shadow at the panel tier `var(--shadow-sm)`; guest `.btn` and input heights use `--control-lg` (38px), compact buttons `.btn.sm` use `--control-md` (34px), hover borders use `--brand-500`, and disabled opacity uses `--disabled-opacity`, matching main app controls.
- The new task / follow-up dialog (`.composer-layout`) uses `12px` inner column spacing (`18px` desktop column gap, `18px` divider inset) and `16px 20px` dialog scroll area padding (`16px 14px` narrow); collapsed configuration cards `.optional-fields` use uniform padding `8px 12px`, and on narrow screens (`≤759px`) stay full-width single-column cards rather than splitting into half-width columns that wrap titles unevenly.
- Disabled states uniformly use `--disabled-opacity` and the default cursor; do not create separate disabled colors.
- Touch uses `.quiet-actions` and `@media (hover: hover)`; action buttons must be visible on touch devices.
- Do not use native `window.confirm` / `alert` for business confirmation or asynchronous error feedback; use the shared Dialog system (guest pages use a custom confirmation `<dialog>` and an error `<dialog>` with `role="alertdialog"`). Checkboxes site-wide use a pure-CSS custom `input[type=checkbox]` form (16×16px, `--radius-check` corners, `--muted-2` border, `--brand-600` checked fill with `--checkbox-check` / `--checkbox-dash` icons, falling back to native `appearance: auto` in `forced-colors` high-contrast mode), without `accent-color` or extra SVG child variants (`.check-soft` has been removed); file selection, progress bars, color inputs, and disclosure triangles are handled by shared controls or unified styles.
- Table headers uniformly use global `thead th` (`--surface-2` background, `--muted` text, `--text-xs`, `--weight-title`); do not set header weights separately in individual tables. Density has two tiers: default standard density `11px 14px` (outer columns `20px`, such as task history `.history-table`) and compact variant `.table-compact` (`8px 10px`, outer columns `12px`, used for the MCP matrix `.mcp-matrix` and storage statistics `.storage-projects`; help tables use the same compact padding). Column alignment rules are written on component/table class selectors (such as `.help-table :is(th, td):last-child`) and do not rely on CSS import order to override global last-column alignment. Business column widths (`.history-col-*`, the MCP matrix first column `min-width`, and so on) stay with each table; wide tables sit inside internal horizontal scroll containers such as `.table-scroll`, `.mcp-matrix`, `.help-table-wrap`, or `.storage-projects`, and must not cause page-level horizontal overflow.
- Icon sizes are uniformly `12` (status, badge icons) / `14` (chevrons, metadata, link arrows) / `15` (inline action buttons and body icons) / `17` (lists, forms, sidebar navigation, and icon buttons) / `20` (section titles, brand/display icons); the TSX `size` prop uses only these five tiers (`tests/style-baseline.test.ts` guards it). Lucide icon sizes render width and height through the component `size` prop; CSS custom properties cannot drive that prop, so no `--icon-*` token is created. Line width uniformly uses Lucide's default `2` (do not pass `strokeWidth` separately); vertical alignment follows `base.css` `svg { flex-shrink: 0; vertical-align: middle }` and flex/grid centering in buttons and icon containers.

### Responsive

- Cross-page breakpoints: `1360 / 1050 / 940 / 760 / 560 / 460px`; retained component-internal breakpoints are `640`, `540`, paired boundaries `1100` (`min/max` pair), `760/759` (`min/max` pair), and the `370` lower limit; retired and merged: `980`, `900` (merged into `940`), `700` (into `640`), `600` (into `560`), `520` (into `540`), `420` (into `460`) — `tests/style-baseline.test.ts` forbids these 6 old breakpoints from returning.
- Touch hover: `:hover` rules without a paired `:focus` and not `.quiet-actions` are uniformly placed inside `@media (hover: hover)` (keeping the original position to preserve cascade order); fallback branches with `:focus-visible` / `:focus-within` stay outside the media query so keyboard and touch focus remain usable. `.quiet-actions` and Todo row actions (`.todos-item-actions`) are fully visible directly under `@media (hover: none)`.
- Narrow screens (`≤760px`): the top inset of the sticky `.log-toolbar` is adjusted to `14px` (desktop stays `10px`) so that the first row of text does not sit tight against the sticky bar's lower edge in short viewports.
- Component-internal layout prefers `@container`, avoiding piling all responsive logic into page-level `@media`.
- Viewport height uses `100dvh`, never `100vh`.
- Rules for the mobile top bar, sidebar, and fixed action bar belong to the workbench shell and do not depend on CSS import order.

## Style debt checks

### Commands

| Command | Purpose |
| --- | --- |
| `pnpm style:check` | Scan style debt and compare against `scripts/style-debt-baseline.json`; exits non-zero when the baseline is exceeded |
| `pnpm style:baseline` | Re-record the baseline after confirming that no new debt was added and only existing debt was reduced |
| `node --test tests/style-baseline.test.ts` | Run the style baseline regression tests; `pnpm test` includes them automatically |

### Check scope

[scripts/check-styles.ts](../scripts/check-styles.ts) scans `src/**/*.css` (excluding `src/assets/**`) and `server/collaboration/guest-styles.ts`:

- **Hardcoded colors**: `#hex`, `rgb()/rgba()`, `hsl()/hsla()` in declared values outside `src/styles/tokens.css`. The Todo page already references main tokens through aliases; when generating the guest page in `guest-styles.ts`, it reads the `:root` and `[data-theme="dark"]` declaration blocks from `src/styles/tokens.css` directly (also injecting a system dark media fallback block), with semantic aliases pointing to main tokens such as `--canvas`, `--brand-ink`, and `--overlay`, keeping only 3 decorative glow/shadow color values such as `--bg-glow`.
- **Unused CSS variables**: custom properties defined in CSS but not referenced through `var(...)` in `src` styles/scripts or guest styles.
- **Non-standard font sizes**: `font-size` or `font` shorthands containing `px` sizes that do not use `var(--text-*)` and are not in the allowed values `11px / 24px / 30px / inherit / clamp(25px, 2.4vw, 30px)`.
- **Non-standard radii**: every space- or `/`-separated component of `border-radius` and logical corner properties must be `var(--radius-*)` (including `calc(...)` based on `--radius-*`), `0`, `50%`, or `inherit`; mixing a token and a bare value such as `var(--radius-sm) 3px` is a violation.
- **Bare `z-index`**: any `z-index` other than `auto`, `var(--z-*)`, and the local stacking range integers `-1` to `3`; the `rawZIndex` baseline is tightened to `0`.

In addition, `pnpm style:check` also runs two **hard gates** (not written to the baseline JSON; the violation count must always be 0, and any violation exits non-zero):

- **Non-standard font weights `nonStandardFontWeights`**: `font-weight` may only be `var(--weight-*)` or `inherit`.
- **Non-standard line heights `nonStandardLineHeights`**: `line-height` may only be `var(--leading-*)`, `var(--rich-line-height)`, `0`, a pixel value, or a geometric value containing `calc(...)`.

### Registered non-token font size and radius exceptions

The following **8 font sizes** and **8 radius declarations** have been individually reviewed and confirmed as platform or geometric display exceptions; the bare values are retained and frozen in `scripts/style-debt-baseline.json` (`nonStandardFontSizes: 8`, `nonStandardRadii: 8`); `tests/style-baseline.test.ts` locks exact `(file, property, value)` signatures, so swapping a value for an equal count in the same file also fails. New exceptions must update this table, the test signature list, and the confirmed baseline together.

**Font size exceptions (8)**

| Location | Value | Selector and reason for retention |
| --- | --- | --- |
| `src/styles/base.css` | `16px` | `h2` global base element default: a document-level heading fallback between `--text-xl` (15px) and `--text-2xl` (18px); panel/dialog titles are overridden by component classes |
| `src/styles/responsive.css` | `16px` | `.run-interactions--reply :is(textarea, input[type=password])` (inside narrow media query): mobile iOS Safari input focus anti-zoom platform limit (below 16px triggers page zoom) |
| `src/styles/run.css` | `16px` | `.run-guidance input[type=text]` (inside `max-width: 540px` media query, merged from `520px`): narrow-screen iOS input focus anti-zoom platform exception |
| `src/styles/run.css` | `16px` | `.markdown h2`: Markdown body heading hierarchy needs to bridge `h1` (20px) and `h3` (`--text-lg` 14px); using 15px would compress the hierarchy gap |
| `src/styles/run.css` | `20px` | `.markdown h1`: Markdown body level-1 heading reading hierarchy (distinct from interface panel titles `--text-2xl` 18px) |
| `src/styles/views.css` | `22px` | `.project-icon-preview .project-icon-emoji`: emoji glyph size inside the 28px icon preview box, a graphic size rather than a text role size |
| `src/styles/views.css` | `19px` | `.quality-metrics strong`: large numeric KPI readout size for quality metrics, not a body or heading role |
| `src/styles/views.css` | `16px` | `.commands-fold-summary h2`: command group collapsible heading, following the global `h2` 16px heading tier |

**Radius exceptions (8 declarations across 6 rules)**

| Location | Property and value | Selector and reason for retention |
| --- | --- | --- |
| `src/styles/plans.css` | `border-radius: 1px` | `.plan-event-edge::after`: 2px-wide × 9px-high drag indicator strip; a radius of half the width (1px) creates semicircular ends, while the smallest token `--radius-xs` (6px) would change the capsule shape |
| `src/styles/run.css` | `border-radius: 2px` | `.conversation-evidence h4::before`: subtle radius on a 3px-wide decorative vertical bar; 6px would turn the ends of the 3px bar into semicircular caps |
| `src/styles/views.css` | `border-radius: 3px` | `.project-icon-image`: proportional radius for a 15×15px icon thumbnail, matching the icon's own 15px optical size |
| `src/styles/views.css` | `border-start-end-radius: 3px`, `border-end-end-radius: 3px` | `.new-task-actions > .button:first-child`: inner seam radius on the main button of a split button, reduced to avoid a visible gap where it overlaps the adjacent button's outer corner |
| `src/styles/views.css` | `border-start-start-radius: 3px`, `border-end-start-radius: 3px` | `.new-task-actions > .button:last-child, .new-task-options > .button`: inner seam radius on the dropdown side of a split button (paired with the previous row) |
| `src/todos-page/todos.css` | `border-radius: 0 2px 2px 0` | `.todos-doc-progress > span`: subtle right-end radius on a 1.5px-high progress track fill (vertical radius constrained by track half-height); 6px does not apply |

### Limitations and usage conventions

- The baseline freezes the number of unhandled declarations by "rule + file" and only prevents **net increases**; removing one and adding one in the same file and rule (an equal-count swap) is not detected by the script and must be checked in code review.
- TSX inline styles, dynamic canvas colors, `box-shadow`, spacing, transitions, and padding are not checked; these still follow this file's baseline and reviews (font weights and non-geometric line heights have been included in the `pnpm style:check` hard gates; Todo refresh rule order, guest palette aliases, no native `alert`/`confirm`, mixed-radius rejection logic, and `--canvas` consistency are asserted by `tests/style-baseline.test.ts`).
- After fixing debt, first confirm light/dark and narrow-screen results, then run `pnpm style:baseline` to lower the baseline; do not loosen script rules just to make checks pass.
- **Baseline handling when moving rules across files**: the baseline freezes an upper bound by "rule + file", so moving an existing declaration unchanged to another file triggers the target file's limit. The process is: (1) before moving, record the totals per rule from `pnpm style:check`; (2) move declarations unchanged, without modifying property values or adding declarations; (3) after moving, run `pnpm style:check` again to confirm that each rule's **total did not increase** (only the file distribution changed); (4) then run `pnpm style:baseline` to refresh the file distribution and note the cross-file move in the commit message; if the total increased, you must first revert extra changes and are forbidden from refreshing the baseline directly to mask new debt.
- At the start of each batch, run `pnpm style:check`, and run it again at the end to confirm that the relevant rule counts decreased or did not increase.

## Fixed manual regression matrix

Each batch of style changes must be reviewed on at least the following pages and states. Viewports are fixed at `1440×900`, `1050×800`, `760×900`, `560×800`, and `390×844`; themes are fixed at light and dark; if motion is involved, also check `prefers-reduced-motion`.

| Page and entry | Normal state | Boundary/empty state | Interactive state |
| --- | --- | --- | --- |
| Projects `#/projects`, project/iteration details `#/projects/:id`, `/iterations/:iterationId` | Project list, iteration navigation, recent tasks, resources and quality panels | No projects, no iterations, archived projects/iterations, empty resources, no recent tasks | Create/edit/archive/restore, switch project and iteration, expand/collapse, hover and keyboard focus |
| Task history `#/runs` | Table, filter bar, pagination, session grouping | No tasks, empty filter results, archived tasks, very long titles/paths | Search, status/type filters, bulk selection, archive/delete/restore, paging |
| Task details `#/runs/:id` | Title, sidebar stages, Context/Overview/Conversation/Logs tabs | Running/failed/blocked/awaiting approval, archived, empty context, recovery prompt | Approvals and questions, input focus, follow-up messages, tool folding, copy, narrow-screen fixed action bar |
| Plans `#/plans` | Calendar, toolbar, legend, plan items and date marks | No plan items, multi-day events, overdue/not started/unscheduled, month switching | Create/edit/delete, drag/adjust, context menu, date mark colors and dialog |
| Preferences `#/preferences` (and prompts/commands/storage/collaboration) | Theme and language selection, default executor/task type, preference fields | Unsaved, save success, field validation failure, disabled items | Keyboard switching, hover, loading state, narrow-screen wrapping and action bar |
| Standalone Todo `/todos` | Manual todos and document todos groups, counts, filters | No manual todos, no document todos, no filter results, loading/failure, pairing page | Create/edit/delete, expand/collapse details, check/complete collapse, touch action visibility |
| Public collaboration guest page (entered via invitation link after the collaboration service is enabled) | Request form, request list, history, and theme switching | Empty requests, validation errors, read-only/closed state, very long descriptions | Expand/collapse, upload attachments, select iteration, refresh after submission, normal and dark themes |

> When reviewing, record the batch name, page, theme, viewport, and observations; if screenshots are produced, put them in an untracked local verification directory named `page-theme-viewport-state` and do not commit temporary screenshots.

### 2026-12-25 style convergence matrix checklist record (checked per measured `/ego-browser` results with user authorization)

Review environment: an isolated standalone instance (random port, separate temporary SQLite data directory and preferences file, containing 1 project, 1 iteration, 1 saved task with `start:false`, 1 manual todo, and test memories); viewports fixed at `1440×900 / 1050×800 / 760×900 / 560×800 / 390×844`, all light and dark combinations. The guest page was also verified on a separate HTTPS collaboration instance via Playwright `ignoreHTTPSErrors` directly against the real guest URL, and the same guest service was accessed through a local loopback proxy in `/ego-browser` to complete the 5 viewports × 2 themes matrix. Screenshots are saved in the untracked local verification directory `octoday-style-20261225/matrix/` (named `page-theme-viewport-state.png`, not committed to the repository).

| Matrix row | Checked | Viewport × theme result | Boundary/empty and interaction observations |
| --- | --- | --- | --- |
| Projects `#/projects`, project/iteration details | [x] | Project list, project details, and iteration details: 10/10 combinations have no page-level horizontal overflow and are readable in light/dark | Create/edit entries work; the new task dialog's collapsed cards are full width on `390px` (331px = 331px column width); after Esc, focus returns to the "New task" button (including when an input is auto-focused) |
| Task history `#/runs` | [x] | 10/10 combinations have `scrollWidth === clientWidth`, standard-density header `--weight-title` 650 | Searching a nonexistent keyword shows the "No matching tasks" empty state without overflow; wide tables scroll inside `.table-scroll`; bulk checkboxes use the unified 16×16 custom form |
| Task details `#/runs/:id` | [x] | 10/10 combinations have no page-level horizontal overflow | At 390px, switching among the 4 tabs "Execution Process / Task Overview / Task Context / Tools & Logs" has no overflow; `.log-toolbar` measured top inset `14px`, first-row controls 17px from the top edge, no longer tight against the toolbar above |
| Plans `#/plans` | [x] | 10/10 combinations have no page-level horizontal overflow | After the calendar loads, the "Add plan item" dialog (width 695px, header/body `18px 20px`) opens normally; after Esc, focus returns to the "Add plan item" button |
| Preferences and prompts/commands/storage/collaboration | [x] | `#/preferences`, `#/prompts`, `#/commands`, `#/storage`, and `#/collaboration` each have 10/10 combinations without overflow | Measured preference title spacing 24px on desktop / 16px at 390px; light/dark checkboxes are 16×16 with `--radius-check` clearly checked, high-contrast falls back to native; collaboration "auto-start" checkbox has 8px spacing and 0 vertical offset |
| Standalone Todo `/todos` | [x] | 10/10 combinations have no overflow; additionally scanned 16 widths in breakpoint gaps with 0 overflow | Search-no-results empty state works with no overflow at `390px`; toolbar search and toggle on the same row are 34px, second-row chips 28px; delete confirmation initial focus is on cancel, body contains the target title via `aria-describedby`, Esc returns focus to the delete button; touch `hover: none` row action opacity is `1` |
| Public collaboration guest page | [x] | `/ego-browser` (via loopback proxy) 5 viewports × light/dark 10/10 without overflow; Playwright direct to real HTTPS at `1280/1050/760/560/540/390` × light/dark 12/12 without overflow | Card padding 20px desktop / 14px narrow, buttons and inputs all 38px high; confirmation dialog has no duplicate `aria-label`, focus lands on cancel, Esc returns focus to the "Exit" button, background scrolling is locked; transitions are `0s` under `prefers-reduced-motion` |

Additional global checks: `#/settings`, `#/help`, and `#/about` also completed 10/10 combinations measured without overflow (help table last column left-aligned, cells `8px 10px`); touch `hasTouch: true` measured `.quiet-actions` icons and `.todos-item-actions` directly visible under `hover: none`; the main app `prefers-reduced-motion: reduce` media query matches correctly. Automated full final acceptance (final code and documentation state): `pnpm build` and `pnpm style:check` passed, `pnpm test` **456/456** passed, and `pnpm test:browser` completed once **74/74** with no interruption (0 failures, 0 skips, exit code 0).

## Conventions for later batches

1. Each batch modifies only the files/components listed in the plan; converge tokens or shared classes first, then replace the target scope.
2. Do not change existing copy, interaction logic, data bindings, DOM semantics, keyboard focus, accessibility attributes, responsive behavior, or multi-theme compatibility.
3. When a feature involves interface help, still update the in-app help in sync per [AGENTS.md](../AGENTS.md#feature-updates-must-update-help-documentation).
4. After each batch, report changed files, per-change summaries, recommended review combinations, and remaining items, and run `pnpm style:check`, `pnpm build`, and the relevant tests.
