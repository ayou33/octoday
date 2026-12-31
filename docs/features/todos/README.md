# Standalone Todo Page

Status: Implemented

[Module index](../README.md)

Open `/todos` on the local service address in a browser (for example `http://127.0.0.1:4317/todos`) to view this repository's documentation todos and add manual todos on a standalone page. The page does not enter the main workbench SPA or navigation and does not trigger Agent execution.

## Entry and Permissions

- The page is built from the independent entry [todos.html](../../../todos.html) and [main.tsx](../../../src/todos-page/main.tsx); the server maps `/todos` and `/todos/` to the build output, while other unknown paths still fall back to the main app.
- The page shares the local management session with the main app: on first open or when the session expires, enter the terminal pairing code or confirm recovery. `/api/todos` requires a valid management session and keeps the local loopback address, Host, Origin, and Fetch Metadata restrictions.

## Data Sources

- **Documentation todos**: each `GET /api/todos` scans all Markdown files under the repository `docs/` in real time, reads line-start task checklists (`- [ ]`, `- [x]`, etc.), records the document title, containing heading, line number, and checked state, and skips code fences, symlinks, and files larger than 1 MB. Scanning is limited to at most 2000 files. After updating document progress, refresh the page to reflect it; the page does not write back to docs.
- **Manual todos**: added via `POST /api/todos`, title edited via `PATCH /api/todos/:id`, and deleted via `DELETE /api/todos/:id`; titles are trimmed and limited to 1–200 characters. Data is stored in a separate `todos.json` file in the currently active data directory (default `.octoday/todos.json`) and does not enter SQLite. Writes use a temporary file in the same directory plus atomic rename, and write operations are serialized; a missing file is treated as an empty list, a corrupted format returns an error without overwriting the original file, and editing or deleting a nonexistent entry returns 404.

## Page Behavior

- Manual items support adding, editing titles, and deleting (with confirmation before deletion); no completed marker is provided. Documentation items are displayed read-only.
- "My todos" and the add-input area are shown together, with manual items sorted by creation time descending; when the list is empty, only one muted hint line is shown.
- "Documentation todos" are grouped by document and collapsed by default; group titles show incomplete and completed counts, and groups can be expanded or collapsed individually or all at once; the toolbar supports keyword search, filtering by document, and showing only incomplete items, and entering filter conditions automatically expands matching groups. Long entries show two lines by default and can be expanded to view the full text; completed items are shown muted.
- `**bold**` in todo text is safely split and rendered as a bold prefix, and the following period is replaced by a lightweight separator; consecutive entries from the same section within a group merge to show the section heading once, each entry shows only a line-number badge at the end of the line, and the full document path is kept in the tooltip.
- Interaction state such as search and collapse is kept only in current page memory, not written to docs or JSON; data is re-read when the window regains focus, the page becomes visible again, or "Refresh" is clicked. Loading, empty, error, and refreshing states keep the layout stable, and narrow screens switch to a single column without horizontal scrolling.
- Both manual and documentation items use Chinese/English copy and apply the language and theme saved in preferences; when preferences are unavailable, the browser language and system theme are used.

## Limitations and Boundaries

- The JSON file does not enter the SQLite backup and restore flow; after switching the data directory, it reads the file in the new directory and keeps the old directory's file.
- Documentation scanning covers only this repository's `docs/` and does not read registered project directories or other packages.
- The standalone page does not provide document jumps, documentation item editing, sorting, due dates, or completion actions; these will be extended as needed later.

## Verification

- [Logic tests](../../../tests/todos.test.ts) cover Markdown checklist parsing (checked state, title, line number, code fences), atomic JSON addition, corrupted-file rejection, and input validation.
- [API and page tests](../../../tests/todos-api.test.ts) use an isolated service and temporary data directory to verify the standalone `/todos` page, unpaired rejection, add persistence, retention across restarts, and real-time changes of docs state.
- Run `pnpm build` to confirm the main app and standalone entry build together; after style changes, check desktop and narrow layouts.
