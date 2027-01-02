import { readFileSync } from 'node:fs'

const guestMark = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 340 340'%3E%3Cpath fill='%23005FFF' d='M100 0v25a15 15 0 0 0 30 0V0h80v25a15 15 0 0 0 30 0V0c55 0 100 45 100 100v140c0 55-45 100-100 100H100C45 340 0 295 0 240V100C0 45 45 0 100 0Z'/%3E%3Cpath fill='%23FFF' fill-rule='evenodd' d='M170 57c50 0 87 27 87 63 0 19-11 34-30 45 29 11 49 34 49 61 0 42-43 76-106 76S64 268 64 226c0-27 20-50 49-61-19-11-30-26-30-45 0-36 37-63 87-63Zm0 40c-24 0-41 11-41 26s17 26 41 26 41-11 41-26-17-26-41-26Zm0 90c-31 0-55 15-55 35s24 35 55 35 55-15 55-35-24-35-55-35Z'/%3E%3C/svg%3E\")"
const guestChevron = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M4 6l4 4 4-4' fill='none' stroke='%238a93a3' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")"
const guestUploadMask = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 16V4M7 9l5-5 5 5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2'/%3E%3C/svg%3E\")"

const mainTokensCss = readFileSync(new URL('../../src/styles/tokens.css', import.meta.url), 'utf8')
function tokenBlock(selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(mainTokensCss)
  if (!match) throw new Error(`Missing token block ${selector} in src/styles/tokens.css`)
  return match[1]
}

const darkTokens = `
${tokenBlock('[data-theme="dark"]')}
  --bg-glow: rgba(51, 127, 255, .16);
`

export const guestCss = `
:root {
  ${tokenBlock(':root')}
  --bg: var(--canvas);
  --bg-glow: rgba(0, 95, 255, .14);
  --brand: var(--brand-ink);
  --brand-soft: var(--brand-tint);
  --brand-line: var(--brand-tint-2);
  --brand-fill: var(--brand-fill-500);
  --brand-fill-2: var(--brand-fill-600);
  --scrim: var(--overlay);
  --shadow: var(--shadow-sm);
  --font: var(--font-sans);
  --page-w: 840px; --page-pad: 20px; --card-pad-x: 20px; --card-pad-y: 20px;
  font-family: var(--font);
  font-size: var(--text-lg);
  line-height: var(--leading-body);
}
:root[data-theme="dark"] {${darkTokens}}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]):not([data-theme="dark"]) {${darkTokens}}
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { min-height: 100%; }
body {
  min-height: 100dvh; margin: 0; color: var(--ink); background: var(--bg);
  -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
}
html:has(dialog:modal) { overflow: hidden; overscroll-behavior: none; }
body::before {
  content: ""; position: fixed; inset: 0 0 auto; z-index: -1; height: 420px; pointer-events: none;
  background:
    radial-gradient(70% 100% at 50% 0%, var(--bg-glow), transparent 72%),
    linear-gradient(180deg, var(--brand-soft), transparent);
  opacity: .9;
}
::selection { color: var(--ink); background: var(--brand-soft); }
a { color: var(--brand); text-underline-offset: 3px; }
#app { min-width: 0; }
h1, h2, h3 { margin: 0; line-height: var(--leading-heading); overflow-wrap: anywhere; }
h1 { font-size: clamp(25px, 2.4vw, 30px); font-weight: var(--weight-strong); }
h2 { font-size: var(--text-2xl); font-weight: var(--weight-title); }
h3 { font-size: var(--text-lg); font-weight: var(--weight-title); }
p { margin: 0; }
p, h3 { white-space: pre-wrap; overflow-wrap: anywhere; }

.bar {
  position: sticky; top: 0; z-index: var(--z-chrome);
  background: color-mix(in srgb, var(--bg) 82%, transparent);
  border-bottom: 1px solid var(--line-soft);
  backdrop-filter: saturate(1.35) blur(14px);
}
.bar-inner { display: flex; align-items: center; justify-content: space-between; gap: 12px; max-width: var(--page-w); min-height: 60px; margin: 0 auto; padding: 10px var(--page-pad); }
.brand { display: flex; align-items: center; gap: 9px; min-width: 0; font-size: var(--text-xl); font-weight: var(--weight-title); white-space: nowrap; }
.brand::before { content: ""; flex: none; width: 28px; height: 28px; background: ${guestMark} center / contain no-repeat; filter: drop-shadow(0 3px 8px rgba(0, 95, 255, .18)); }
.brand small { color: var(--muted); font-size: var(--text-base); font-weight: var(--weight-medium); }
.bar-actions { display: flex; align-items: center; gap: 8px; min-width: 0; }
.who { display: flex; align-items: center; gap: 8px; min-width: 0; }
.who-text { display: grid; min-width: 0; gap: 1px; line-height: var(--leading-tight); }
.who-text small { color: var(--muted); font-size: 11px; font-weight: var(--weight-control); letter-spacing: .02em; }
.who-name { max-width: 180px; overflow: hidden; font-size: var(--text-md); font-weight: var(--weight-title); text-overflow: ellipsis; white-space: nowrap; }
.avatar {
  display: grid; flex: none; place-items: center; width: 34px; height: 34px;
  color: var(--brand); font-size: var(--text-md); font-weight: var(--weight-strong);
  background: var(--brand-soft); border: 1px solid var(--brand-line); border-radius: 50%;
}
.btn.ghost.theme-toggle { width: 34px; height: 34px; min-height: 34px; padding: 0; border-radius: var(--radius-md); color: var(--muted); border-color: var(--line-strong); background: var(--surface); box-shadow: var(--shadow-xs); }
.theme-toggle svg { display: block; }
@media (hover: hover) {
    .btn.ghost.theme-toggle:hover:not(:disabled) { color: var(--ink-2); background: var(--surface-hover); border-color: var(--line-strong); }
  }
.who > .btn.ghost { border-color: var(--line-strong); background: var(--surface); color: var(--ink-2); box-shadow: var(--shadow-xs); }
@media (hover: hover) {
    .who > .btn.ghost:hover:not(:disabled) { color: var(--brand); background: var(--surface-hover); border-color: var(--brand-line); }
  }
.page { display: grid; gap: 12px; width: 100%; max-width: var(--page-w); margin: 0 auto; padding: 24px var(--page-pad) 64px; }

.card {
  display: grid; gap: 16px; min-width: 0; padding: var(--card-pad-y) var(--card-pad-x);
  background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg);
  box-shadow: var(--shadow);
}
.card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; min-width: 0; }
.card-head h2 { font-size: var(--text-xl); }
.stack { display: grid; gap: 14px; min-width: 0; }
.row { display: grid; grid-template-columns: 160px minmax(0, 1fr); gap: 12px; }
.muted { color: var(--muted); font-size: var(--text-base); }
.lead { color: var(--muted); font-size: var(--text-lg); line-height: var(--leading-longform); }
.eyebrow { color: var(--brand); font-size: var(--text-xs); font-weight: var(--weight-strong); letter-spacing: .07em; }
.notice { padding: 10px 12px; color: var(--warn); font-size: var(--text-md); line-height: var(--leading-body); background: var(--warn-soft); border: 1px solid color-mix(in srgb, var(--warn) 18%, transparent); border-radius: var(--radius-md); }
.error { padding: 10px 12px; color: var(--danger); font-size: var(--text-md); line-height: var(--leading-body); background: var(--danger-soft); border: 1px solid color-mix(in srgb, var(--danger) 18%, transparent); border-radius: var(--radius-md); }
.empty { display: grid; justify-items: center; gap: 12px; padding: 40px 20px; color: var(--muted); font-size: var(--text-md); text-align: center; }
.empty::before { content: ""; width: 52px; height: 52px; background: var(--surface-2) ${guestMark} center / 25px no-repeat; border: 1px solid var(--line); border-radius: var(--radius-lg); box-shadow: var(--shadow-xs); }
.empty.card { padding: 34px 20px; border-style: dashed; box-shadow: none; }

.hero { position: relative; gap: 22px; margin-top: 6vh; padding: 32px 28px; overflow: hidden; }
.hero::after { content: ""; position: absolute; top: -90px; right: -80px; width: 240px; height: 240px; background: radial-gradient(circle, var(--brand-soft), transparent 68%); pointer-events: none; }
.hero > * { position: relative; z-index: 1; }
.hero-head { display: grid; gap: 10px; }
.hero h1 { font-size: clamp(25px, 2.4vw, 30px); }
.identity { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 13px 15px; background: var(--surface-2); border: 1px solid var(--line-soft); border-radius: var(--radius-card); }
.identity .who-text strong { overflow-wrap: anywhere; }

.intro { display: grid; gap: 7px; padding: 14px 20px; background: linear-gradient(145deg, var(--surface), var(--surface-2)); }
.intro-label { display: flex; align-items: center; gap: 12px; min-width: 0; }
.intro-label > span:not(.cselect) { flex: none; color: var(--muted); white-space: nowrap; }
.intro .intro-description { width: 100%; min-width: 0; margin: 0; color: var(--muted); font-size: var(--text-base); line-height: var(--leading-ui); }

.field { display: grid; gap: 6px; min-width: 0; color: var(--ink-2); font-size: var(--text-base); font-weight: var(--weight-title); }
input:not([type=checkbox]), select, textarea {
  width: 100%; min-width: 0; min-height: var(--control-lg); padding: 8px 11px; color: var(--ink); font: inherit; font-size: var(--text-md); font-weight: var(--weight-regular);
  background: var(--surface); border: 1px solid var(--line-strong); border-radius: var(--radius-md);
  transition: border-color .15s, box-shadow .15s, background .15s;
}
@media (hover: hover) {
    input:not([type=checkbox]):hover, select:hover, textarea:hover { border-color: color-mix(in srgb, var(--brand) 34%, var(--line-strong)); }
  }
input:focus, select:focus, textarea:focus { outline: none; border-color: var(--brand-500); box-shadow: 0 0 0 3px var(--ring); }
input:disabled, select:disabled, textarea:disabled { opacity: var(--disabled-opacity); cursor: not-allowed; }
textarea { min-height: 92px; line-height: var(--leading-body); resize: vertical; }
select { padding-right: 34px; appearance: none; background: var(--surface) ${guestChevron} right 11px center / 16px no-repeat; cursor: pointer; }
select.iteration {
  width: auto; min-width: 140px; max-width: 220px; min-height: 34px; padding: 0 32px 0 10px;
  font-size: var(--text-md); font-weight: var(--weight-title); letter-spacing: 0;
  background: var(--surface) ${guestChevron} right 10px center / 16px no-repeat;
  border-color: var(--line-strong); border-radius: var(--radius-md); cursor: pointer;
  transition: border-color .15s, box-shadow .15s, background-color .15s;
}
@media (hover: hover) {
    select.iteration:hover { border-color: var(--brand); background-color: var(--surface-hover); }
  }
select.iteration:focus { border-color: var(--brand-500); background-color: var(--surface); box-shadow: 0 0 0 3px var(--ring); }
select.iteration.single { cursor: default; }
.cselect { position: relative; display: block; min-width: 0; }
.cselect.iteration { width: auto; min-width: 140px; max-width: 220px; }
.cselect .cselect-native { position: absolute; width: 1px; height: 1px; min-height: 0; margin: 0; padding: 0; opacity: 0; pointer-events: none; clip-path: inset(50%); }
.cselect-trigger {
  display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; min-height: var(--control-lg); padding: 8px 34px 8px 11px;
  color: var(--ink); font: inherit; font-size: var(--text-md); font-weight: var(--weight-regular); text-align: left;
  background: var(--surface) ${guestChevron} right 11px center / 16px no-repeat;
  border: 1px solid var(--line-strong); border-radius: var(--radius-md); cursor: pointer;
  transition: border-color .15s, box-shadow .15s, background-color .15s;
}
@media (hover: hover) {
    .cselect-trigger:hover:not(:disabled) { border-color: color-mix(in srgb, var(--brand) 34%, var(--line-strong)); background-color: var(--surface-hover); }
  }
.cselect-trigger:focus-visible, .cselect.is-open .cselect-trigger { outline: none; border-color: var(--brand-500); box-shadow: 0 0 0 3px var(--ring); }
.cselect-trigger:disabled { opacity: var(--disabled-opacity); cursor: not-allowed; }
.cselect-value { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cselect.iteration .cselect-trigger {
  min-height: 34px; padding: 0 32px 0 10px; font-size: var(--text-md); font-weight: var(--weight-title); letter-spacing: 0;
  background-position: right 10px center / 16px no-repeat; border-color: var(--line-strong); border-radius: var(--radius-md);
}
.cselect.iteration.single .cselect-trigger { cursor: default; }
.cselect-menu {
  position: fixed; inset: auto; margin: 0; width: max-content; max-width: min(460px, calc(100vw - 16px)); padding: 4px;
  overflow: auto; overscroll-behavior: contain; color: var(--ink); font-size: var(--text-md);
  background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-md); box-shadow: var(--shadow-md);
}
.cselect-group { display: grid; gap: 1px; }
.cselect-group + .cselect-group { margin-top: 4px; }
.cselect-group-label { padding: 4px 8px 2px; color: var(--muted); font-size: var(--text-xs); }
.cselect-option {
  display: flex; align-items: center; width: 100%; min-height: 32px; padding: 6px 8px; color: var(--ink);
  font: inherit; font-size: var(--text-md); text-align: left; background: transparent; border: 0; border-radius: var(--radius-sm); cursor: pointer;
}
.cselect-option.is-active { background: var(--brand-soft); }
@media (hover: hover) {
    .cselect-option:not(:disabled):hover { background: var(--brand-soft); }
  }
.cselect-option.is-selected { color: var(--brand); }
.cselect-option:disabled { color: var(--muted-2); cursor: not-allowed; }
.files { gap: 0; }
.files .file-drop {
  position: relative; display: grid; justify-items: center; gap: 8px; padding: 18px 14px;
  color: var(--muted); font-size: var(--text-base); font-weight: var(--weight-medium); line-height: var(--leading-compact); text-align: center;
  background: var(--surface-2); border: 1px dashed var(--line-strong); border-radius: var(--radius-card); cursor: pointer;
  transition: border-color .15s, background .15s, box-shadow .15s, color .15s;
}
.files .file-drop::before {
  content: ""; width: 28px; height: 28px; background: currentColor; opacity: .75;
  -webkit-mask: ${guestUploadMask} center / contain no-repeat; mask: ${guestUploadMask} center / contain no-repeat;
}
.files .file-drop strong { color: var(--ink-3); font-size: var(--text-base); font-weight: var(--weight-control); }
@media (hover: hover) {
    .files .file-drop:hover { color: var(--brand); background: var(--brand-soft); border-color: var(--brand); }
  }
@media (hover: hover) {
    .files .file-drop:hover strong { color: var(--brand); }
  }
.files .file-drop:focus-within { border-color: var(--brand); box-shadow: 0 0 0 3px var(--ring); }
.files .file-drop input[type=file] {
  position: absolute; inset: 0; width: 100%; height: 100%; min-height: 0; padding: 0; opacity: 0;
  border: 0; border-radius: inherit; cursor: pointer;
}
.check { display: flex; align-items: flex-start; gap: 9px; color: var(--muted); font-size: var(--text-md); line-height: var(--leading-ui); cursor: pointer; }
.check input {
  appearance: none; flex: none; width: 16px; height: 16px; margin: 3px 0 0; padding: 0;
  border: 1px solid var(--muted-2); border-radius: var(--radius-check); background-color: var(--surface);
  background-position: center; background-repeat: no-repeat; background-size: 12px 12px; cursor: pointer;
}
.check input:checked { background-color: var(--brand-600); border-color: var(--brand-600); background-image: var(--checkbox-check); }
.check input:focus-visible { outline: 2px solid var(--focus-outline); outline-offset: 2px; }
@media (forced-colors: active) { .check input { appearance: auto; background-image: none; } }
.more {
  min-width: 0; overflow: hidden; background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--radius-card);
  transition: border-color .16s, box-shadow .16s, background .16s;
}
.more > summary {
  display: flex; align-items: center; gap: 8px; padding: 11px 13px; color: var(--muted);
  font-size: var(--text-base); font-weight: var(--weight-title); list-style: none; cursor: pointer; transition: color .16s, background .16s;
}
.more > summary::-webkit-details-marker { display: none; }
.more > summary::before { content: ""; flex: none; width: 16px; height: 16px; background: ${guestChevron} center / 16px no-repeat; transform: rotate(-90deg); transition: transform .18s; }
.more[open] > summary::before { transform: none; }
@media (hover: hover) {
    .more > summary:hover { color: var(--ink); background: var(--surface-hover); }
  }
@media (hover: hover) {
    .more:hover { border-color: var(--line-strong); }
  }
.more[open] { border-color: var(--line-strong); box-shadow: var(--shadow-xs); }
.more > .stack { padding: 4px 13px 14px; animation: guest-details-open .18s ease; }
@keyframes guest-details-open { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
.confirm-dialog {
  width: min(400px, calc(100vw - 28px)); max-width: calc(100vw - 28px); margin: auto; padding: 0;
  color: var(--ink); background: transparent; border: 0; overflow: visible;
}
.confirm-dialog::backdrop { background: var(--scrim); backdrop-filter: blur(4px); }
.confirm-dialog .card { padding: 20px; gap: 12px; }
.confirm-dialog h2 { font-size: var(--text-2xl); }
.confirm-dialog p { margin: 0; color: var(--ink-3); font-size: var(--text-md); line-height: var(--leading-longform); overflow-wrap: anywhere; }
.confirm-dialog .actions { margin-top: 4px; }
.editor { scroll-margin-top: 76px; transition: border-color .15s, box-shadow .15s; }
.editor.editing { border-color: var(--brand); box-shadow: 0 0 0 3px var(--ring), var(--shadow); }
.btn.new-request-toggle {
  justify-self: start; min-height: 34px; margin: 0 0 0 calc(var(--card-pad-x) - 12px); padding: 0 12px; gap: 6px;
  color: var(--ink-2); font-size: var(--text-md); font-weight: var(--weight-control); border-radius: var(--radius-md);
  border-color: var(--line-strong); background: var(--surface); box-shadow: var(--shadow-xs);
}
@media (hover: hover) {
    .btn.new-request-toggle:hover:not(:disabled) { color: var(--brand); background: var(--surface-hover); border-color: var(--brand-line); }
  }
.btn.new-request-toggle[aria-expanded="true"] { color: var(--brand); border-color: var(--brand-line); background: var(--brand-soft); }
.new-request-toggle::after {
  content: ""; width: 6px; height: 6px; border-right: 1.6px solid currentColor; border-bottom: 1.6px solid currentColor;
  transform: translateY(-2px) rotate(45deg); transition: transform .18s;
}
.new-request-toggle[aria-expanded="true"]::after { transform: translateY(1px) rotate(225deg); }
.form-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; padding-top: 4px; }
.form-footer .draft-hint { flex: 1 1 220px; min-width: 0; font-size: var(--text-base); line-height: var(--leading-ui); }
.form-footer .actions { flex: none; }

.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.actions.end { justify-content: flex-end; }
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: var(--control-lg); padding: 0 14px;
  color: var(--ink-2); font: inherit; font-size: var(--text-md); font-weight: var(--weight-control); white-space: nowrap;
  background: var(--surface); border: 1px solid var(--line-strong); border-radius: var(--radius-md); box-shadow: var(--shadow-xs);
  cursor: pointer; transition: color .15s, border-color .15s, background .15s, box-shadow .15s, transform .15s;
}
@media (hover: hover) {
    .btn:hover:not(:disabled) { color: var(--brand-ink); background: var(--surface-hover); border-color: var(--brand-500); }
  }
.btn:active:not(:disabled) { transform: translateY(1px); box-shadow: none; }
.btn:focus-visible { outline: 2px solid var(--focus-outline); outline-offset: 2px; }
.btn:disabled { opacity: var(--disabled-opacity); cursor: not-allowed; box-shadow: none; }
.btn.primary {
  color: var(--on-brand); background: linear-gradient(180deg, var(--brand-fill), var(--brand-fill-2));
  border-color: transparent; box-shadow: 0 1px 2px rgba(0, 60, 180, .18), 0 8px 18px -10px rgba(0, 95, 255, .45);
}
@media (hover: hover) {
    .btn.primary:hover:not(:disabled) { color: var(--on-brand); background: linear-gradient(180deg, var(--brand-fill), var(--brand-fill-2)); border-color: transparent; filter: brightness(1.06); }
  }
.btn.ghost { color: var(--muted); background: transparent; border-color: transparent; box-shadow: none; }
@media (hover: hover) {
    .btn.ghost:hover:not(:disabled) { color: var(--ink-2); background: var(--surface-2); border-color: var(--line-soft); }
  }
.btn.sm { min-height: var(--control-md); padding: 0 11px; font-size: var(--text-base); border-radius: var(--radius-md); }
@media (hover: hover) {
    .btn.danger:hover:not(:disabled), .btn.ghost.danger:hover:not(:disabled) { color: var(--danger); background: var(--danger-soft); border-color: transparent; }
  }

.requests { display: grid; gap: 8px; min-width: 0; }
.requests > h2 { padding: 0 2px; font-size: var(--text-xl); }
.list-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 14px; padding: 0 2px; }
.list-head h2 { display: inline-flex; align-items: center; gap: 8px; font-size: var(--text-2xl); }
.list-head .badge { color: var(--brand); background: var(--brand-soft); }
.list-tools { display: flex; align-items: center; gap: 8px; min-width: 0; }
.list-tools select { width: auto; min-width: 120px; max-width: 160px; min-height: 34px; padding: 4px 32px 4px 11px; font-size: var(--text-base); font-weight: var(--weight-control); border-radius: var(--radius-md); }
.list { display: grid; gap: 10px; }
.list[aria-busy=true] { opacity: .6; }
.request {
  position: relative; gap: 10px; padding: 14px 16px 14px 20px; overflow: hidden;
  background: linear-gradient(90deg, color-mix(in srgb, var(--tone, var(--line)) 6%, var(--surface)), var(--surface) 44%);
  transition: border-color .15s, box-shadow .15s;
}
@media (hover: hover) {
    .list .request:hover, .requests > .request:hover { border-color: var(--line-strong); box-shadow: var(--shadow-lg); }
  }
.request > .btn.sm {
  justify-self: start; min-height: 32px; padding: 0 10px; gap: 5px; font-size: var(--text-base); color: var(--ink-3);
  background: var(--surface-2); border-color: var(--line-strong); box-shadow: none;
}
@media (hover: hover) {
    .request > .btn.sm:hover:not(:disabled) { color: var(--brand); background: var(--surface-hover); border-color: var(--brand-line); }
  }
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
.meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; min-width: 0; padding-bottom: 8px; border-bottom: 1px solid var(--line-soft); }
.meta-version { padding-left: 10px; border-left: 1px solid var(--line); }
.meta-end { display: inline-flex; align-items: center; gap: 8px; margin-left: auto; color: var(--muted); font-size: var(--text-base); white-space: nowrap; }
.meta-end .when { margin-left: 0; font-variant-numeric: tabular-nums; }
.meta-end small { padding-left: 8px; border-left: 1px solid var(--line); font-size: var(--text-sm); }
.badge {
  display: inline-flex; align-items: center; padding: 2px 8px; color: var(--muted); font-size: 11px; font-weight: var(--weight-control); line-height: var(--leading-heading);
  background: var(--surface-3); border-radius: var(--radius-pill); font-variant-numeric: tabular-nums;
}
.tag { display: inline-flex; padding: 2px 8px; color: var(--ink-3); font-size: 11px; font-weight: var(--weight-control); background: var(--surface-3); border-radius: var(--radius-pill); }
.s-pending { color: var(--warn); background: var(--warn-soft); }
.s-needs_info { color: var(--info); background: var(--info-soft); }
.s-accepted, .s-processing { color: var(--info); background: var(--info-soft); }
.s-awaiting_verification, .s-needs_followup { color: var(--warn); background: var(--warn-soft); }
.s-completed { color: var(--ok); background: var(--ok-soft); }
.s-collected { color: var(--violet); background: var(--violet-soft); }
.s-rejected { color: var(--danger); background: var(--danger-soft); }
.content { display: grid; gap: 6px; min-width: 0; }
.content h3 { color: var(--ink); font-size: var(--text-lg); font-weight: var(--weight-title); }
.content .body { color: var(--ink-3); font-size: var(--text-md); line-height: var(--leading-body); }
.content a { overflow-wrap: anywhere; }
.feedback { display: grid; gap: 3px; padding: 12px 14px; font-size: var(--text-md); background: var(--brand-soft); border-left: 3px solid var(--brand); border-radius: 0 var(--radius-md) var(--radius-md) 0; }
.feedback .eyebrow { color: var(--brand); }
.shots { display: flex; flex-wrap: wrap; gap: 8px; }
.shots a { display: block; border-radius: var(--radius-md); }
.shots img { display: block; max-width: min(100%, 240px); max-height: 180px; object-fit: contain; background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--radius-md); box-shadow: var(--shadow-xs); transition: border-color .15s, transform .15s; }
@media (hover: hover) {
    .shots a:hover img { border-color: var(--brand); }
  }
.history { min-width: 0; }
.history > summary { color: var(--muted); font-size: var(--text-base); font-weight: var(--weight-title); cursor: pointer; }
.version { display: grid; gap: 8px; margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--line); }
.version > .badge { justify-self: start; }

@media (max-width: 560px) {
  :root { --page-pad: 12px; --card-pad-x: 14px; --card-pad-y: 14px; }
  .bar-inner { padding: 9px var(--page-pad); }
  .brand small, .bar .who-text small { display: none; }
  .page { gap: 10px; padding: 16px var(--page-pad) 48px; }
  .hero { margin-top: 0; padding: 24px 20px; }
  .intro { padding: 12px 16px; }
  .row { grid-template-columns: minmax(0, 1fr); }
  .actions.end > .btn { flex: 1 1 auto; }
  .form-footer .draft-hint { flex-basis: 100%; }
  .form-footer .actions { width: 100%; }
  .list-tools { width: 100%; }
  .list-tools select { flex: 1 1 auto; }
  .btn.new-request-toggle { margin-left: calc(var(--card-pad-x) - 12px); }
  .request { padding: 13px 13px 13px 17px; }
  .meta-end { flex-wrap: wrap; margin-left: 0; white-space: normal; }
  .meta-end small { padding-left: 0; border-left: 0; }
  .who-name { max-width: 110px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; scroll-behavior: auto !important; }
}
`
