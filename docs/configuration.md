[简体中文](configuration.zh-CN.md) | English

# Configuration & Runtime

For installation and running your first task, see [Quick Start](../README.md#quick-start).

## Pairing and task permissions

Edit the project to set task history access. New projects default to Development records; existing projects without a setting use Summaries only. Summaries include titles, status and execution facts across directories, iterations and archived tasks in the project, plus instruction names. Keep secrets out of titles. Development records also provides filtered text. Provider access to this text requires separate opt-in, disabled by default and independent of file access. Restricting access keeps history and cannot recall delivered content. See the [review endpoints](development.md).

After startup, enter the latest one-time pairing code from the service terminal in the browser to connect the workbench. You can refresh or open another tab at the same address in the same browser. Foreground interaction renews access automatically. Background updates do not. After 12 idle hours, management access pauses while tasks keep running. For the next 12 hours, click **Confirm and continue** in the original paired tab with its cookie intact to resume task progress and blocked actions. After a service restart, lost credentials, or a longer absence, enter the latest code in the dialog. No reload is needed, and unsubmitted edits are preserved. Do not send pairing codes, sessions, or task credentials to agents.

Ordinary actions keep the existing permission mode. Recognized access to core secrets is denied directly. Restricted operations require one-time confirmation even in auto-approve mode, and auto-deny still applies. Check sensitive access events on the timeline. Authorized materials remain available on demand. This protection depends on engine reporting and cannot isolate processes with the same privileges.

## Startup Modes

Run these commands from the root of the OctoDay repository. Both modes require Node.js 24+, pnpm, and installed dependencies (`pnpm install`).

| Purpose | Command |
| --- | --- |
| Build and start (default) | `pnpm octoday` or `yarn octoday` |
| Development | `pnpm octoday dev` |
| Start an existing build only | `pnpm octoday start` (run `pnpm build` first) |

The server listens only on `127.0.0.1`, defaulting to port `4317`. The workbench runs in local single-user mode and should be accessed from the local machine. When using a production build, rebuild and restart the server after code changes.

Run `pnpm octoday --help` to see available commands, or use `octoday` directly if the project's executables are linked into your PATH. The existing `pnpm dev`, `pnpm start`, and `pnpm storage:compact` scripts still work.

### Environment Variables

Set these in the terminal where you launch OctoDay.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OCTODAY_PORT` | `4317` | Local HTTP port |
| `OCTODAY_DATA_DIR` | `.octoday/` in repo | Default data directory. If a data directory is already saved in the preferences file, that saved value takes precedence |
| `OCTODAY_PREFERENCES_FILE` | `.octoday.preferences.json` in repo | Local preferences file path |
| `OCTODAY_BROWSER` | Searches common install paths | Chrome, Chromium, or Edge executable used for browser tests |

For in-place upgrades from older versions, OctoDay continues to read an existing `.front-day/` database and encryption key, and the `.front-day.preferences.json` preferences file. When both new and old files exist, the new paths take precedence by default, and a saved `dataDirectory` still takes precedence over the default data directory. Existing `FRONT_DAY_*` environment variables remain compatible as fallbacks for `OCTODAY_*`; when both new and old variables are set for the same option, `OCTODAY_*` wins. Previously configured MCP connections and browser preferences continue to work.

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

- If you are signed in via terminal but the health check fails, verify the OS user account, CLI path, and terminal launch environment. Codex uses `CODEX_HOME` from the launch environment; on Windows, when unset, it attempts to use the current user's existing `~/.codex` if present.
- Leaving the model blank uses the CLI's default selection. Cursor also supports `Auto` and custom model IDs. Connection checks verify session startup and configuration handling; you can verify actual generation with a small task.
- Automatic selection prefers connected and authenticated engines first, and falls back to engines with an established session whose authentication is pending confirmation. Specify an executor on a task or in **Settings** to pin your choice.

## Provider APIs

In **Engines & APIs → Configure Provider API**, choose a provider and model, enter your API key, and save. You can pick a preset model or enter a custom model ID, and save multiple named profiles under the same provider. **Check API Connection** sends a short test message to verify authentication, model availability, quota, and network connectivity, which may incur minor usage. [Provider & Model Presets](../shared/prompt-optimizer.ts)

Provider APIs are only for helper generation such as prompt optimization, experience summaries and plan reports. They cannot execute tasks: new tasks, pipeline stages, read-only tasks, continuation handoffs and the default executor accept only local agent engines. Deleting an API profile currently used for optimization automatically disables optimization. [Prompt Optimization](task-workflows.md#provider-apis-and-prompt-optimization)

[Execution observation](features/execution-efficiency/README.md#21-current-operation) turns on automatically with each new run. You can turn it off in **Tools & Logs** of the current task and clear the current statistics. The switch is not written to the preferences file and turns on again on the next run. No model or instructions need to be configured.

## Resource Accounts

**Resource Accounts** are used to read protected HTTP or HTTPS resources. Choose Basic, Bearer, Custom Header or Web login. Basic can store an encrypted password or read it from an environment variable; Bearer and Custom Header read from environment variables. The account's protocol, host, and port must match the resource URL. The account **Description** is passed to the Agent as `accountUsage` alongside the bound resource.

For **Web login (form)**, use a trusted local environment and enter a single public HTTPS target URL. The sign-in page, form POST URL and success marker are blank by default; specify them manually when the entry point or form is ambiguous. Save the username and password, enable content reading on the URL resource and bind the account, then verify with **Test online content**. Changing the binding requires re-entering the password. Once a resource account is bound and content reading is enabled, all authentication methods read on demand. Even when marked critical or manually selected, preflight and initial context do not read the body. After the Agent requests it through the resource entry, the body may enter model input and task history. Historical provider API task exclusions still take precedence. Concurrent reads are merged within the same stage attempt, retaining up to 12 page entries, and body snapshots are valid for 5 minutes. Responses marked no-store retain no body. Read records show the source, whether form submission was attempted, and the outcome. New requests sign in independently without reusing cookies. An optional same-origin read-only detail path (such as `/items/`) allows only directly linked pages with numeric or UUID identifiers, with no query or fragment. Changing the authorization requires re-entering the password. Same-origin login redirects, CSRF and JSON sign-in results are supported; scripts are not executed and CAPTCHAs are not handled. Each response is capped at 8 MB and extracted content at 1 MB. The server uses temporary cookies and does not provide isolation from equally privileged local processes.

**Web login (local browser)** uses an isolated temporary browser context and a controlled temporary profile for the local browser path. It does not read everyday browser data or sign-in state, and does not bundle a browser binary. Real-password auto sign-in is disabled in the default production instance: it is enabled only when an isolated test instance explicitly sets `OCTODAY_BROWSER_LOGIN=synthetic` and registers a test strategy in test preload, and then allows only `.test` hosts with synthetic credentials; by default saving or testing this authentication type is refused with `web_login_disabled`. The UI shows the discovery path and missing-browser hint for local Chrome/Edge on Windows. By default it recognizes same-origin single-page sign-in forms; it stops if the form is ambiguous, is replaced dynamically, or if the origin, target, or authorization changes before submission. Limited declarative rules can be configured (sign-in entry, username/password input name, submit button text, success marker, restricted content region selector); only constants are stored, with no scripts or arbitrary selectors. Test login (`POST /api/accounts/:id/test-login`) uses an isolated temporary session that is destroyed at the end and does not authorize tasks. On CAPTCHA or MFA, automated actions pause; the task timeline shows that user verification is pending and provides continue/cancel entries. The default wait is 300 seconds, configurable via `OCTODAY_WEB_LOGIN_VERIFY_TIMEOUT_MS`, with a hard cap of 600 seconds. No screen or input is forwarded to the Agent while waiting. Timeout, cancellation, window close, re-binding, password update, revocation, retry, stage end, or service exit destroys the session and discards late results. Only sanitized single-page text from the configured region is extracted; raw DOM, form values, hidden fields, scripts, and links carrying authentication parameters are never returned. Test-fixture certificate exceptions and disabled-proxy arguments exist only in test preload and never enter production code. Cross-origin SSO, long-lived sessions, and automatic sign-in on real sites remain to be verified separately after isolation admission.

When **Read content at task start** is enabled on other URL resources, OctoDay can fetch `text/*`, XHTML, and JSON responses. Each response is capped at 1 MB (1,000,000 bytes) with a 15-second timeout. Redirects abort the fetch. OctoDay extracts static text from HTML, provides an excerpt for long content at task start, and allows paged reading through the resource index. If the response exceeds the cap or has no static text, OctoDay gives the reason and retains the original link. Configured credentials in fetched content are replaced with `[REDACTED]`, and environment variables declared as resource credentials are stripped from Agent and test child processes. [Resource Fetch Implementation](../server/resources/index.ts)

## Data & Preferences

| File | Default Location & Purpose |
| --- | --- |
| `workbench.sqlite` | `.octoday/`, stores configuration, tasks, and events using SQLite WAL mode |
| `workbench.sqlite.key` | `.octoday/`, stores the AES-256-GCM encryption key, generated when saving encrypted credentials for the first time |
| `workbench.sqlite.lock` | `.octoday/`, ensures only one server process uses a given data directory |
| `.octoday.preferences.json` | Repo root, stores preferences such as data directory, default executor, default task type, follow output, recent task limit, and theme |

The session response timeout in **Settings → Default Preferences** defaults to 60 seconds. It applies when a local engine opens, restores, or forks a session for a task, and changes apply on the next connection after saving. The **Execution Process** section of task details records request outcomes, elapsed time, and ACP history replay progress.

Before switching data directories, wait for running tasks and write operations to complete. Select an empty directory without existing OctoDay data in **Storage** and save; OctoDay copies the database and key and activates the new directory, leaving the old directory as a backup. For manual backups, stop the server first and back up both the database and any existing key file together. Include the preferences file if you also want to restore UI preferences.

In **Storage → Storage Management**, choose **Create backup** to write a consistent snapshot of the running instance to a new directory under the chosen location. The backup contains the database, any credential key, preferences, and a checksum manifest. Keep the entire directory when storing the backup, and make the location accessible only to people allowed to use these credentials.

Before restoring, use **Prepare restore copy** and choose the backup directory and where to place the copy. OctoDay verifies file digests, SQLite integrity, and locally stored credentials, and prepares the data and preferences in the new directory. Use the `preferences.json` path shown in the result as `OCTODAY_PREFERENCES_FILE`; you start and open the copy yourself. Workspace files, native engine sessions, and environment variables remain managed in their own locations.

## Desktop task notifications

OctoDay shows an in-app alert when one of its tabs is in the foreground. When you switch windows or close all tabs, the server can send desktop notifications while it is running in your signed-in desktop session. The operating system's notification settings control whether those alerts appear.

- Windows shows system notifications with the OctoDay name and icon; click the notification to open its task. On first use, OctoDay registers a Start menu shortcut and app identity. If the system notification API is unavailable, it falls back to a tray balloon shown under the PowerShell identity.
- macOS prefers `terminal-notifier` on the server's `PATH`. On first use, OctoDay builds a dedicated notification bundle with the OctoDay icon in `~/Library/Caches/OctoDay/OctoDay.app` (ad-hoc signed with the built-in `codesign`; Xcode is not needed). The banner shows the OctoDay icon and clicking opens the task. This bundle has its own bundle ID and asks for notification permission separately under System Settings → Notifications → OctoDay. Before permission is granted, or if delivery through the dedicated bundle fails, OctoDay falls back to plain `terminal-notifier` using its existing permission. When `terminal-notifier` is not on `PATH`, OctoDay falls back to the built-in `osascript`, which uses the system default icon and cannot open tasks on click.
- Linux needs `notify-send` on the server's `PATH` (for example, `libnotify-bin` on Debian or Ubuntu) and access to a desktop notification service. Supported versions include the OctoDay icon. With action support in both `notify-send` and the desktop, **Open task** uses `xdg-open` from the server's `PATH`.

## Iteration collaboration

Pending includes new requests and follow-up feedback. Active includes requests for information, accepted work, work in progress and deliveries awaiting verification. Finished includes completed, closed, rejected, collected and withdrawn requests. Only requests converted to tasks, including those also saved as resources, can be delivered. Starting a linked task marks work in progress. A successful run does not send a delivery.

In request details, choose Start work, Update progress or Send for verification. A delivery summary is required. Add optional verification steps, HTTP or HTTPS links and up to three screenshots. Only selected text from a final reply is inserted. Check the public content and confirm. Internal notes and execution logs are never shared automatically.

Under Needs my attention, choose Confirm resolved to mark a delivery completed or Still an issue to describe the problem and optionally attach screenshots. Follow-up returns to the owner's Inbox. Repeat verification as needed. Owners can close a request with a reason. Closure is distinct from verification. Requests never complete on timeout. Screenshots follow retention settings after completion or closure. Text is kept.

Search same-iteration tasks by title or ID or create and link one in a single transaction. A failed save rolls back both changes. Task details show the source. Deletion preserves request history. For follow-up, choose Continue with feedback on any successful, interrupted or stopped linked task or continuation that is not archived. Optionally include screenshots and check the goal before starting. Select a task and attempt when delivering. Only the owner sees this source. Delivery screenshots count only toward global storage.

Filter requests on the collaborator page. Information and verification requests appear first. The visible page checks every 30 seconds, on return and on refresh. During feedback, manual refresh only checks status. Copy text before discarding. Owner details prompt for refresh when changes arrive. Both sides see who acts next. Viewing the latest timeline entry marks it read in this tab. Opening owner details keeps the inbox item. After completion, choose Create from this request to copy text and links. Select screenshots again.

After starting the service, expand First connection and troubleshooting. Verify the local CA fingerprint independently before configuring device trust. Open /check on the collaborator's device without an invitation. Stop on certificate warnings. Use 127.0.0.1 only on the host. Check service availability, LAN, port, firewall and DNS if the connection fails.

When switching iterations or requests on the same page, text drafts are kept separately by identity, iteration, request and version. Select screenshots again. Reloading, closing the page or signing out clears drafts. If submission fails, keep the page open and retry after reconnecting.

Open **Settings → Collaboration**, choose a private address and port in the **Service** tab, and turn on the **Collaboration service** switch beside the heading; click it again to stop the service. Adjust attachment usage and retention in the **Storage** tab on the same page, and manage collaborator status, deletion, iteration access and recovery invitations across iterations in the **Collaborators** tab. Open `#/collaboration?tab=storage` or `?tab=guests` to go to a tab directly. The service is off by default and stays off after a restart unless "Start automatically on restart" is checked, which restores the saved listener address, port and dedicated hostname together with already shared iterations on boot (stopping manually does not clear the checkbox, and switching, migrating or restoring data directories still requires manual start; an auto-start failure never affects the main workbench service and its reason is shown in the panel). Use a dedicated hostname resolving to that address. Download the public CA certificate locally, verify its fingerprint independently, and then trust it on collaborator devices. Never skip certificate warnings.

When entering an iteration, the iteration title row shows task status, active status and collaboration status in that order; collaboration status is a chip with a user icon: Collaboration · Unavailable in neutral colors when sharing is off and the service is unavailable; Collaboration · Can open in info blue when the service is available but sharing is off; Collaboration · No service in warning orange when collaboration is on but the service is unavailable; Collaboration · Enabled in green when both the service and iteration collaboration are on. The leftmost secondary button beside the title is the **Collaboration settings** user icon button; like Edit, Archive and Delete it is an icon-only button with a hover tooltip and accessible name of Collaboration settings · status. It is always shown for unarchived iterations (while the service is off the dialog asks you to turn it on; new iteration collaboration cannot be shared, but an already shared iteration can still be closed). Enter the public name and description, then open it and send a single-use invitation (7 days). Requests are handled in the **Collaboration requests** tab of the iteration's **Recent tasks** panel (shown when the iteration has requests); click a request to open its detail dialog. Click **View task** in the details. After a linked task is deleted, handling records are preserved and the task is shown as deleted. Each pending request is its own Inbox item that opens that request directly. Collaborators can edit or withdraw their own pending requests. Owners can send a request back for more information, reject it, or preview and convert it to a task, save it as an iteration resource, or both. Saved tasks remain unstarted. Identity must be verified before sending a recovery invitation (24 hours); redeeming it invalidates old sessions.

A custom certificate requires setting both `OCTODAY_COLLAB_CERT` and `OCTODAY_COLLAB_KEY` to the local PEM certificate and private key files. Unless "Start automatically on restart" is checked, start collaboration manually after restarting the workbench; the hostname or IP must match the certificate. The default port is 4318. The local CA private key is stored in `collaboration/tls` under the data directory; restrict it to the account running the workbench.

New requests and revisions enter the Inbox center; click the corresponding iteration to review. Desktop alerts show only the iteration name. Choosing an execution template lets you review the prompt, selection, appending and send scope per stage. Appending does not bypass API exclusions; local executors are not restricted by API sharing settings.

Review goals in the rich text editor. A draft for the corresponding request version can be restored within the same tab. Check paragraphs of unknown origin after pasting or optimizing. Only explicitly selected and confirmed instructions or skills are expanded. Text and URL resources can be added, edited or removed separately; preview and confirm before saving.

Storage management shows the database file size, attachment usage, per-collaborator usage and reclaimable quota. Defaults are 2 GiB global, 200 MiB per collaborator, and 30 days retention for finished requests. Changing retention days also affects existing finished requests. Early cleanup requires checking the affected requests and confirming; text and independent task images are kept, and the database file may not shrink immediately.

Preferences show a reminder 30 days before certificate expiry. You can reissue the local service certificate there; for a custom certificate, replace the PEM files and start collaboration again. If switching the data directory is interrupted, restart with the original preferences file. If it is still locked, keep the data from both sides and the transfer record, and restore from a verified backup.

Setting `OCTODAY_DISABLE_COLLAB_NOTICES=1` turns off desktop collaboration alerts. Transfer records are stored next to the preferences file with `.transfer` and a unique identifier appended to the file name. Keep the record and the databases from both sides until recovery completes.
