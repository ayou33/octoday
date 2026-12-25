[中文](configuration.md) | English

# Configuration & Runtime

For installation and running your first task, see [Quick Start](../README.md#quick-start).

## Pairing and task permissions

Edit the project to set task history access. New projects default to Development records; existing projects without a setting use Summaries only. Summaries include titles, status and execution facts across directories, iterations and archived tasks in the project, plus instruction names. Keep secrets out of titles. Development records also provides filtered text. Provider access to this text requires separate opt-in, disabled by default and independent of file access. Restricting access keeps history and cannot recall delivered content. See the [review endpoints](development.en.md).

After startup, enter the latest one-time pairing code from the service terminal in the browser. You can refresh or open another tab at the same address in the same browser. Foreground interaction renews access. Background updates do not. After 12 idle hours, management access pauses while tasks keep running. For the next 12 hours, confirm in the original paired tab with its cookie intact to resume progress updates and blocked actions. After a service restart, lost credentials or a longer absence, enter the latest code in the dialog. Your edits stay in place without a reload. Keep pairing codes, sessions and task credentials away from agents.

Ordinary actions keep the existing permission mode. Recognized secret access is denied. Restricted operations need confirmation even in auto-approve mode. Auto-deny still applies. Check sensitive access events on the timeline. Authorized materials remain available on demand. Protection depends on engine reporting and does not isolate processes with the same privileges.

## Startup Modes

Run these commands from the root of the OctoDay repository. Both modes require Node.js 24+, pnpm, and installed dependencies (`pnpm install`).

| Purpose | Command |
| --- | --- |
| Build and start (default) | `pnpm octoday` or `yarn octoday` |
| Development | `pnpm octoday dev` |
| Start an existing build only | `pnpm octoday start` (run `pnpm build` first) |

The server listens only on `127.0.0.1`, defaulting to port `4317`. The workbench runs in local single-user mode and should be accessed from the local machine. When using a production build, rebuild and restart the server after code changes.

Run `pnpm octoday --help` to see available commands, or use `octoday` directly if the executable is linked into your PATH. The existing `pnpm dev`, `pnpm start`, and `pnpm storage:compact` scripts still work.

### Environment Variables

Set these in the terminal where you launch OctoDay.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OCTODAY_PORT` | `4317` | Local HTTP port |
| `OCTODAY_DATA_DIR` | `.octoday/` in repo | Default data directory. If a data directory is already saved in the preferences file, that saved value takes precedence |
| `OCTODAY_PREFERENCES_FILE` | `.octoday.preferences.json` in repo | Local preferences file path |
| `OCTODAY_BROWSER` | Searches common install paths | Chrome, Chromium, or Edge executable used for browser tests |

In-place upgrades continue using an existing `.front-day/` database and encryption key, and the `.front-day.preferences.json` settings file. If both old and new default paths exist, the new paths take precedence. A saved `dataDirectory` still takes precedence over the default data directory. Existing `FRONT_DAY_*` environment variables are accepted as fallbacks for `OCTODAY_*`. Previously configured MCP connections and browser preferences continue to work.

## Local Agents

Manage local CLIs in **Engines & APIs**. OctoDay discovers CLIs from `PATH` and common installation directories, or you can enter an absolute executable path. Sign in to the CLI using the same OS user account that runs the workbench, then click **Check Connection**. To inspect model and mode configuration within a project, select a registered project in **Connection Check Directory**.

| Engine | Entry Point Used by OctoDay | Sign-in Command |
| --- | --- | --- |
| Cursor | `agent acp` | `agent login` |
| Codex | `codex app-server --listen stdio://` | `codex login` |
| Claude Code | Claude Agent ACP adapter `claude-agent-acp`, installed separately with `npm install -g @agentclientprotocol/claude-agent-acp`; the Claude Code CLI alone is not detected | `claude auth login` |
| GitHub Copilot | ACP-capable CLI via `copilot --acp --stdio` | `copilot login` |
| OpenCode | `opencode acp` | `opencode auth login`, and configure available models in OpenCode |
| Antigravity | Install [Antigravity CLI](https://antigravity.google/docs/cli/acp/) 1.5.0 or later separately, then use `agy acp` | `agy acp --login` |

Entry points, installation guides, and status check commands are defined by the engine configuration. Codex uses the native App Server, while the other engines connect via the ACP SDK. [Engine Guide Configuration](../shared/engines.ts) · [Connection Implementation](../server/executors/local/connections.ts)

- If you are signed in via terminal but the health check fails, verify the OS user account, CLI path, and terminal launch environment. Codex uses `CODEX_HOME` from the launch environment; on Windows, when unset, it attempts to use `~/.codex` for the current user if present.
- Leaving the model blank uses the CLI's default selection. Cursor also supports `Auto` and custom model IDs. Connection checks verify session startup and configuration handling; you can verify actual generation with a small task.
- Automatic selection prefers connected and authenticated engines first, and falls back to engines with an established session whose authentication is pending confirmation. Specify an executor on a task or in **Settings** to pin your choice.

## Provider APIs

In **Engines & APIs → Configure Provider API**, choose a provider and model, enter your API key, and save. You can pick a preset model or enter a custom model ID, and save multiple named profiles under the same provider. **Check API Connection** sends a short test message to verify authentication, model availability, quota, and network connectivity, which may incur minor usage. [Provider & Model Presets](../shared/prompt-optimizer.ts)

Provider APIs are only for helper generation such as prompt optimization, experience summaries and plan reports. They cannot execute tasks: new tasks, pipeline stages, read-only tasks, continuation handoffs and the default executor accept only local agent engines. Deleting an API profile currently used for optimization automatically disables optimization. [Prompt Optimization](task-workflows.en.md#provider-apis-and-prompt-optimization)

## Resource Accounts

**Resource Accounts** are used to read protected HTTP or HTTPS resources. Choose Basic, Bearer, Custom Header or Web login. Basic can store an encrypted password or read it from an environment variable; Bearer and Custom Header read from environment variables. The account's protocol, host, and port must match the resource URL. The account **Description** is passed to the Agent as `accountUsage` alongside the bound resource.

For Web login (form), use a trusted host. Enter the exact public HTTPS target URL and save the credentials. Leave the sign-in URL, POST URL and success marker blank for automatic discovery. Supply overrides for ambiguous pages. Enable content reading on a URL resource, link the account and choose Test content access. Binding changes require password re-entry. When content reading is enabled with a linked account, all authentication methods use on-demand reads. Even for critical or manually selected resources, preflight and initial context skip the body. Once requested through the resource entry, text may enter model input and task history. Historical provider API task exclusions take precedence. Concurrent reads share a request within a single stage attempt. Up to 12 page entries are retained for five minutes. Responses marked no-store retain no body. Read events show the source, login submission attempt and outcome. New requests sign in independently with fresh cookies. An optional same-origin read-only path such as /items/ allows only linked direct children with numeric or UUID identifiers and no query or fragment. Re-enter the password to change the scope. Same-origin login redirects, CSRF and JSON sign-in results are supported. Each response is capped at 8 MB and extracted content at 1 MB. Scripts, interactive challenges and isolation from equally privileged local processes are unavailable.

When **Read content at task start** is enabled on other URL resources, OctoDay can fetch `text/*`, XHTML, and JSON responses. Each response is capped at 1 MB (1,000,000 bytes) with a 15-second timeout. Redirects abort the fetch. OctoDay extracts static text from HTML and provides excerpts and paginated access for long resources. If the response exceeds the cap or has no static text, OctoDay gives the reason and retains the original link. Configured credentials in fetched content are replaced with `[REDACTED]`, and environment variables declared as resource credentials are stripped from Agent and test child processes. [Resource Fetch Implementation](../server/resources/index.ts)

## Data & Preferences

| File | Default Location & Purpose |
| --- | --- |
| `workbench.sqlite` | `.octoday/`, stores configuration, tasks, and events using SQLite WAL mode |
| `workbench.sqlite.key` | `.octoday/`, stores the AES-256-GCM encryption key, generated when saving encrypted credentials for the first time |
| `workbench.sqlite.lock` | `.octoday/`, ensures only one server process uses a given data directory |
| `.octoday.preferences.json` | Repo root, stores preferences such as data directory, default executor, default task type, follow output, recent task limit, and theme |

The session response timeout in Settings defaults to 60 seconds. It applies when a task on a local engine opens, restores, or forks a session. Changes apply on the next connection. The run timeline shows the request outcome, elapsed time, and ACP history replay progress.

Before switching data directories, wait for running tasks and write operations to complete. Select an empty directory without existing OctoDay data in **Settings** and save; OctoDay copies the database and key to the new directory and activates it, leaving the old directory as a backup. For manual backups, stop the server first and back up both the database and any existing key file together. Include the preferences file if you also want to restore UI preferences.

## Desktop task notifications

OctoDay shows an in-app alert when one of its tabs is in the foreground. When you switch windows or close all tabs, the server can send desktop notifications while it is running in your signed-in desktop session. The operating system's notification settings control whether those alerts appear.

- Windows shows system notifications with the OctoDay name and icon; click the notification to open its task. On first use, OctoDay registers a Start menu shortcut and app identity. If the system notification API is unavailable, it falls back to a tray balloon shown under the PowerShell identity.
- macOS prefers `terminal-notifier` on the server's `PATH`. On first use, OctoDay builds a dedicated notification bundle with the OctoDay icon in `~/Library/Caches/OctoDay/OctoDay.app` (ad-hoc signed with the built-in `codesign`; Xcode is not needed). The banner shows the OctoDay icon and clicking opens the task. This bundle has its own bundle ID and asks for notification permission separately under System Settings → Notifications → OctoDay. Before permission is granted, or if delivery through the dedicated bundle fails, OctoDay falls back to plain `terminal-notifier` using its existing permission. When `terminal-notifier` is not on `PATH`, OctoDay falls back to the built-in `osascript`, which uses the system default icon and cannot open tasks on click.
- Linux needs `notify-send` on the server's `PATH` (for example, `libnotify-bin` on Debian or Ubuntu) and access to a desktop notification service. Supported versions include the OctoDay icon. With action support in both `notify-send` and the desktop, **Open task** uses `xdg-open` from the server's `PATH`.

## Iteration collaboration

Pending includes new requests and follow-up feedback. Active includes requests for information, accepted work, work in progress and deliveries awaiting verification. Finished includes completed, closed, rejected, collected and withdrawn requests. Only requests converted to tasks, including those also saved as resources, can be delivered. Starting a linked task marks work in progress. A successful run does not send a delivery.

In request details, choose Start work, Update progress or Send for verification. A delivery summary is required. Add optional verification steps, HTTP or HTTPS links and up to three screenshots. Only selected text from a final reply is inserted. Check the public content and confirm. Internal notes and execution logs are never shared automatically.

Under Needs my attention, choose Confirm resolved to mark a delivery completed or Still an issue to describe the problem and optionally attach screenshots. Follow-up returns to the owner’s Inbox. Repeat verification as needed. Owners can close a request with a reason. Closure is distinct from verification. Requests never complete on timeout. Screenshots follow retention settings after completion or closure. Text is kept.

Search same-iteration tasks by title or ID or create and link one in a single transaction. A failed save rolls back both changes. Task details show the source. Deletion preserves request history. For follow-up, choose Continue with feedback on any successful, interrupted or stopped linked task or continuation that is not archived. Optionally include screenshots and check the goal before starting. Select a task and attempt when delivering. Only the owner sees this source. Delivery screenshots count only toward global storage.

Filter requests on the collaborator page. Information and verification requests appear first. The visible page checks every 30 seconds, on return and on refresh. During feedback, manual refresh only checks status. Copy text before discarding. Owner details prompt for refresh when changes arrive. Both sides see who acts next. Viewing the latest timeline entry marks it read in this tab. Opening owner details keeps the inbox item. After completion, choose Create from this request to copy text and links. Select screenshots again.

After starting the service, expand First connection and troubleshooting. Verify the local CA fingerprint independently before configuring device trust. Open /check on the collaborator’s device without an invitation. Stop on certificate warnings. Use 127.0.0.1 only on the host. Check service availability, LAN, port, firewall and DNS if the connection fails.

When switching iterations or requests on the same page, text drafts are kept separately by identity, iteration, request and version. Select screenshots again. Reloading, closing the page or signing out clears drafts. If submission fails, keep the page open and retry after reconnecting.

Open System → Collaboration choose a private address and port in the Service tab, and turn on the Collaboration service switch beside the heading. Click it again to stop the service. Adjust attachment quotas and retention in the Storage tab on the same page, and manage collaborator status, deletion, iteration access and recovery links across iterations in the Collaborators tab. Open `#/collaboration?tab=storage` or `?tab=guests` to go to a tab directly. The service is off by default and stays off after a restart unless "Start automatically on restart" is checked, which restores the saved listener address, port and hostname and already shared iterations on boot (stopping manually keeps the checkbox, switching, migrating or restoring data still requires manual start, and an auto-start failure never blocks OctoDay and is shown in the panel). Use a dedicated DNS name pointing to that address. Download the public CA certificate locally and verify its fingerprint independently before trusting it on a collaborator device. Never bypass certificate warnings.

Beside the iteration title, the plan status, active status and collaboration status are shown in that order; collaboration status is a chip with a user icon: Collaboration · Unavailable in neutral colors when neither sharing nor the service is available; Collaboration · Can open in info blue when the service is available but sharing is off; Collaboration · No service in warning orange when sharing is on but the service is unavailable; Collaboration · Enabled in green when both the service and iteration sharing are on. The leftmost secondary icon beside the title is the Collaboration settings user icon button, an icon-only control like Edit, Archive and Delete with a hover tooltip and accessible name of Collaboration settings · status; it is always shown for unarchived iterations (while the service is off the dialog asks you to turn it on, sharing a new iteration is disabled, but an already shared iteration can still be stopped). Enter the public name and description, then share a single-use invitation (7 days). Handle requests on the Collaboration requests tab of the iteration's Recent tasks panel (shown when the iteration has requests). Click a request to open its detail dialog. Choose View task in the details. Deleted tasks are marked as deleted and request history is retained. Each pending request is its own Inbox item that opens that request. Collaborators can edit or withdraw their own pending requests. Handle the current version, ask for more information, reject it, or preview and save a task, an iteration resource, or both. Saved tasks do not run automatically. Verify identity before issuing a recovery link (24 hours). Redeeming it signs out old sessions.

Set both OCTODAY_COLLAB_CERT and OCTODAY_COLLAB_KEY to local PEM file paths for a custom certificate. Restart OctoDay and start sharing manually unless "Start automatically on restart" is enabled. The hostname or IP must match the certificate. The default port is 4318. Local CA keys remain in collaboration/tls under the data directory. Restrict access to the account running OctoDay.

New requests and revisions appear in the Inbox. Open the iteration to review. Desktop alerts contain the iteration name only. Select a task template to preview the prompt and resource selection for each stage. Appending a resource does not override API exclusions. Local agents are not restricted by API sharing preferences.

Edit the goal with the rich text editor. Restore a draft in the same tab for the same request version. Check unverified passages after pasting or optimizing. Only explicitly selected and confirmed instructions or skills may expand. Add, edit or remove text and URL resources independently. Preview and confirm before saving.

Storage shows the database file size, logical attachment usage, per-collaborator usage and reclaimable bytes. Defaults are 2 GiB total, 200 MiB per collaborator and 30 days for closed requests. Changing retention also affects existing closed requests. Check the affected requests before early cleanup. Cleanup preserves text and independent task images and may not shrink the database file.

Check the expiry warning in Preferences within 30 days of certificate expiry. Reissue a local service certificate there or replace custom PEM files and restart sharing. After an interrupted directory change, restart OctoDay with the same preferences file. If sharing stays locked, retain both directories and the transfer record and restore a verified backup.

OCTODAY_DISABLE_COLLAB_NOTICES=1 suppresses desktop collaboration alerts. Transfer records use the preferences path followed by .transfer and a unique identifier. Keep this file and both databases together until recovery completes.
