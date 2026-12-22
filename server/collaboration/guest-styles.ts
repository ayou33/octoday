const guestMark = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 340 340'%3E%3Cpath fill='%23005FFF' d='M100 0v25a15 15 0 0 0 30 0V0h80v25a15 15 0 0 0 30 0V0c55 0 100 45 100 100v140c0 55-45 100-100 100H100C45 340 0 295 0 240V100C0 45 45 0 100 0Z'/%3E%3Cpath fill='%23FFF' fill-rule='evenodd' d='M170 57c50 0 87 27 87 63 0 19-11 34-30 45 29 11 49 34 49 61 0 42-43 76-106 76S64 268 64 226c0-27 20-50 49-61-19-11-30-26-30-45 0-36 37-63 87-63Zm0 40c-24 0-41 11-41 26s17 26 41 26 41-11 41-26-17-26-41-26Zm0 90c-31 0-55 15-55 35s24 35 55 35 55-15 55-35-24-35-55-35Z'/%3E%3C/svg%3E\")"
const guestChevron = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M4 6l4 4 4-4' fill='none' stroke='%238a93a3' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")"

export const guestCss = `
:root {
  color-scheme: light dark;
  --bg: #f4f6fa; --surface: #fff; --surface-2: #f7f8fb; --ink: #121826; --muted: #5d6677; --line: #d8dde7; --line-soft: #e8ebf1;
  --brand: #0054e1; --brand-soft: #e6efff; --brand-line: #cce0ff; --ring: rgba(0, 95, 255, .22);
  --warn: #9a5b00; --warn-soft: #fdf4dc; --info: #1d6b86; --info-soft: #e5f2f6; --ok: #1d7a46; --ok-soft: #e7f5ec;
  --danger: #b3261e; --danger-soft: #fdecea; --violet: #6b46c1; --violet-soft: #f2edfb;
  --shadow: 0 1px 2px rgba(15, 23, 42, .05), 0 4px 12px -6px rgba(15, 23, 42, .12);
  --radius: 12px;
  font: 15px/1.6 system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0e1218; --surface: #161b23; --surface-2: #1b212b; --ink: #e6eaf1; --muted: #9aa3b3; --line: #2b3340; --line-soft: #222934;
    --brand: #4d8fff; --brand-soft: rgba(51, 127, 255, .16); --brand-line: rgba(51, 127, 255, .3); --ring: rgba(77, 143, 255, .32);
    --warn: #e2bd6a; --warn-soft: rgba(226, 189, 106, .13); --info: #8fc4d9; --info-soft: rgba(143, 196, 217, .13);
    --ok: #75c79d; --ok-soft: rgba(117, 199, 157, .14); --danger: #e79086; --danger-soft: rgba(231, 144, 134, .13);
    --violet: #c3a7ea; --violet-soft: rgba(195, 167, 234, .13);
    --shadow: 0 1px 2px rgba(0, 0, 0, .35), 0 2px 8px -3px rgba(0, 0, 0, .5);
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { min-height: 100vh; margin: 0; color: var(--ink); background: var(--bg); -webkit-font-smoothing: antialiased; }
body::before { content: ""; position: fixed; inset: 0 0 auto; z-index: -1; height: 320px; pointer-events: none; background: linear-gradient(180deg, var(--brand-soft), transparent); }
#app { min-width: 0; }
h1, h2, h3 { margin: 0; line-height: 1.35; overflow-wrap: anywhere; }
h1 { font-size: 22px; letter-spacing: -.01em; } h2 { font-size: 16px; } h3 { font-size: 16px; }
p { margin: 0; }
p, h3 { white-space: pre-wrap; overflow-wrap: anywhere; }

.bar { position: sticky; top: 0; z-index: 10; background: color-mix(in srgb, var(--bg) 86%, transparent); border-bottom: 1px solid var(--line-soft); backdrop-filter: saturate(1.4) blur(10px); }
.bar-inner { display: flex; align-items: center; justify-content: space-between; gap: 12px; max-width: 760px; min-height: 56px; margin: 0 auto; padding: 8px 16px; }
.brand { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 15px; font-weight: 700; white-space: nowrap; }
.brand::before { content: ""; flex: none; width: 26px; height: 26px; background: ${guestMark} center / contain no-repeat; }
.brand small { color: var(--muted); font-size: 13px; font-weight: 500; }
.who { display: flex; align-items: center; gap: 8px; min-width: 0; }
.who-text { display: grid; min-width: 0; line-height: 1.25; }
.who-text small { font-size: 11.5px; }
.who-name { overflow: hidden; font-size: 14px; text-overflow: ellipsis; white-space: nowrap; }
.avatar { display: grid; flex: none; place-items: center; width: 32px; height: 32px; color: var(--brand); font-size: 14px; font-weight: 700; background: var(--brand-soft); border: 1px solid var(--brand-line); border-radius: 50%; }
.page { display: grid; gap: 16px; max-width: 760px; margin: 0 auto; padding: 20px 16px 56px; }

.card { display: grid; gap: 14px; min-width: 0; padding: 18px 20px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow); }
.card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; min-width: 0; }
.stack { display: grid; gap: 14px; min-width: 0; }
.row { display: grid; grid-template-columns: minmax(0, 200px) minmax(0, 1fr); gap: 14px; }
.muted { color: var(--muted); font-size: 13px; }
.lead { color: var(--muted); font-size: 14px; }
.eyebrow { color: var(--brand); font-size: 12px; font-weight: 700; letter-spacing: .04em; }
.notice { padding: 10px 12px; color: var(--warn); font-size: 13px; background: var(--warn-soft); border-radius: 8px; }
.error { padding: 9px 12px; color: var(--danger); font-size: 13px; background: var(--danger-soft); border-radius: 8px; }
.empty { display: grid; justify-items: center; gap: 12px; padding: 36px 16px; color: var(--muted); text-align: center; }
.empty::before { content: ""; width: 44px; height: 44px; background: var(--surface-2) ${guestMark} center / 22px no-repeat; border: 1px solid var(--line-soft); border-radius: 50%; }

.hero { gap: 20px; margin-top: 4vh; padding: 28px 24px; }
.hero-head { display: grid; gap: 8px; }
.hero h1 { font-size: 24px; }
.identity { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 12px 14px; background: var(--surface-2); border: 1px solid var(--line-soft); border-radius: 10px; }
.identity .who-text strong { overflow-wrap: anywhere; }

.intro { gap: 8px; }
.intro-label { display: grid; gap: 2px; min-width: 0; }

.field { display: grid; gap: 6px; min-width: 0; font-size: 13px; font-weight: 600; }
input:not([type=checkbox]), select, textarea {
  width: 100%; min-width: 0; min-height: 40px; padding: 8px 11px; color: var(--ink); font: inherit; font-weight: 400;
  background: var(--surface); border: 1px solid var(--line); border-radius: 8px; transition: border-color .15s, box-shadow .15s;
}
input:focus, select:focus, textarea:focus { outline: none; border-color: var(--brand); box-shadow: 0 0 0 3px var(--ring); }
textarea { resize: vertical; }
select { padding-right: 34px; appearance: none; background: var(--surface) ${guestChevron} right 11px center / 16px no-repeat; cursor: pointer; }
select.iteration { min-height: 44px; padding-left: 10px; font-size: 18px; font-weight: 700; }
select.iteration.single { padding-left: 0; background-image: none; border-color: transparent; box-shadow: none; pointer-events: none; }
.files input[type=file] { padding: 14px; color: var(--muted); font-size: 13px; background: var(--surface-2); border: 1px dashed var(--line); cursor: pointer; }
.files input[type=file]:hover { border-color: var(--brand); }
input[type=file]::file-selector-button {
  margin-right: 10px; padding: 5px 12px; color: var(--ink); font: inherit; font-size: 13px; font-weight: 600;
  background: var(--surface); border: 1px solid var(--line); border-radius: 6px; cursor: pointer;
}
.check { display: flex; align-items: flex-start; gap: 8px; color: var(--muted); font-size: 13px; cursor: pointer; }
.check input { flex: none; width: 16px; height: 16px; margin: 3px 0 0; accent-color: var(--brand); }
.more { min-width: 0; background: var(--surface-2); border: 1px solid var(--line-soft); border-radius: 10px; }
.more > summary { display: flex; align-items: center; gap: 6px; padding: 10px 12px; color: var(--muted); font-size: 13px; font-weight: 600; list-style: none; cursor: pointer; }
.more > summary::-webkit-details-marker { display: none; }
.more > summary::before { content: ""; flex: none; width: 16px; height: 16px; background: ${guestChevron} center / 16px no-repeat; transform: rotate(-90deg); transition: transform .15s; }
.more[open] > summary::before { transform: none; }
.more > summary:hover { color: var(--ink); }
.more > .stack { padding: 2px 12px 12px; }
.editor { scroll-margin-top: 72px; }
.editor.editing { border-color: var(--brand-line); box-shadow: 0 0 0 3px var(--ring); }

.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.actions.end { justify-content: flex-end; }
.btn {
  display: inline-flex; align-items: center; justify-content: center; min-height: 38px; padding: 0 16px; color: var(--ink); font: inherit; font-size: 14px; font-weight: 600;
  background: var(--surface); border: 1px solid var(--line); border-radius: 8px; cursor: pointer; transition: color .15s, border-color .15s, background .15s;
}
.btn:hover:not(:disabled) { color: var(--brand); border-color: var(--brand); }
.btn:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
.btn:disabled { opacity: .55; cursor: not-allowed; }
.btn.primary { color: #fff; background: var(--brand); border-color: var(--brand); box-shadow: 0 1px 2px rgba(0, 84, 225, .25); }
.btn.primary:hover:not(:disabled) { color: #fff; filter: brightness(1.08); }
.btn.ghost { color: var(--muted); background: transparent; border-color: transparent; }
.btn.ghost:hover:not(:disabled) { color: var(--ink); background: var(--surface-2); border-color: var(--line-soft); }
.btn.sm { min-height: 32px; padding: 0 12px; font-size: 13px; }
.btn.danger:hover:not(:disabled) { color: var(--danger); background: var(--danger-soft); border-color: transparent; }

.requests { display: grid; gap: 10px; min-width: 0; }
.list-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 4px 2px 0; }
.list-head h2 { display: inline-flex; align-items: center; gap: 8px; }
.list { display: grid; gap: 12px; }
.list[aria-busy=true] { opacity: .6; }
.request { position: relative; gap: 10px; padding-left: 22px; overflow: hidden; }
.request::before { content: ""; position: absolute; inset: 0 auto 0 0; width: 4px; background: var(--tone, var(--line)); }
.request[data-status=pending] { --tone: var(--warn); }
.request[data-status=needs_info] { --tone: var(--info); }
 .request[data-status=needs_followup], .request[data-status=awaiting_verification] { --tone: var(--warn); }
.request[data-status=processing], .request[data-status=accepted] { --tone: var(--info); }
.request .version a { overflow-wrap: anywhere; }
.request[data-status=completed] { --tone: var(--ok); }
.request[data-status=collected] { --tone: var(--violet); }
.request[data-status=rejected] { --tone: var(--danger); }
.request .actions { padding-top: 10px; border-top: 1px solid var(--line-soft); }
.meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; min-width: 0; }
.when { margin-left: auto; font-variant-numeric: tabular-nums; }
.badge { display: inline-flex; align-items: center; padding: 2px 9px; color: var(--muted); font-size: 12px; font-weight: 650; line-height: 1.5; background: var(--surface-2); border-radius: 999px; font-variant-numeric: tabular-nums; }
.tag { display: inline-flex; padding: 1px 8px; color: var(--ink); font-size: 12px; border: 1px solid var(--line); border-radius: 999px; }
.s-pending { color: var(--warn); background: var(--warn-soft); }
.s-needs_info { color: var(--info); background: var(--info-soft); }
.s-accepted, .s-processing { color: var(--info); background: var(--info-soft); }
.s-awaiting_verification, .s-needs_followup { color: var(--warn); background: var(--warn-soft); }
.s-completed { color: var(--ok); background: var(--ok-soft); }
.s-collected { color: var(--violet); background: var(--violet-soft); }
.s-rejected { color: var(--danger); background: var(--danger-soft); }
.content { display: grid; gap: 6px; min-width: 0; }
.content .body { font-size: 14px; }
.feedback { display: grid; gap: 2px; padding: 10px 12px; font-size: 14px; background: var(--brand-soft); border-left: 3px solid var(--brand); border-radius: 0 8px 8px 0; }
.shots { display: flex; flex-wrap: wrap; gap: 8px; }
.shots a { display: block; border-radius: 8px; }
.shots img { display: block; max-width: min(100%, 240px); max-height: 180px; object-fit: contain; background: var(--surface-2); border: 1px solid var(--line); border-radius: 8px; transition: border-color .15s; }
.shots a:hover img { border-color: var(--brand); }
.history > summary { color: var(--muted); font-size: 13px; font-weight: 600; cursor: pointer; }
.version { display: grid; gap: 8px; margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--line); }
.version > .badge { justify-self: start; }

@media (max-width: 560px) {
  .bar-inner { padding: 8px 12px; }
  .brand small, .bar .who-text small { display: none; }
  .page { gap: 14px; padding: 16px 12px 48px; }
  .card { padding: 16px; }
  .request { padding-left: 18px; }
  .hero { margin-top: 0; padding: 22px 18px; }
  .row { grid-template-columns: minmax(0, 1fr); }
  .actions.end > .btn { flex: 1 1 auto; }
}
`
