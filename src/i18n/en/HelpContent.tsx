import { BookOpen, Cable, CalendarRange, Database, FileText, FolderKanban, GitBranch, GitFork, KeyRound, Lightbulb, ListTodo, Network, PlayCircle, Rocket, Sparkles, SquareSlash, Users } from 'lucide-react'
import { factStatuses } from '../../../shared/facts.ts'
import { factDescriptions, factLabels, promptContextLabels } from '../labels.ts'
import { DisclosureSummary, ExternalLink } from '../../components/ui.tsx'

export default function HelpContent() {
  return <>
    <section className="panel help-section" id="help-start" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Rocket size={20} /></div>
        <div><h2>Quick start</h2><p>Register a project and run a read-only task to check the connection between OctoDay and your agent.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <p className="help-text">The executor runs your task. OctoDay helps you confirm the goal, understand what happens, use the results and pick up where you left off.</p>
          <h3>Run the workbench</h3>
          <ul className="help-list">
            <li>Install Node.js 24 or later and pnpm locally. On first use, run <code>pnpm install</code> in the OctoDay repository root to install dependencies. Run <code>pnpm octoday</code> (or <code>yarn octoday</code>) to build and serve, or <code>pnpm octoday dev</code> for development. To serve a separate build, run <code>pnpm build</code> followed by <code>pnpm octoday start</code>.</li>
            <li>After startup, enter the latest one-time pairing code from the service terminal in the browser dialog and click Connect. The dialog shows a key icon, instructions and the code field. A failed attempt is announced above the button. You can refresh or open another tab at the same address in the same browser. Foreground interaction renews access. Background updates do not. After 12 idle hours, management access pauses while tasks keep running. For the next 12 hours, confirm in the original paired tab with its cookie intact to resume progress updates and blocked actions. After a service restart, lost credentials or a longer absence, enter the latest code in the dialog. Your edits stay in place without a reload. Keep pairing codes, sessions and task credentials away from agents.</li>
            <li>Ordinary actions keep the existing permission mode. Recognized secret access is denied. Restricted operations need confirmation even in auto-approve mode (reported commands that print the context token or other credential environment variables are also restricted, while building an Authorization header with the token is not). Auto-deny still applies. Expand sensitive access records in the execution timeline to see recognized filenames, variable names or resource categories, consecutive decisions for a request, operation type, permission mode and request ID. The collapsed row shows the latest decision. Raw commands, paths and credentials are omitted. Authorized materials remain available on demand. Protection depends on engine reporting and does not isolate processes with the same privileges. In real-machine tests with Claude Code under local settings, some Bash commands are approved inside the engine without an approval request to OctoDay and subprocesses inherit the task token to reach loopback; that token is limited to this attempt and read-only endpoints and expires as soon as the attempt ends or stops. Tasks explicitly marked Strong isolation are blocked from starting while OS-level isolation is unavailable; ordinary tasks remain runnable, and task entry points keep a persistent notice that same-account processes are not isolated.</li>
            <li>Press <kbd>Ctrl+C</kbd> in the interactive terminal to stop the service. If tasks are running, waiting or queued, confirm with <kbd>Y</kbd> to interrupt them and exit. Press <kbd>N</kbd> or wait 10 seconds to cancel. With no pending work the service exits immediately.</li>
            <li>The default address is <code>http://127.0.0.1:4317</code>, accessible only on this computer. Set <code>OCTODAY_PORT</code> to change the port.</li>
            <li>The main pane scrolls independently, keeping navigation and the top bar visible. Switching pages, projects or iterations returns to the top. Dialogs pause background scrolling.</li>
            <li>The OctoDay logo above the menu and the browser tab share a bright blue calendar icon with an 8. Click the logo to return to Projects &amp; iterations. The desktop sidebar footer opens Help and About. About includes product details, version and font licenses.</li>
            <li>Projects &amp; iterations, Task history, Plans and Memory &amp; learning stay visible. Execution and System start collapsed. Expand them independently or open a page to expand its group automatically. On narrow screens swipe across the top menu for all entries, including Help and About.</li>
            <li>Upgrades retain your local database, preferences and MCP connections. New installations use <code>.octoday/</code> and <code>.octoday.preferences.json</code> by default. Legacy startup scripts and <code>FRONT_DAY_*</code> environment variables still work.</li>
            <li>Read-only tasks default to local Codex. You can also choose a local engine marked “Read-only access cannot be guaranteed”. Review the warning before submitting.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Run your first read-only task</h3>
          <p className="help-text">From the project overview, project details or iteration details, open the menu beside New task and choose Run read-only task. Check the working directory and task scope, then choose an executor configuration. Changing executors or checking again preserves the goal and attachments.</p>
          <ul className="help-list">
            <li><strong>Local Codex</strong> The first Codex configuration is selected by default. Install and sign in to Codex CLI under the system account running OctoDay. Wait for the read-only sandbox session check to pass. Task content and code read may reach the connected model service.</li>
          </ul>
          <p className="help-text">After the check passes, edit the goal and click Start read-only task. These tasks deny additional permissions, skip project test commands and skip automatic reads of registered online resources. Review output and file evidence in the execution view.</p>
        </section>
        <section className="help-subsection">
          <h3>Everyday workflow</h3>
          <ol className="help-steps">
            <li><div><strong>Register a project</strong><p>Choose a local directory and enter a name in Projects &amp; iterations. Use either an emoji or a local image (PNG, JPEG, WebP or SVG up to 1 MB) as the icon. The default is a folder. Add background (scope, conventions, constraints and acceptance criteria) and a test command to reuse automatically in new project tasks.</p></div></li>
            <li><div><strong>Add resources</strong><p>Organize requirements, designs, APIs, standards and tests as text, URLs, local files or folders. Add parsing instructions as needed.</p></div></li>
            <li><div><strong>Configure an executor</strong><p>Expand Execution in global navigation. Check local engines or add and test provider APIs for prompt optimization and other helper features in Engines &amp; APIs. Tasks can use only local agent engines. This group also contains resource accounts, pipeline templates, instructions and skills, and prompts. Preferences, Storage and Collaboration are under System.</p></div></li>
            <li><div><strong>Create a task</strong><p>Click New task on a project or iteration card. On wide screens enter the goal on the left and select the task type on the right. Expand acceptance and execution settings as needed. Specify an executor, permission mode or pipeline template. An available local engine is chosen automatically by default. Context preview and Preflight checks appear as quieter folds below a thin divider at the bottom of the right column, separate from configuration sections.</p><p>Add resource and New task stack vertically on narrow screens. Scroll long forms while the bottom actions stay visible. Background scrolling resumes when the last dialog closes.</p></div></li>
            <li><div><strong>Follow execution</strong><p>Task details show messages, tool calls and test results live. Long output scrolls inside the execution area while the header and input stay in place. Approvals, questions and stage gates pause execution for your input.</p></div></li>
          </ol>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-projects" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><FolderKanban size={20} /></div>
        <div><h2>Projects, iterations and resources</h2><p>Projects hold long-term background and shared resources. Iterations define the current scope.</p></div></div></div>
      <div className="help-body">

        <section className="help-subsection">
          <h3>Share an iteration</h3>
          <ul className="help-list">
            <li><strong>Collaboration settings entry</strong>. Open an iteration and click the Collaboration settings icon, the leftmost secondary button beside the iteration title, followed by Edit, Archive and Delete. It is an icon-only secondary button like Edit, Archive and Delete, with a hover tooltip and accessible name of Collaboration settings · status. It is always shown for unarchived iterations.</li>
            <li><strong>Collaboration settings states</strong>. Beside the iteration title, the plan status, active status and collaboration status are shown in that order; collaboration status appears as a chip with a user icon: Collaboration · Unavailable in neutral colors, Collaboration · Can open in info blue, Collaboration · No service in warning orange, and Collaboration · Enabled in green. While the collaboration service is off, the dialog asks you to turn it on in System → Collaboration, sharing a new iteration is disabled, and an iteration that is already shared can still be stopped.</li>
            <li><strong>Share and stop sharing</strong>. In the Collaboration settings dialog, enter the public name and description and click Share iteration at the bottom right. Once shared, the bottom right shows Generate single-use invitation (7 days) and the bottom left shows Stop sharing iteration in red. Update public details is enabled only after you edit the public details.</li>
            <li><strong>Iteration collaborators</strong>. Collaborators lists this iteration's collaborators: Issue recovery link after verifying identity, or Revoke access. Verify identity before issuing a recovery link (24 hours). Redeeming it signs out old sessions. All collaborators beside the heading opens the Collaborators tab on the Collaboration page.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Handle collaboration requests</h3>
          <ul className="help-list">
            <li><strong>Request tabs</strong>. When this iteration has requests, the Recent tasks panel heading shows Recent tasks | Collaboration requests tabs. Recent tasks is selected by default, and an orange count beside Collaboration requests shows requests needing attention. The address remembers the selected tab, so it is kept after refreshing. While Collaboration requests is selected, Refresh replaces Pending and More at the right of the heading. Project pages and archived iterations do not show these tabs.</li>
            <li><strong>Request list and statuses</strong>. Requests are grouped as Pending, Active and Finished. Each row shows the title, collaborator, version, update time and status. Pending includes new requests and follow-up feedback. Active includes requests for information, accepted work, work in progress and deliveries awaiting verification. Finished includes completed, closed, rejected, collected and withdrawn requests. Only the 5 most recent finished requests are shown at first; later pages show up to 25 each. Click any request to open its detail dialog, read every version and handle it. Choose View task in the details. Deleted tasks are marked as deleted and request history is retained.</li>
            <li><strong>Handling and delivery</strong>. Only requests converted to tasks, including those also saved as resources, can be delivered. Starting a linked task marks work in progress. A successful run does not send a delivery. In request details, choose Start work, Update progress or Send for verification. A delivery summary is required. Add optional verification steps, HTTP or HTTPS links and up to three screenshots. Only selected text from a final reply is inserted. Check the public content and confirm. Internal notes and execution logs are never shared automatically.</li>
            <li><strong>Review and save</strong>. Owners can ask for more information, reject a request, or preview and save a task, an iteration resource, or both. Saved tasks stay not started and do not run automatically. Edit the goal with the rich text editor and restore a draft in the same tab for the same request version. Check unverified passages after pasting or optimizing; only explicitly selected and confirmed instructions or skills may expand. Add, edit or remove text and URL resources independently, then preview and confirm before saving. Select a task template to preview the prompt, resource selection, appending and sending scope for each stage. Appending a resource does not override API exclusions, and local agents are not restricted by API sharing preferences.</li>
            <li><strong>Knowledge reuse and external sources</strong>. When converting to a task, the review reuses the current knowledge scope summary with project inheritance, iteration elements and issues to check. When collaborator material matches existing content, view the original source and remove the duplicate; a same-named element with different content only warns and never overwrites the long-term rule. External descriptions and feedback keep source markers, cannot expand instructions or inherit owner authorization, and do not become active experience automatically; only the owner can organize or confirm them.</li>
            <li><strong>Linking tasks and continuations</strong>. Search same-iteration tasks by title or ID or create and link one in a single transaction. A failed save rolls back both changes. Task details show the source, and deletion preserves request history. For follow-up, choose Continue with feedback on any successful, interrupted or stopped linked task or continuation that is not archived. Optionally include screenshots and check the goal before starting. Select a task and attempt when delivering. Only the owner sees this source. Delivery screenshots count only toward global storage.</li>
            <li><strong>Inbox and desktop alerts</strong>. Each pending request appears as its own Inbox item with the request title, project, iteration, collaborator and version, and the sidebar Inbox count counts requests. Click an item to open that request's detail dialog. Every collaborator submission or revision sends one desktop alert that contains only the iteration name; clicking it opens that request.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Collaborators and verification</h3>
          <ul className="help-list">
            <li><strong>Join and submit</strong>. Collaborators open the invitation and enter a display name. The top bar shows their identity and Sign out. Use the top bar to switch between light and dark themes; the choice is saved in this browser and otherwise follows the system. In a new request, the expected result and links are under Add expected result and links, and each request card shows its status, update time and owner feedback. Collaborators can edit or withdraw their own pending requests. If joining, a button action or loading timeline history fails, an in-app error dialog appears; press Esc or choose Close to dismiss it.</li>
            <li><strong>Verification and follow-up</strong>. Under Needs my attention, collaborators choose Confirm resolved to mark a delivery completed or Still an issue to describe the problem and optionally attach screenshots. Follow-up returns to the owner’s Inbox. Repeat verification as needed. Owners can close a request with a reason. Closure is distinct from verification. Requests never complete on timeout. Screenshots follow retention settings after completion or closure. Text is kept.</li>
            <li><strong>Refresh and read state</strong>. Collaborators can filter requests, with information and verification requests first. The visible page checks every 30 seconds, on return and on refresh. During feedback, manual refresh only checks status; copy text before discarding. Owner details prompt for refresh when changes arrive. Both sides see who acts next. Viewing the latest timeline entry marks it read in this tab, while opening owner details keeps the inbox item. After completion, choose Create from this request to copy text and links. Select screenshots again.</li>
            <li><strong>Draft retention</strong>. When switching iterations or requests on the same page, text drafts are kept separately by identity, iteration, request and version. Select screenshots again. Reloading, closing the page or signing out clears drafts. If submission fails, keep the page open and retry after reconnecting.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Storage and collaborator management</h3>
          <ul className="help-list">
            <li><strong>Storage tab</strong>. In System → Collaboration, the Storage tab shows the database file size, logical attachment usage and reclaimable bytes in KiB, MiB or GiB. Hover a value to see the exact bytes. The bar below attachment usage turns orange or red near the global limit. Refresh and Save limits and retention sit beside the heading; saving is enabled only after you change a value. Defaults are 2 GiB total, 200 MiB per collaborator and 30 days for closed requests. Changing retention also affects existing closed requests. Check the affected requests before early cleanup. Cleanup preserves text and independent task images and may not shrink the database file.</li>
            <li><strong>Collaborators tab</strong>. The Collaborators tab lists collaborators across iterations and shows active collaborators by default. Search by name, IP or short ID and filter by status or iteration access. Each collaborator shows the last visit, IP, request count, attachment usage and authorized iterations. Disabling requires confirmation and immediately signs out every session and revokes unredeemed recovery links, while access records and requests are kept. Enabling does not restore old sessions. Verify identity, then issue a recovery link from an authorized iteration that is shared. Revoking access to one iteration also requires confirmation, and rejoining needs a new invitation.</li>
            <li><strong>Iteration collaborator management</strong>. Collaborator management in the iteration's Collaboration settings dialog covers that iteration only and marks disabled collaborators. Iteration links on the Collaborators tab open that dialog.</li>
            <li><strong>Deleting collaborators</strong>. Collaborators without requests or attachments can be removed with Delete collaborator, which permanently deletes their identity, access, sessions and unredeemed invitations after confirmation. Collaborators who submitted content must be disabled first, then use Delete identity details: the name, note and IP are cleared, all access is revoked and the collaborator leaves the list, while requests and attachments follow retention rules and the Collaboration requests list and request details show the submitter as Deleted collaborator. Neither deletion can be undone.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>First connection and troubleshooting</h3>
          <ul className="help-list">
            <li><strong>First connection and check</strong>. After starting the service, expand First connection and troubleshooting. Verify the local CA fingerprint independently before configuring device trust. Open <code>/check</code> on the collaborator’s device without an invitation. Stop on certificate warnings. <code>127.0.0.1</code> is for the local host only. Check service availability, LAN, port, firewall and DNS if the connection fails.</li>
            <li><strong>Certificate expiry and directory changes</strong>. Within 30 days of certificate expiry, a warning appears above the Collaboration tabs, below the iteration title and in the Collaboration settings dialog. Reissue a local service certificate from the Service tab or replace custom PEM files and restart sharing. After an interrupted directory change, restart OctoDay with the same preferences file. If sharing stays locked, retain both directories and the transfer record and restore a verified backup.</li>
          </ul>
        </section>

        <section className="help-subsection">
          <h3>Project history available to tasks</h3>
          <p className="help-text">When adding a project or using the edit button beside its name, select Off, Summaries only or Development records and save. New projects default to Development records. Older projects without a setting use Summaries only. Turning access off keeps existing history. Workspace file access is independent.</p>
          <p className="help-text">Ask a task to investigate failures, approvals or instruction changes across this project’s iterations and cite task IDs, attempts and event numbers. Summaries omit the full text. Development records lets local tasks retrieve content on demand. Historical provider API tasks still receive only summaries unless you select Allow provider APIs to read history content and save. Switching to another level clears this option. Sharing restrictions still apply, so records may be incomplete. Free text stays conservatively withheld whenever any source is restricted, but responses include allowlisted <code>restrictionReasons</code> codes (such as summary policy, authentication-required resources, provider exclusions or unselected stage sources) and an <code>errorCategory</code> failure class on errored attempts to pinpoint where things are stuck without echoing sensitive text. History may contain sensitive information. Data already sent cannot be recalled, and past approvals do not authorize new actions.</p>
          <h3>Project background and test command</h3>
          <p className="help-text">Select Edit project background on the project page. Save once to apply it automatically to new tasks in this project. All fields are optional. The agent explores the working directory for missing details.</p>
          <div className="help-table-wrap">
            <table className="help-table">
              <thead><tr><th scope="col">Field</th><th scope="col">What to enter</th></tr></thead>
              <tbody>
                <tr><td>Description</td><td>What the project does and who uses it.</td></tr>
                <tr><td>Scope</td><td>Business areas and modules covered, including explicit exclusions.</td></tr>
                <tr><td>Technology and conventions</td><td>Stack, directory entry points, coding and collaboration conventions.</td></tr>
                <tr><td>Constraints and boundaries</td><td>Compatibility, permissions, data and behavior to preserve.</td></tr>
                <tr><td>Acceptance and verification</td><td>Acceptance criteria, test methods and expected results.</td></tr>
              </tbody>
            </table>
          </div>
          <p className="help-text">Set a test command when registering a project. Template test stages and Run project tests use it. Leave a stage command blank to inherit it.</p>
        </section>
        <section className="help-subsection">
          <h3>Iterations and task ownership</h3>
          <ul className="help-list">
            <li>Opening Projects &amp; iterations from the main menu shows the project overview when several projects are unarchived. Projects sort by earliest unfinished deadline, with unscheduled projects last. Deadlines show days overdue, Today, Tomorrow or a date, using calendar overdue rules. A completed current iteration with no unfinished schedules shows Completed. These deadlines are separate from task status. Color and weight emphasize overdue items most, then today, tomorrow, explicit dates, completed and finally unscheduled items.</li>
            <li>Click the project name beside its icon or the current iteration name after the arrow to open details. Replace the default folder with an emoji or image (PNG, JPEG, WebP or SVG up to 1 MB) at registration or when editing. Archived projects retain the archive icon in the sidebar. Recent tasks follows Recent tasks to show under System → Preferences (1 to 30, default 5), excluding archived tasks and those in archived iterations. Each conversation appears once. Click its title for the latest round. Actions sit on the right or below on narrow screens. New task uses the default workspace and iteration. Open Pending for project actions awaiting attention.</li>
            <li>Open the active iteration at the top of project details. Both project and iteration details show recent tasks and pending actions in scope at the top. The directory path in project details is underlined, highlights in the theme color on hover and opens in the system file manager when clicked. Iteration details show schedule dates below the name, followed by a deadline hint such as Today or Tomorrow while unfinished. Background, resources, sharing and iteration management follow. Switch iterations across projects on the left. On narrow screens expand Switch project or iteration.</li>
            <li>With one unarchived project the menu opens it directly. With none, Register project takes priority. Links from tasks, plans and other pages open their target project or iteration directly.</li>
            <li>Iterations on the left lists open iterations by project, active first. Click any to open it.</li>
            <li>Scheduled iterations show start and end dates in details, using one date for a single day and the same format as the task overview. Without a schedule, the same row shows Schedule - as a placeholder. The deadline remains next to the title. Open Edit iteration to change dates.</li>
            <li>Maintain current requirements, designs, APIs and acceptance materials on the iteration page. Tasks created from its card inherit both project and iteration materials. The top actions include Back to project, New task and activation or restoration when applicable. The second group only shows archive, edit and delete icons. Pipeline stages can select their own resources.</li>
            <li>Each project can have one active iteration. Creating an iteration activates it automatically if none is active.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Add and classify resources</h3>
          <ul className="help-list">
            <li>Project resources and Iteration resources show counts beside their headings and start collapsed. Expand to see four columns of cards, fewer in narrower areas. Saving a new resource or opening one from task context expands the cards automatically.</li>
            <li>Click Add resource at the appropriate level and choose text, URL or local path. On wide screens enter content and notes on the left. Set key material, business module and relationships on the right. Use relative paths inside the project and absolute local paths outside it.</li>
            <li>URLs supply links by default. Enable reading at task start to extract page text during preparation. Long documents include excerpts and section links so agents can read sections through the index. When content reading is enabled with a linked account, all authentication methods use on-demand reads. Even for critical or manually selected resources, preflight and initial context skip the body. Once requested through the resource entry, text may enter model input and task history. Historical provider API task exclusions still apply.</li>
            <li>Original links include location parameters. Keep secrets out of URLs. If the network fails, a page denies access or text extraction fails, the task and on-demand details retain the link and explain why. Default prompts guide the executor to try authorized native tools or MCP services. On-demand links are only provided when details are requested. Excluded materials stay excluded.</li>
            <li>Local agents can read the task index and detail links in the terminal. On the computer running OctoDay, open a link in a browser tab to view JSON. If preview asks you to use the local workbench address, paste the complete URL into the browser address bar.</li>
            <li>Cards preview up to two lines. Click for full content in the editor, or read-only details for archived projects or iterations. Customize the type shown at the bottom. Hover over or focus the book icon beside the name to preview notes.</li>
          </ul>
          <div className="help-table-wrap">
            <table className="help-table">
              <thead><tr><th scope="col">Group</th><th scope="col">Type</th><th scope="col">Suggested contents</th></tr></thead>
              <tbody>
                <tr><td rowSpan={4}>Requirements and design</td><td>Requirements</td><td>Goals, business rules and scope.</td></tr>
                <tr><td>Design</td><td>Page mockups, interactions and responsive behavior.</td></tr>
                <tr><td>Template</td><td>Reusable page, component or code scaffolding.</td></tr>
                <tr><td>Reference</td><td>Examples, previous implementations or related notes for comparison.</td></tr>
                <tr><td rowSpan={3}>Development and integration</td><td>API</td><td>Contracts, calls and sample data.</td></tr>
                <tr><td>Development conventions</td><td>Technical constraints, project conventions and compatibility.</td></tr>
                <tr><td>Standards</td><td>Required coding, design or collaboration practices.</td></tr>
                <tr><td rowSpan={3}>Verification and delivery</td><td>Tests</td><td>Reproduction steps, test cases or data.</td></tr>
                <tr><td>Acceptance</td><td>Delivery criteria and verification results.</td></tr>
                <tr><td>Release and delivery</td><td>Release process, deliverables and rollback instructions.</td></tr>
                <tr><td>Other</td><td>Other</td><td>Use when no type fits, or create a custom type.</td></tr>
              </tbody>
            </table>
          </div>
        </section>
        <section className="help-subsection">
          <h3>Choose local files or folders</h3>
          <p className="help-text">Use Downloads or Desktop to open those directories and the shortcut bar to filter the current list by name. Show hidden items is on by default. Clear it to hide names beginning with <code>.</code>. Drop a file or full path onto the list below the address bar to locate it. If the browser omits the original path, the picker searches by name and size in the current directory, project, Desktop, Downloads and their subdirectories. Select a candidate and confirm at the bottom. Search checks up to 800 directories, skips Git metadata, dependencies and directory links, and checks only the top level of drive roots. For other locations, open the containing folder and drop again or paste the full path into the address bar and click Go.</p>
        </section>
        <section className="help-subsection">
          <h3>Project and iteration agent guidance</h3>
          <ul className="help-list">
            <li>Each project and iteration has an agent guidance card. Click Add guidance and enter up to 16,000 characters of Markdown, or choose Reference workspace file and Select file. References store workspace-relative paths. Local agents read the current file in the task workspace.</li>
            <li>New files are initially available only to local workbench executors. Once shared, shared workspace MCP supplies relative paths; historical provider API tasks read them through authorized material tools. If the file is missing in this worktree, the task warns you and uses resources at the same level again.</li>
            <li>Guidance plus resources uses both at that level. Prioritize guidance makes other resources at that level available on demand. Project background, iteration description and test command still pass through.</li>
            <li>Expand Resource sources and applicable stages on an iteration page or in Task context to review inherited project and local iteration resources in one grouped table; open the matching project or iteration resources from the right side of each group row. Prioritizing iteration guidance affects only iteration resources. Inherited resources follow project settings.</li>
            <li>To check original materials, include the resource explicitly in the materials scope when creating or editing a task, or select it for a pipeline stage. Clear the guidance text or file path and save to remove guidance.</li>
            <li>Review guidance and stage materials in Task context. Custom stage prompts are sent as saved. Associated guidance remains available through the index.</li>
            <li>Disable provider API and shared workspace access to keep guidance local. Historical provider API tasks also check transmission limits on resources at that level. If preferred guidance is restricted, normal selection applies to permitted resources.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Activation, archiving and deletion</h3>
          <ul className="help-list">
            <li><strong>Activate an iteration</strong>. Click Activate iteration in iteration details to make it the default for workspaces and new tasks.</li>
            <li><strong>View all iterations</strong>. Iteration management below project details counts all iterations, including archived ones. Open iterations appear directly, active first. Expand Archived iterations for archived entries. Hover over Archived to distinguish independent archives from those inherited from the project. Click any iteration for details. Archiving a project puts every iteration in this group.</li>
            <li><strong>Archive an iteration</strong>. Wait for execution to finish or stop it, then click Archive iteration in details. This deactivates the iteration and marks tasks as archived with it. Resources and history remain visible. Restore from Iteration management → Archived iterations and activate as needed. Independently archived tasks stay archived.</li>
            <li><strong>Archive a project</strong>. After all execution finishes or stops, click Archive project in details. The project becomes read-only. Direct tasks, iterations and their tasks are archived with it. Expand Archived projects on the left, open the project and click Restore project to restore only records affected by project archiving. Independently archived tasks and iterations stay archived. Authorized history remains readable over MCP.</li>
            <li><strong>Delete a project</strong>. Only archived projects qualify. Open details from Archived projects on the left, click Delete project, check the scope, continue, type the full project name and confirm permanent deletion. This removes iterations, resources, tasks, logs, attachments, schedules, experience and sharing settings. The project directory and local files remain.</li>
            <li><strong>Delete an iteration</strong>. This removes its resources.</li>
          </ul>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-collaboration" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Users size={20} /></div>
        <div><h2>Iteration collaboration</h2><p>Let LAN collaborators submit requests through a separate HTTPS page; owners review them, convert them to tasks and deliver results.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Iteration collaboration</h3>
          <p className="help-text">Iteration collaboration combines a local collaboration service with per-iteration sharing. Collaborators submit requests through a separate HTTPS page, and the owner reviews them, converts them to tasks and delivers results.</p>
          <ul className="help-list">
            <li><strong>Collaboration page</strong>. System → Collaboration has Service, Storage and Collaborators tabs, and the current tab is kept after refreshing.</li>
            <li><strong>Start the collaboration service</strong>. In the Service tab, choose a private address and port, then turn on the Collaboration service switch at the right of the panel heading. The switch shows Running or Off; click it again to stop the service. Use a dedicated DNS name pointing to that address. The service is off by default and stays off after a restart unless you check "Start automatically on restart", which restores the listener and already shared iterations using the saved address, port and hostname when OctoDay restarts. Stopping manually keeps that option checked; switching, migrating or restoring the data directory still requires starting manually. If auto-start fails, OctoDay stays available and shows the reason below the switch.</li>
            <li><strong>Collaboration iterations</strong>. The Collaboration iterations list below shows iterations that are shared or have pending requests, with the project, sharing state and pending count. Click Handle on an iteration with pending requests to open it on the Collaboration requests tab; otherwise the Collaboration settings dialog opens. Attachment usage beside the list heading links to the Storage tab.</li>
            <li><strong>Certificate trust</strong>. Download the public CA certificate locally and verify its fingerprint independently before trusting it on a collaborator device. Never bypass certificate warnings.</li>
          </ul>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-sharing" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Network size={20} /></div>
        <div><h2>Shared context</h2><p>Let external GUIs read workspace materials and resume related tasks over MCP.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Connect an external GUI</h3>
          <ol className="help-steps">
            <li><div><strong>Register a project and keep OctoDay running</strong><p>Automatic Cursor and Claude Code setup is off by default. Enable it at registration or in Shared context. OctoDay discovers worktrees without writing project files. Connection keys stay local. Existing projects retain current settings.</p></div></li>
            <li><div><strong>Install user MCP and hooks</strong><p>Install once in Shared context to merge Cursor and Claude Code user settings. Rechecking only reads settings. Disabling affects this project alone. Existing project files remain untouched. Remove old OctoDay entries after verifying the new connection. Open Cursor roots separately and start Claude Code in the target directory.</p></div></li>
            <li><div><strong>Open the workspace and enable the connection</strong><p>Open the same directory in your GUI. Follow first-use instructions to trust the workspace or enable OctoDay. Session hooks read the background brief and resource index.</p></div></li>
          </ol>
          <p className="help-text">For other local MCP clients generate an MCP configuration in Shared context, merge it into user-level client settings and enable as prompted. Provided project instructions can guide agents to read latest materials on new tasks.</p>
        </section>
        <section className="help-subsection">
          <h3>Connect Codex manually</h3>
          <p className="help-text">Register MCP manually in Codex. Opening a workspace does not automatically load OctoDay briefs yet. The built-in Codex executor dispatches tasks. External Codex requires separate shared material configuration.</p>
          <ol className="help-steps">
            <li><div><strong>Generate a workspace connection</strong><p>Select workspace and shared iteration in Project → Shared context, then generate MCP configuration. Copy the full generated <code>url</code> and <code>Authorization</code> header value.</p></div></li>
            <li><div><strong>Configure Codex</strong><p>Add a Streamable HTTP service to local <code>~/.codex/config.toml</code> and replace both example placeholders. Use distinct service names for separate projects.</p></div></li>
          </ol>
          <pre className="console"><code>{`[mcp_servers.octoday]
url = "Replace with the complete generated URL"
http_headers = { Authorization = "Replace with the full Bearer header value" }`}</code></pre>
          <p className="help-text">Trusted projects may also use project-level <code>.codex/config.toml</code>. In project configuration replace <code>http_headers</code> with <code>bearer_token_env_var</code> and supply a local environment variable name readable by Codex. Store only the key without the <code>Bearer</code> prefix.</p>
          <p className="help-text">Reopen the corresponding workspace in Codex and check <code>/mcp</code> in the session. Once connected, ask Codex to read project, iteration and resources in this workspace or find and continue OctoDay tasks.{' '}<ExternalLink href="https://learn.chatgpt.com/docs/extend/mcp?surface=cli#connect-codex-to-an-mcp-server">Codex MCP configuration documentation</ExternalLink></p>
          <p className="help-text">MCP task lists and details distinguish execution status from delivery summaries, including pending manual checks, stages needing review and workbench links. Results stay within the shared workspace and iteration. Recheck fixes in the workbench after execution.</p>
        </section>
        <section className="help-subsection">
          <h3>Connection status and call records</h3>
          <p className="help-text">In Shared context review local diagnostics and choose Check connection to verify the directory, sharing binding, iteration, automatic setup, manual credential, tools and context read separately. Local checks do not prove that an external client connected; the UI keeps External client not verified separate. An archived or missing selected iteration reports an issue instead of widening the shared scope.</p>
          <p className="help-text">Open Instructions & Skills → MCP to view Usage and Call log: call counts, active projects, success rate, tools and actual return types (content, index, reference, restricted, no matches and partial). Filter by project, workspace, tool, outcome, connection, call type and date. Recording is on by default with 30-day retention; pause new records or clear records with a separate confirmation. Keys, authorization headers, search terms, bodies and raw errors are never stored.</p>
        </section>
        <section className="help-subsection">
          <h3>Choose a shared iteration per workspace</h3>
          <p className="help-text">In Shared context select workspace and shared iteration and save workspace settings. New tasks from the OctoDay project page also use this workspace.</p>
          <div className="help-table-wrap">
            <table className="help-table help-table--sharing">
              <thead><tr><th scope="col">Shared iteration setting</th><th scope="col">GUI access</th></tr></thead>
              <tbody>
                <tr><td>Automatically follow active iteration</td><td>Project and active iteration materials. Without an active iteration only project materials are available.</td></tr>
                <tr><td>Specific iteration</td><td>Project and selected iteration materials. If that iteration is archived or unavailable, only project materials remain and the owner is prompted to choose another association.</td></tr>
                <tr><td>Project only</td><td>Project background and common resources.</td></tr>
              </tbody>
            </table>
          </div>
          <p className="help-text">Associate each worktree independently. Switching Git branches within a directory retains the association. For parallel signup page and API work, open two worktrees with different iterations.</p>
        </section>
        <section className="help-subsection">
          <h3>How resources are read</h3>
          <p className="help-text">Workspace context returns shareable project and iteration guidance and flags default on-demand resources. MCP excludes preferred guidance when sensitive resources exist at the same level. The index includes name, category, source and ID. Use IDs to distinguish identical names.</p>
          <div className="help-table-wrap">
            <table className="help-table help-table--sharing">
              <thead><tr><th scope="col">Resource</th><th scope="col">On-demand response</th></tr></thead>
              <tbody>
                <tr><td>Text</td><td>Full text and parsing instructions.</td></tr>
                <tr><td>URL</td><td>Normally the original link. With reading at task start enabled and no linked account, MCP can retrieve online text. Continue long documents using returned page numbers.</td></tr>
                <tr><td>URL with account</td><td>Original link and access hints. Open with an account authorized in the target client.</td></tr>
                <tr><td>File or folder</td><td>Relative path inside the project and absolute local path outside. The GUI reads with its own workspace permissions.</td></tr>
                <tr><td>Excluded sensitive resource</td><td>Index information only. Choose this when editing a resource.</td></tr>
              </tbody>
            </table>
          </div>
        </section>
        <section className="help-subsection">
          <h3>Which materials follow you between tools</h3>
          <ul className="help-list">
            <li>After background or resource edits in OctoDay, the GUI’s next MCP call gets the latest version. Opening the same worktree also exposes code saved by either side.</li>
            <li>Existing GUI sessions retain previously read content. After switching iterations ask the agent to reread workspace context or open a fresh session for the current brief.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Continue OctoDay tasks in another GUI</h3>
          <ul className="help-list">
            <li>Ask the GUI to continue the OctoDay signup page task. The agent searches unarchived tasks within the current workspace and shared iteration via MCP, grouping rounds of the same task. It reads a single match directly or asks you to choose among several.</li>
            <li>Project-only sharing finds only tasks without iterations in the current workspace. For missing tasks check the GUI worktree and shared iteration against the task.</li>
            <li>Agents read goals, latest saved stage results, handoff summaries, file changes and verification on demand. Suggested next steps follow execution status and delivery evidence, such as replying in OctoDay or releasing a stage. Completed tasks show results. Long text is truncated. Open details for full text and goal attachments. Read full resources through the index.</li>
            <li>To share or retain a snapshot, open Task execution → More actions → Export handoff in details. Copy or download Markdown.</li>
            <li>After project archiving MCP retains access to its workspace materials and tasks. OctoDay stops accepting new tasks for it.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Troubleshoot sharing</h3>
          <div className="help-faq">
            <details><DisclosureSummary>OctoDay tools missing in the GUI</DisclosureSummary><p>Check the local service and confirm the GUI opened the registered directory or linked worktree. Review Shared context status and recheck if needed. For invalid formats or duplicate connections, inspect the configuration before reopening and enabling as prompted.</p></details>
            <details><DisclosureSummary>Only project resources appear or the iteration differs</DisclosureSummary><p>Check workspace and shared iteration and confirm availability. In automatic mode activate the iteration from details. For restoration expand Archived iterations on the project page or Archived projects on the left.</p></details>
            <details><DisclosureSummary>Stop external client access</DisclosureSummary><p>Disable automatic setup in Shared context to stop supplying materials through automatic connections. Revoke manual MCP connections too if you generated manual configuration.</p></details>
          </div>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-tasks" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><ListTodo size={20} /></div>
        <div><h2>Create a task</h2><p>Enter the goal, choose materials and run immediately or save for later.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Restore an unsubmitted draft</h3>
          <p className="help-text">Drafts sort by latest save. The left side shows save time above a name and goal preview, or just the goal for unnamed drafts. Use the curved arrow on the right to restore or the trash icon to delete. Older drafts without timestamps show Unknown save time.</p>
          <p className="help-text">New task and Edit task autosave substantive changes to the name or goal, retaining additional information, acceptance checklist and execution settings. Changes to those extras alone create no draft. Clearing both name and goal or reverting both to their opening values removes this draft. Continue and Resume interrupted task retain only goal text. After closing or refreshing, reopen with the same data directory, project, task scope, workspace and source task. Choose Restore draft or Delete draft. Restored text follows any new goal you entered. Review execution settings, reattach new images and reconfirm screenshot sharing or write access. Successful submission or manual saving clears the draft.</p>
          <p className="help-text">Drafts create no pending task and are excluded from database backups. Clearing browser site data removes them permanently. Delete sensitive drafts promptly in shared browsers.</p>
        </section>
        <section className="help-subsection">
          <h3>Goal, scope and acceptance criteria</h3>
          <ul className="help-list">
            <li><strong>Task scope</strong>. Tasks created on a project page default to the workspace’s shared iteration setting. Switch between the named iteration and Project for project-level context. Tasks created on an iteration page belong to it.</li>
            <li><strong>Task name (optional)</strong>. Used in history and details. Leave blank to derive a short name from the first goal line, skipping web links. After saving for later, rename it in Edit task.</li>
            <li><strong>Schedule (optional)</strong>. When creating or editing a pending task directly under a project, enter start and delivery dates. Choosing a delivery shortcut fills an empty start date with today. When entering dates manually, an empty start defaults to delivery. Delivery cannot precede the start. Clear delivery to remove the schedule. Iteration tasks follow iteration schedules. Retries and continuations inherit the original schedule.</li>
            <li><strong>Manage schedules in Task overview</strong>. For a direct project task, the schedule appears at the top of the Delivery and review card. Click Schedule task at the right of that row if none exists, or the pencil icon (Edit schedule) to change it. Iteration tasks show the iteration’s dates and status in the same format, or the inherited iteration status when the iteration has no schedule. Both dates can be backdated, even after execution starts or ends. Changes from continuations update the original task and calendar. Schedules for archived projects or tasks are read-only here.</li>
            <li><strong>Remove a task schedule</strong>. In Edit schedule click Remove schedule and confirm. This clears dates, notes and delay reasons and removes the linked calendar plan. Task status, execution and acceptance records remain. You can schedule again later.</li>
            <li><strong>Task goal</strong>. Enter text or paste text and images in the bordered input. Use Backspace or Delete to remove images, or click to preview. Type <code>/</code> for commands from Instructions &amp; skills. Hover over a selected command to preview its expansion. Creation, editing, continuation and message input all support <code>/</code> commands. With prompt optimization enabled, click Optimize goal on the right of the goal label to request a revision. Expand Compare changes to check removed and added text. Editing the suggestion updates the comparison. Applying it replaces the goal.</li>
            <li><strong>Inherited summary and source editing</strong>. A fixed line below the goal shows the project, iteration, inherited background, project and iteration resources, resource guides and known issues needing review. Expanding lists issues first, then the resource scope table and material preview; typing a goal triggers no automatic retrieval or preview. Issue resources offer Review source and other resources Edit source. Empty projects offer Add project resource or Add iteration resource. Editing opens above the task dialog without clearing drafts; saving refreshes the scope and restores focus. Sources in archived projects or iterations stay read-only.</li>
            <li><strong>Fill only what is needed</strong>. Entering only the task goal is enough to create a task; the workbench automatically uses valid current project, iteration and applicable knowledge, so existing background need not be pasted again. A concise status below the goal shows readiness; only actionable blocking issues must be resolved, and non-blocking notices never prevent starting. Expand to review details, sources, applicability and exclusion reasons. Manual additions, selected materials, acceptance items and execution settings are not overwritten by refreshes. Saved tasks use the latest valid context when started, while analysis keeps the saved prompt snapshot. Management and API authorization scope stays unchanged, and authorized materials that were not preloaded remain on demand.</li>
            <li>Generated agent prompts begin with the manually supplied task name, continue with applicable guidance, background and stage requirements, and end with the full goal.</li>
            <li><strong>Task type</strong>. Leave blank for the agent to infer from context and goal, or enter a custom type. Default guidance asks the agent to preserve the workspace for analysis or advice, wait when asked to confirm a plan first, and implement within granted permissions when explicitly asked.</li>
            <li>Default guidance asks agents to inspect and protect existing changes and report actual checks, outstanding verification and reasons against the goal. A successful build alone cannot establish interaction or visual acceptance. Guidance leaves executor permissions unchanged. Choose read-only mode to restrict writes.</li>
            <li>Image goals include image task instructions. Even without text, default new sessions include general and type-specific guidance. If images and materials leave analysis versus modification unclear, the agent is asked to confirm intent first.</li>
            <li><strong>Additional information (optional)</strong>. Scope, requirements, constraints, references and expected output apply only to this task. While collapsed, the label shows how many fields have content.</li>
            <li><strong>Goal acceptance (optional)</strong>. Manual by default. Choose Verify file changes for workbench checks or Run project tests to run the configured project command.</li>
            <li>In New task, open Preflight checks for suggestions about read-only mode, automatic tests, history and checklist references. Choose View setting to locate the control. Text-based hints may be inaccurate. They never change settings or block launch. For example, Use “API guide” checks the named resource against stage scope and API exclusions. On-demand access remains available. See task records for actual reads.</li>
            <li><strong>Acceptance checklist (optional)</strong>. Add verifiable requirements when creating or editing a pending task. After entering a goal, expand Acceptance checklist → Acceptance draft. Source passages and suggested checks are separate. Adopt individual items or check several and choose Add selected, then edit. Only accepted items are submitted. Link evidence selects one project or iteration resource per item. Eligible evidence gets priority in the text budget without extending stage scope or permissions. Targeted continuations retain the item and evidence. Agents receive the checklist with the goal. Record actual results after execution in Task overview → Item acceptance for this round. While collapsed, the label counts only filled checklist items.</li>
            <li><strong>Execution settings (optional)</strong>. The current executor choice always appears after the label: an explicitly selected executor shows its engine mark in primary blue (hover the mark to read its name), while automatic selection shows Choose automatically. It remains visible while collapsed; expand to change it. Specify executor, permission mode and pipeline template or inherit preferences and engine settings.</li>
          </ul>
          <div className="help-table-wrap">
            <table className="help-table">
              <thead><tr><th scope="col">Task type</th><th scope="col">When to use it</th></tr></thead>
              <tbody>
                <tr><td>Requirements</td><td>Organize goals, scope and acceptance criteria without code changes.</td></tr>
                <tr><td>Feasibility and exploration</td><td>Verify constraints, compare costs, dependencies and risks, then recommend an approach, feasibility conclusion and next checks. Direct creation defaults to Ask · Read-only. Use a pipeline with a development stage for prototypes requiring writes.</td></tr>
                <tr><td>Feature development</td><td>Implement a page or business feature.</td></tr>
                <tr><td>Business change</td><td>Change existing rules, conditions or processes, such as changing daily rewards to weekly. Choose New task → Task type → Planning and implementation. Describe old and new rules and unaffected cases. Default guidance covers related entry points, historical data and effective boundaries.</td></tr>
                <tr><td>Design implementation</td><td>Build or correct UI against designs.</td></tr>
                <tr><td>API integration</td><td>Connect APIs and check data and interaction states.</td></tr>
                <tr><td>Porting</td><td>Adapt functionality from a reference project.</td></tr>
                <tr><td>Bug fix</td><td>Locate and fix an existing problem.</td></tr>
                <tr><td>Refactoring and optimization</td><td>Improve structure, performance or maintainability.</td></tr>
                <tr><td>Testing and acceptance</td><td>Verify acceptance criteria and record results.</td></tr>
              </tbody>
            </table>
          </div>
        </section>
        <section className="help-subsection">
          <h3>Save, check and start</h3>
          <ul className="help-list">
            <li>Start task queues immediately. Save registers a pending task to start later from details. Pending tasks appear first in history.</li>
            <li>Only saved, unstarted tasks support editing goals, types and additional information. Once execution has run, the executor and pipeline template are locked.</li>
            <li>In a new independent task, expand Reference a past task. Search this project, select a finished task and evidence categories, optionally specify a passage, then add the reference. Remove it there or edit References under additional information. Drafts and saved tasks keep the ID and request, not the original output. No session is inherited. Disabled project history hides the picker. Summary access limits available categories. Actual lookup depends on current permissions, source availability and the executor. In the manual context preview, filter by expected handling and expand an item for its reason.</li>
            <li>Click Delete task in details and confirm to permanently delete an unstarted task without archiving. Once execution has been initiated, finish it, archive and then delete the conversation in history.</li>
            <li>Read-only tasks can run concurrently without reserving a directory. Compatible executors take priority. Execution settings retains its expanded state. The collapsed view shows the current executor mark. Expand to change it. For a manually selected local engine without a confirmed sandbox, OctoDay requests read-only mode but writes may still conflict with concurrent tasks. Read-only tasks deny extra permissions, support saving for later, skip pipelines and automatic acceptance, and skip automatic online resource reads. Concurrent analysis may see unfinished changes.</li>
            <li>Strong isolation requires OS-level process isolation. No executor currently provides it, so marked tasks are blocked at start with a clear error; save as pending or clear the mark to continue. Task entry points keep a persistent notice that other local processes under the same OS account are not bound by task permissions, approvals, read-only mode or the strong isolation mark.</li>
            <li>OctoDay appends read-only boundaries to initial execution, read-only continuations and additional messages. Executors are asked to analyze only, avoid modifying files, databases or external systems directly or through tools or subagents, and leave concurrent tasks alone. Only the custom prompt body is editable. For actual changes enable workspace writes under Continue. Prompts alone cannot guarantee read-only execution.</li>
            <li>Regular tasks queue by default for identical or nested working directories. Separate directories can run concurrently. Task type does not determine directory reservation.</li>
            <li>Click Run now in details or history, review conflicts and confirm parallel execution. Concurrent writes may overwrite files and affect test results and change attribution. A changed conflict list requires confirmation again. Permission applies once. Retries queue again and later regular tasks wait for all conflicts to release the directory.</li>
            <li>Local executors without guaranteed read-only access also record workspace differences. When several tasks can write to overlapping directories, both sets of changes require attribution review. Verify file changes cannot pass automatically on this evidence. Pipelines await manual release. Review File changes or retry after other tasks finish. Strictly read-only tasks leave other acceptance checks unaffected.</li>
            <li>Starting a task loads the latest project, iteration and resource settings while keeping manually saved stage prompts. When materials change after saving, task details and the pending task edit dialog list additions, removals, explicit replacements and scope changes. Online or file content not stored in the snapshot appears as unknown, and removed or currently unavailable sources omit names and text. Comparison only reads existing records, never fetches pages or rewrites the saved snapshot, and stops refreshing when the dialog closes.</li>
            <li>Start task first checks the working directory, stage executors and required test configuration. Blockers prevent queuing. Follow the reason and settings link shown. The current form or saved task remains available.</li>
            <li>Expand Preflight and check the current configuration to review materials early. See stage modes, permissions and acceptance settings. Checks cover applicable guidance and up to four local or online resources with text retrieval enabled for online reads. Online previews run only during manual checks.</li>
            <li>If at least two similar task chains failed first acceptance for the same clear reason, checks show up to two suggestions. Matching uses task type or the first 4,000 goal characters when unspecified. Suggestions leave executors, goals and tests unchanged.</li>
          </ul>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-context" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><FileText size={20} /></div>
        <div><h2>Task context and materials</h2><p>Organize resources and facts, preview materials for a task and review the context actually sent.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Organize and check resources</h3>
          <p className="help-text">Expand business modules and links in the project or iteration resource editor. Enter a module and comma-separated tags, then select related resources below. The collapsed header retains the module and link count. Project resources can link within the project and iterations can also link within themselves. Same-module candidates appear first. Modules, tags and one level of direct links influence ordering without expanding stage selection or authorization.</p>
          <p className="help-text">Expand resource checks to find duplicates by content or address, missing categories, broken links, conflicting facts, similar names and invalid key materials by resource name. Iteration checks include project resources. Usage covers tracked attempts in the latest 100 completed unarchived records. New materials may lack records. Checks leave resources unchanged. In unarchived projects and iterations, check individual paths or preview online text. Preview is available only for pages with retrieval enabled and accesses the page with the configured account when clicked.</p>
        </section>
        <section className="help-subsection">
          <h3>Requirement facts and key materials</h3>
          <p className="help-text">When adding or editing project or iteration text, set requirement fact status to tell the agent whether a requirement is settled. Change it anytime.</p>
          <ul className="help-list">
            <li><strong>Ordinary resource (default)</strong> {factDescriptions.ordinary}</li>
            {factStatuses.map(status => <li key={status}><strong>{factLabels[status]}</strong>　{factDescriptions[status]}</li>)}
          </ul>
          <p className="help-text">For example, payment timeout changes from 30 to 15 minutes. Put the new requirement in the body and record source, date and applicable scenarios under evidence and scope. Give both facts the identifier payment.timeout to group them. With both identifiers blank, comparison requires matching module and name.</p>
          <p className="help-text">If 15 minutes is final, mark it confirmed and select the old 30-minute rule under explicit replacements. A stage authorized to use both directly applies 15 minutes and keeps 30 for reference. Other stages and iterations follow their settings. Mark the old resource superseded to retire it for every task.</p>
          <p className="help-text">Tasks compare requirements directly available to the current stage. Multiple active versions with different text prompt review without automatic selection. Superseded or expired material remains available on demand.</p>
          <p className="help-text">When a session resumes, user decisions, constraints and history relevant to the current goal take priority. Retries emphasize the latest failure. Requests for issue IDs prioritize relevant lists. Tips for unrelated scenarios may be skipped. Default local tasks leave unrelated ordinary materials in the index. When needed, check explicit selections and relevant entries first, then fetch details and further pages until evidence is sufficient. Known entries can be read directly. Recommendations do not change access to other authorized materials.</p>
          <p className="help-text">Key materials receive priority when explicitly selected or relevant to the current goal. Unmatched protected resources remain available on demand without a missing-read warning. Permissions stay unchanged. After execution check Task context → Material reads by stage and attempt for text, path or directory, page and failure counts per detail request. The fold heading warns when key materials lack recorded text reads. A detail request proves neither complete reading nor user acceptance. Direct workspace reads cannot be counted.</p>
          <p className="help-text">After a successful attempt, the execution bar shows “Check key materials” if a key material failed to load or an on-demand key material was never requested. Compare the deliverable with the execution log. Reads through other tools may go unrecorded. This reminder leaves execution and verification results unchanged.</p>
          <p className="help-text">Review evidence and delivery in Task overview → Item acceptance for this round. Record acceptance to link changed files or tests. For failed items specify a reason. New requirements produce no corrective experience. For other explicit reasons write one or, where supported, generate an editable draft from the reason. Saving puts it in pending confirmation in memory, deduplicated by scope and body. Memory and the review item show the corrective experience status and a View saved entry link. Entries from other task chains keep their original source and never claim to come from this save. Leave blank to save acceptance alone. A later pass retains previous reasons and existing candidates. After submitting acceptance, organize further through existing entry points such as Remember this beside the original message without resubmitting acceptance.</p>
          <p className="help-text">Expand task quality in project or iteration details for manual acceptance, retries, key reads and tests across the latest 100 completed unarchived records. Historical replay infers type from the first 4,000 goal characters, measures coverage and compares inferable results with specified built-in types. Offline replay compares old and current rules. Gains and losses in agreement include every specified built-in goal, even inconclusive ones. Material comparison ranks by historical names alone and counts resources returning text that reached the top five. Only automatically composed attempts with over five candidates qualify, deduplicated per attempt. Replay reads no bodies, calls no model and reruns no tasks. Type agreement and reads cannot establish delivery accuracy. Preparation spans stage start to first submission. Refresh statistics to update. Empty metrics are grouped. Expand notes at the bottom for scope. First acceptance counts original items with explicit first outcomes since recording began, excluding new requirements. Continuations count separately.</p>
          <p className="help-text">Expand strategy results and rollback for trends. Samples use original creation time to group up to ten recent and ten preceding independent chains with first acceptance records. Within each group the second and subsequent chains sharing task type and explicit failure reason count as repeats, at most once per chain. New requirements are excluded from failures and other reasons from repeat detection.</p>
          <p className="help-text">Group by configuration to compare first acceptance and retries by ranking strategy, executor and model, or main prompt version. Each row shows the configuration above type and statistics. Mixed or missing configurations are excluded for that dimension. Click a changed classification for its original record. Difficulty, sample size and visibility affect results. Avoid ranking models on these figures alone.</p>
          <p className="help-text">Learned ranking is the default. For new local sessions with a clear type and over five comparable materials, OctoDay records the top five from baseline and learned ranking in the same run. Later comparisons count hits against actual text reads. Older records lacking either ranking stay unchanged. Later experience never rewrites past rankings.</p>
          <p className="help-text">Confirm reverting to baseline ranking to pause priority adjustments from historical reads, acceptance and repeat failures across the project and its iterations starting with the next local prompt assembly. Current matching rules, experience conditions, manual feedback, permissions and history remain. Restore learned ranking to resume. Automatic summaries continue and model and prompt versions stay unchanged.</p>
          <p className="help-text">Expand learning results for first failures, targeted continuations and current passes by reason. Rechecks follow continuations of the same item within scope. Direct changes to passed also count. Experience versions count separately, once per task per version. Several experiences may share outcomes, so individual effects cannot be inferred.</p>
          <p className="help-text">Resource usage counts independent chains. A read means details returned text. A missed check means a linked original item failed first acceptance for missing key material review. Among directly permitted resources, local tasks slightly favor those read or missed by several independent similar chains. Online access stays unchanged. Missing read history carries no penalty.</p>
        </section>
        <section className="help-subsection">
          <h3>Preview materials before execution</h3>
          <p className="help-text">Expand actual results for evidence delivery and counts, experience feedback and failure reasons. Strategy V2 recorded intent early. V3 added acceptance evidence and experience conditions. Retry and first acceptance comparisons use execution-time versions and exclude targeted item continuations and missing or mixed versions. First acceptance also excludes new requirements. Task differences make these observations indicative only.</p>
          <p className="help-text">Expand the source index in text editing for sections, rules, APIs, states, acceptance and open questions. Expand directly used text in previews for matching passages. Online text is parsed after authorized retrieval. Line numbers refer to parsed text. Local files retain path links without automatic directory scans.</p>
          <p className="help-text">Parsing is reused by content in local memory and repeated on changes. After the first read, ETag-enabled pages can confirm versions with the source. Failed reads never substitute stale text. Reread page one to recheck. Consecutive pages briefly reuse the same version.</p>
          <p className="help-text">In Task overview → Current branch status and decisions, review recent requests, constraints, checks and open issues grouped by task newest first, with related files on separate lines. Open the source via View task on the right. Local continuations use compact records of the latest 16 tasks sharing project, iteration and directory. Branches include only history through the fork round. Provider APIs, desktop exports and handwritten prompts exclude these notes.</p>
          <p className="help-text">Enter the goal in New task, expand material preview, select an agent execution or analysis stage and preview it. Check executor, sources, excerpts and usage. Expand the expected prompt to inspect assembly. Preview again after changing goal or settings.</p>
          <p className="help-text">Automatic detection uses goal keywords locally and flags boundaries for confirmation. Review results in task understanding. Combined requests show primary and secondary directions and recognize common negations and requests for confirmation first. Manual type wins. When resuming locally, short follow-ups may use up to eight rounds of goals sharing project, iteration and directory, stopping at forks or handoffs. Inference only assists selection. Type settings, permissions and acceptance stay unchanged. Manual stage text retains priority.</p>
          <p className="help-text">Manual additions, stage selections and key resources take priority. Standard full prompts share 8,000 resource characters. Priority materials receive 40% first, with a 3,200-character cap per item. Relevance allocates the remainder. Matching uses goal phrases, common aliases, stage, category and directly permitted text, favoring relevant passages in long documents. On-demand items match only by name and category and require opening. Default all-resource stages with text goals screen online materials first, retaining key, manually added and directly linked readable pages. With over four other prefetchable pages, keep the top four and remaining matches. Other pages move to on-demand access. Explicit template selections skip screening. Expand materials for reasons. Automatic local tasks can also match experience by inferred type.</p>
          <p className="help-text">Resumed sessions receive the current index and changes based on configuration, text or file metadata. On-demand pages stay unfetched. Verify originals when versions are unknown. Directory timestamps may miss child changes. Unchanged experience carries over.</p>
          <p className="help-text">Preview creates no task, calls no model and retrieves no online text. Local agents can use matching project experience. Unreadable items appear separately. Estimates use roughly one token per three expected stage prompt characters, excluding images, system instructions, runtime reads and actual prior stage outputs. Estimates are unsuitable for billing.</p>
        </section>
        <section className="help-subsection">
          <h3>Task context and material details</h3>
          <ul className="help-list">
            <li>Before starting, review the current stage prompt and expected materials in Task context. Preview links online materials. Configured retrieval occurs at runtime. Custom text replaces automatic assembly. Restore automatic generation to revert. Checklists and applicable stage outcomes still follow.</li>
            <li>After execution, open submitted materials for the selected stage and attempt to see what the agent received at the start and how. Subsequent reads are tracked separately. Differences appear first with original expectations below each. Expand matching materials for the remainder. Use the open icon beside a material name to inspect authorized details. Prompt sent to agent starts collapsed; expand it to inspect saved text for the current or older attempts.
              <ul className="help-list">
                <li>“{promptContextLabels.included}” means the prompt included the full text. “{promptContextLabels.excerpt}” indicates an excerpt.</li>
                <li>“{promptContextLabels.reference}” means the prompt linked the material. “{promptContextLabels['on-demand']}” means the agent can consult available indexes or tools as needed.</li>
                <li>“{promptContextLabels.inherited}” means the original session continues with existing materials, without resending them.</li>
                <li>“{promptContextLabels.excluded}” indicates exclusion by stage scope or permissions. “{promptContextLabels.unavailable}” means OctoDay could not retrieve text.</li>
                <li>“{promptContextLabels.omitted}” means the material was omitted from automatic assembly. “{promptContextLabels.removed}” means the prompt warned that previously available material was removed or became unavailable.</li>
                <li>“{promptContextLabels.pending}” in preview requires runtime confirmation, such as whether a previous stage result will accompany the prompt.</li>
              </ul>
            </li>
          </ul>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-execution" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><PlayCircle size={20} /></div>
        <div><h2>Execution and acceptance</h2><p>Track progress, handle pending items and verify what agents received and delivered.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Execution status and next steps</h3>
          <p className="help-text">The top of task details and execution rounds use the same status labels as latest execution in history. After execution, review delivery and acceptance in Task overview.</p>
          <div className="help-table-wrap">
            <table className="help-table">
              <thead><tr><th scope="col">Status</th><th scope="col">Meaning</th><th scope="col">What to do</th></tr></thead>
              <tbody>
                <tr><td>Not started</td><td>Saved without an execution request.</td><td>Start, keep editing or delete permanently.</td></tr>
                <tr><td>Queued</td><td>Waiting for an overlapping regular task to finish cleanup or the original agent session to become available.</td><td>Wait, stop or run now. The same session cannot be forced to run concurrently.</td></tr>
                <tr><td>Running</td><td>The agent is running the current stage.</td><td>Watch live output or click the red Stop button and confirm.</td></tr>
                <tr><td>Awaiting reply</td><td>The agent has a question.</td><td>Reply in task details.</td></tr>
                <tr><td>Checking permissions</td><td>Claude Code is checking a tool action automatically. The execution timeline shows the wait time.</td><td>No action is needed. If automatically denied, the timeline shows the reason from the engine. These details require recognizable engine signals.</td></tr>
                <tr><td>Awaiting approval</td><td>An action needs permission.</td><td>Select “Review permission” at the top to locate the card above the composer. Review the action and approve or deny it. You can also change permission mode.</td></tr>
                <tr><td>Awaiting release</td><td>The stage finished and the next needs manual release.</td><td>Review the result and release the next stage.</td></tr>
                <tr><td>Stopping</td><td>A stop request was sent. Waiting for the agent to exit.</td><td>No action required.</td></tr>
                <tr><td>Succeeded</td><td>All stages succeeded. Failed acceptance appears in the execution bar.</td><td>Review, continue editing or archive.</td></tr>
                <tr><td>Failed / Stopped / Interrupted</td><td>The current stage did not finish. An Agent stage fails if the only reply is a recognized policy block notice. Restarting the service marks unfinished tasks interrupted.</td><td>Check the failure and permissions before retrying the stage. You can also continue editing stopped or interrupted tasks. When an older task ended with a block notice, continuing skips the notice and starts a new session.</td></tr>
              </tbody>
            </table>
          </div>
        </section>
        <section className="help-subsection">
          <h3>Execution and additional instructions</h3>
          <ul className="help-list">
            <li>Task details list Execution before Task overview. Execution opens automatically at start, and the current tab stays open at completion. Opening a finished task defaults to Execution, positioned at the start of Final reply. Switch to Task overview to review delivery, acceptance or execution rounds; the last round’s execution details are expanded by default.</li>
            <li>Execution separates agent output, system notices, input and test results. A stage start and the routine connection, waiting, replay and auto-approval notices that follow merge into one expandable system log entry that stays collapsed by default. Its summary shows the stage and attempt, the connected agent, elapsed time and replayed updates, such as “任务执行 · 第 1 次尝试 · Connected to Cursor · 4.17s · Replayed 736 updates”; failed, timed-out or cancelled requests expand automatically with a warning color. A stage start without connection notices appears on its own, and denied approvals and other notices stay visible. Auto-approved requests record the tool description plus fields such as command, paths and URL, and join the expandable system log so you can review each one. Older records carry only a generic title such as “Cursor 权限请求”, so they are not folded; identical ones merge with a count instead. The task context sent to the agent uses the same light foldable row, collapsed by default, so you can expand it for the full content. Inline code in replies has a thin border to set it apart from prose. Consecutive system notices share a light vertical rail. Connection logs use quieter type so user input and agent replies stand out. Foldable rows use a chevron for expand and collapse. Identical messages merge at their first occurrence with a <code>xN</code> count. The top of the content shows the user input: the goal or follow-up of the current turn when viewing one round, or the first input of the attempt in the whole-attempt view. Like the connection log, the user input is a foldable row with the icon on the left and content on the right. It stays collapsed with a one-line preview by default; expand it for the full text and images. It collapses again when you switch rounds. The trailing activity indicator shows thinking, output or execution and disappears during pauses for input and at completion.</li>
            <li>For ACP agents such as Cursor, tool calls separate progress updates. Pauses after complete sentences can also separate plain text. While running, even a single update appears on the Progress timeline, and later updates extend the same block. Progress shows the latest five updates by default; expand earlier updates to review them. Updates appear on a light timeline with the time shown once per minute, earlier entries muted and the latest entry emphasized while the turn is running; the highlight clears once the turn returns its result. Icon buttons beside the Progress heading copy or download all updates, including collapsed text, with action names on hover. Identifiable final replies appear separately under a Final reply heading and divider with full Markdown formatting. Once a turn ends, Progress stays in place and the final reply moves below the approval records produced during that turn, so the transcript reads in time order. While the task is running, no Final reply heading appears. Once output after the latest tool call contains line breaks, headings, lists or other formatting, it appears in the final reply position under Replying with the same layout; when the turn ends only the heading changes to Final reply and download and copy appear, so nothing jumps. Short single-line notes stay in progress, and if another tool call follows, that text returns to progress.</li>
            <li>Use the icon buttons Download reply and Copy reply to the right of the Final reply heading; hover shows the action name and copy switches to a check in place. Agent output that is not shown as Progress or Final reply uses the same two icons at the upper right of that text, instead of a separate row below it. An expanded implementation plan also offers download and copy for the current Markdown. Code blocks show download and copy icons at the upper right. Common languages get matching extensions, unknown ones use .txt. If the fence language is a bare brace, the opening <code>{'{'}</code> Markdown would absorb is restored. Cursor line-range citations such as <code>1:6:path</code> show the file name and range; unbalanced braces warn that the excerpt may be incomplete. Code blocks and long lines in replies and plans wrap by default to avoid horizontal scrollbars. Download and copy include only content produced so far, excluding handoff summaries and execution logs.</li>
            <li>For a native plan in a direct task, read, copy or download it from the confirmation card above the composer. After approval and implementation, the executor may continue directly. If this round only queried materials and the workspace is unchanged, OctoDay adds implementation instructions to the original session. Completed edits prevent that addition. Unclear execution or queued messages pause automatic implementation. Handle queued messages first, then check the plan. Rejecting a plan starts no implementation. Pipelines follow normal stages. File and command permissions remain separate.</li>
            <li>To preview a plan, ask in the goal for an implementation plan and confirmation first. After the latest direct round succeeds, only replies with complete plan markers show a plan card above the composer. Continue discussion to give feedback or start implementation. Ordinary replies, progress lists and completion summaries use the composer directly. Review long plans in full first. Allowing writes and implementation on a read-only task starts a regular task via handoff with manual permissions and normal queuing. Each plan creates one implementation task. Revisit the plan to open that task. A separate new plan during implementation requires separate confirmation.</li>
            <li>The composer stays below the execution panel. Before start, extra content extends the goal and starts the task. During execution choose the next round or the current session. After completion resume a local session or start a new one with a handoff summary; choosing handoff opens the handoff step to review the goal and change the executor before starting. Before and after execution the input matches Continue, supporting multiple lines, pasted images and link previews. Press <kbd>Ctrl+Enter</kbd> to send or, when resumption is available, <kbd>Ctrl+Shift+Enter</kbd> to open the handoff step. During execution the single-line input supports <code>/</code> commands and expansion previews. Enter sends to the current round. Hover over icons for hints. Empty input or unavailable methods disable icons. Failed sends retain drafts and explain why.</li>
            <li>Execution activity is on by default without a command. After 10 minutes, repeated failures, recurring reads or overlapping reads under an unchanged plan can show Review in the top bar. Select a task there to inspect the last 15 minutes. Manage tracking under Tools and logs in Execution activity. Check tools and logs for retests and discoveries. Let execution continue, dismiss for this turn or confirm stopping. Edit guidance and send it manually when supported. Queuing for another turn cannot change the current one. If you stop from a notice and the session can resume, add a message in the retry dialog and choose Continue. Turning tracking off clears counts. Turning it back on starts fresh. Tracking makes no extra model calls and never stops the task automatically.</li>
            <li>During execution Enter also sends to the current round when supported. At a manual gate, sending to the next round opens another round in this stage and returns to the gate afterward. Switch from history to current execution before adding messages. When the task is not the latest on this branch, the composer shows the reason and a Go to latest branch button instead of an input. Review sends in Execution.</li>
            <li>While a round runs or awaits approval or a reply, next-round messages appear above the input as waiting. Revoke individual messages before the next round starts. Empty input restores the original text. With an existing draft, restore from revoked records to keep both.</li>
            <li>Sending to the next round opens Execution in task details. Reduced motion keeps the execution ribbon still. Quick continuation after completion resumes without the dialog; choosing a handoff opens the handoff step. Use Continue at the top for specific checklist items, write mode or context usage review.</li>
            <li>The execution bar shows status, engine mark, task type and elapsed time, plus errors, acceptance failures and blockers. Elapsed time uses tabular figures and deepens while the task is running or stopping. Hover the engine mark to see the executor name and this attempt’s model settings, and hover the task type for its description. Long notices scroll in place; hover pauses them so you can read the full text, and the notice width stays stable.</li>
            <li>In Context, expand Submitted context and filter sent content, on-demand body reads, path-only responses, unrecorded body reads or issues. A failed request can coexist with a successful response. Submission and recorded reads do not establish use. External reads may go unrecorded.</li>
            <li>While running, open Recent activity in the execution bar to see up to four recent events from the current turn. Views without live logs show stage information. A quiet period does not imply a stalled task. Use Return to live execution when viewing older attempts.</li>
            <li>After execution, open Overview to compare this task’s execution, latest checks per stage and manual reviews. Linked delivery stays separate. Header actions open failed checks, pending reviews or an existing follow-up. Addressing a single failed item opens a follow-up draft. Retry reruns the stage without rolling back files. Continue in the retry dialog resumes the previous session when available.</li>
            <li>The panel title shows the last eight session ID characters. Click to copy the full ID. Switching stages or attempts updates it. OctoDay generated session IDs for historical provider API tasks.</li>
            <li>When Cursor returns only a retryable execution error such as <code>resource_exhausted</code>, the stage and round fail. The task shows Failed and the bar shows the original error. Service startup also corrects historical tasks with such final-stage errors.</li>
            <li>Template tasks list stages on the left. Select one for its execution, results and file changes.</li>
            <li>In Tools &amp; logs switch between tool records and raw events. Tool records combine streams for the same tool, consecutive reasoning summaries and the latest plan. Raw events retain engine data, grouping consecutive chunks by default with individual payloads available. Both views filter by category and keyword. Test results show exit code, logs and agent interpretation.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Pending actions and notifications</h3>
          <ul className="help-list">
            <li>Needs attention in project and iteration details groups pending actions and overdue schedules in scope. Expand a category to open tasks or edit iteration schedules. Only ongoing tasks and iterations ending before today are overdue. Empty and archived scopes hide this area. Overdue counts are separate from top-bar pending actions.</li>
            <li>While visible, the page refreshes relevant lists on task, plan, configuration and experience notifications. Connected pages also check every minute. Disconnection resumes polling. Reconnecting or returning to the page triggers an immediate check.</li>
            <li>Open global Pending from the top bar or scoped actions from recent project or iteration tasks. The top count includes everything and appears at the upper right of Pending; it is hidden at zero, shows on an orange background when nonzero, and displays 99+ above 99. The list shows filtered totals. Filter by project, iteration and action. Returning from details via Back to pending or using browser Back preserves filters. Opening a notification leaves the action pending until handled or archived. Item-specific continuations move it to the current task.</li>
            <li>Tasks are grouped by decision, execution issue and delivery check. Checks for one task share a title and count separately. Open a task from Pending and choose Next item to follow the original order, skipping items that left the list. Navigation is manual. Return to restore the scroll position and see arrivals. After a reload, reopen from the list to start a sequence. Collaboration requests stay in their iteration.</li>
            <li>Mark exceptions in finished runs handled if resolved in later conversations or elsewhere. Handle tests, file checks and manual acceptance individually. Original execution and acceptance remain visible. Undo in the notice or restore from Handled. New failures, interruptions and acceptance reviews return to pending.</li>
            <li>If a task awaiting approval, reply or release no longer needs to continue, end execution from its pending row and confirm. Recorded output remains. Process cleanup releases the working directory.</li>
            <li>Automatic approval covers tool permissions only. Questions, plan confirmation and stage gates still require input.</li>
            <li>When an executor returns normally but its final reply explicitly begins with a pause or blockage, notifications, recent execution and details flag it as blocked. Review the reason in pending actions, resolve and continue or mark handled. This opening-text heuristic can miss or misclassify cases. Execution status, automatic progression and permission rules remain unchanged.</li>
            <li>The top bell lists tasks awaiting permission, replies or release and those failed, interrupted or finished. Foreground OctoDay tabs show in-app alerts. With another window active or all tabs closed, the service attempts system notifications while running in a signed-in Windows, macOS or Linux desktop session. Resolved requests leave the list.</li>
            <li>The bell badge combines pending and unread notifications, capped at 99+. Click to view all notifications. The icon beside the title marks all as read; clicking a single notification marks only that item. Notifications are not grouped: one list shows unread first, newest first. Unread items have a light background and a dot on the left, and pending, failed and completed notifications use differently colored icons. Click outside or press Escape to close.</li>
            <li>Windows shows system notifications with the OctoDay name and icon; clicking a notification opens the task. On first use, OctoDay registers a Start menu shortcut and app identity, and falls back to a PowerShell tray balloon when the system notification API is unavailable. macOS uses Notification Center and, when the service can find <code>terminal-notifier</code>, builds a dedicated notification bundle in your user cache folder with the OctoDay icon and click-to-open support. Its notification permission is separate from <code>terminal-notifier</code>: allow it under System Settings → Notifications → OctoDay. Until it is allowed, or if sending through it fails, OctoDay falls back to plain <code>terminal-notifier</code>; without <code>terminal-notifier</code> it uses the system default notification (default icon, cannot open tasks on click). Linux requires <code>notify-send</code> and a running desktop notification service; supported versions show the OctoDay icon, and desktops supporting actions show Open task. Desktop settings affect delivery. Review notifications in the OctoDay bell as well.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Files, tests and item acceptance</h3>
          <ul className="help-list">
            <li>Open File changes for affected files or Test results for commands, logs and exit codes. These tabs stay available across stages; when the selected stage has not run or has no tests, a hint offers to open the relevant stage's results. Select the relevant stage and attempt first if several exist.</li>
            <li>Task overview → Changes and verification shows delivery acceptance, file changes and tests side by side or stacked on narrow screens. The last two cards summarize status with badges and open the respective records. The file card also shows counts by change type and the first three file names, or explains why no changes are listed yet. Delivery shows the task schedule, or the iteration schedule for iteration tasks, at the top, then lists each stage’s acceptance with clickable evidence when available. File check failures specify whether limits, timeouts or read issues occurred before or after execution.</li>
            <li>After completion, mark each item passed, failed or pending confirmation for this round. Attach notes, screenshots and specific attempt diffs or tests. Continuing one item includes its requirement, notes and evidence summary. Choose whether to send screenshots. Recheck in the continuation round when done. The original outcome stays with the original task. After saving, accepted items that produced a corrective experience show its status and a memory entry link. Failed saves retain current edits without automatically resubmitting acceptance. Items with linked evidence show an acceptance basis summary and actionable gaps. Expand to see scope and preview, actual submission, controlled reads and delivery and acceptance in four layers, jump back to task context for that stage and attempt, or open the original resource. Older records with missing evidence show unknown. Reviewing never records reads or requests content. A read is marked recovered only when ordering evidence exists; legacy counters show that both success and failure occurred without claiming an order. New requirements, outdated evidence, missing resources and read failures stay separate and never directly imply executor non-compliance.</li>
            <li>Task overview → Review this turn shows current outcomes per item. When a continuation chain spans tasks and has review items or blocked stages, Task chain delivery also summarizes the chain, and you can open rechecks, tests, files and screenshots even from the original task. History shows a delivery summary under latest execution only when review is pending, passed, or a stage needs checking. Targeted continuations still require manual review. Blocked tests and file checks appear separately.</li>
            <li>Local agents and test stages compare workspaces before and after attempts. Git checks tracked and unignored new files, up to 32,000 candidate paths and 2 GiB per read, reusing unchanged digests. Other workspaces allow 4,000 files and 512 MiB. Binary, protected or oversized files may show only a change record.</li>
          </ul>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-continuations" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><GitBranch size={20} /></div>
        <div><h2>Task history, continuations and restoration</h2><p>Find past tasks and choose continuation, retry, handoff, archiving or restoration.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>History and filters</h3>
          <ul className="help-list">
            <li>History groups conversations into one row across continuations. Click an unarchived row for the latest round or use the archive icon at the end. Continuations show the latest round title in the session column without a “Latest activity” prefix. Project or iteration grouping uses a light background with the same border color as task rows. Delivery summaries under latest execution appear only when review is pending, passed, or a stage needs checking—not the empty “Manual acceptance not configured” state. Segmented switches and selects in the filter bar share radius, stroke and height. Entire recent task entries on project and iteration pages are clickable too. Each entry has two parts. The top left shows the task name, its iteration after a chevron icon and schedule status. The iteration name stays unhighlighted until hover, when it is underlined and highlighted; click it to open the iteration. Iteration pages already show the status at the top, so entries there omit the iteration and schedule status. The top right shows the latest execution’s task type, start time, duration and result. Below, the latest round’s user input appears on a light rounded background on up to two lines, with line breaks merged into spaces. While tasks queue, run, wait or finish cleanup, the sidebar history icon switches to the same sparkles icon as its idle state, shown in active blue with the large star still and two small stars twinkling in turn. The count appears in a light blue pill with a gently pulsing dot and the number N without a plus sign, counting unfinished tasks and updating when tasks finish. When History is selected, the pill uses a light surface so it stays distinct from the active background; pending memories in Memory &amp; learning remain a plain +N number without a dot.</li>
            <li>Filter by delivery independently of latest execution. Filters apply to entire conversations before pagination. Only matching item-specific follow-ups replace review decisions. A manual pass can coexist with a verification issue.</li>
            <li>Task type shows automatic detection in gray for unspecified tasks and normal text for explicit or custom types.</li>
            <li>For direct project tasks, select a status in Task history even without a schedule. Iteration tasks display the status of their iteration. Change it beside the title in iteration details. Icons match the calendar and recent tasks, with a warning for overdue work. Archived entries are read-only.</li>
            <li>Latest execution status shows the newest round’s progress or outcome in scope, including queued, succeeded and failed. Running uses a multi-star icon with a still large star and two twinkling small stars to indicate agent execution, distinct from the schedule hammer. Task headers and overview rounds use matching terms. Filter latest execution status applies to this round. A successful round can belong to an ongoing iteration.</li>
            <li>More beside Recent tasks opens history. Project pages include all project iterations and direct tasks. Iteration pages narrow results to that iteration.</li>
            <li>Unarchived and Archived show separate lists. History initially shows all unarchived tasks. The global list remembers manual filters and view settings. Reset filters restores the entry scope. Pending actions keep independent filters in the URL. Returning to all records from a project or iteration preserves that entry scope.</li>
            <li>Search defaults to title and scope, covering task name, project, iteration and type. Task content covers goals, additional information and checklists. Execution results searches saved replies, handoff summaries and errors across attempts. File paths searches recorded changes. All scopes combines these, excluding full execution logs.</li>
            <li>Click a matching excerpt to open its round. Results and files also select the stage and attempt. Restore independently archived tasks before opening.</li>
            <li>Keywords match any conversation round while the list shows the latest execution status in scope. Filter by project or iteration as well.</li>
            <li>Grouping by project or iteration shows the project icon before each heading. Click names to open the corresponding pages.</li>
            <li>Last activity shows the timestamp with duration as muted secondary text underneath, without a separate duration column. The list scrolls vertically with a sticky header so column names stay visible.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Task details and round results</h3>
          <ul className="help-list">
            <li>All breadcrumbs except the last link back to the workspace, page, project or iteration. Project and iteration names after task titles also link back. Task details have no separate Back button.</li>
            <li>Click the task name at the top to edit. Enter or clicking elsewhere saves, Esc cancels. History updates automatically. Renaming a continued task renames the conversation. Restore archived tasks, projects or iterations first.</li>
            <li>Expand goals and results below each round heading. Use Show details or Collapse details on the right, or click empty row space, time or status. Source links highlight the opened round. Switch branches at the top when available.</li>
            <li>Task overview first shows rounds and acceptance, loading full goals and results on expansion. The latest round opens by default. Execution and both Tools &amp; logs views read records by round or attempt. For multi-round attempts, toggle Entire attempt to see all records or return to this round. File changes and tests are per attempt. Disconnections resume from received records.</li>
            <li>Top actions vary with status and include start, edit, view pending requests, reply, stop, continue and retry. Permission cards sit between output and composer. View pending requests locates them and lets you switch among them. Confirm the next stage on its gate card. Change temporary permissions directly in the execution bar. More actions includes native app handoff, export and experience extraction. Click outside or press <kbd>Esc</kbd> to close.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Continue or start a new session</h3>
          <ul className="help-list">
            <li>The plus beside Continue creates an independent task in this workspace with the current project and scope by default, without resuming the conversation.</li>
            <li>After completion, send new requirements below the execution panel for quick continuation with the same input features as the full Continue dialog. Open that dialog for more choices. Resume the current session to preserve discussion and decisions. Start with a handoff summary for independent work or if resumption is unavailable. Continuations retain project and iteration. Read-only stays read-only by default. Allowing workspace writes starts a new session with manual approval by default and regular queuing. Compatible regular tasks can also start read-only sessions via handoff.</li>
            <li>Choosing Start a new session with a handoff summary opens the handoff step: review the goal and handoff note, choose an executor (the original executor by default, with its mark shown before the original executor name; choose again if it is unavailable), and adjust read-only or write access. The new session runs on the selected executor with the handoff, shareable read-only results and the latest project context, without the earlier session context. The original task and earlier session stay unchanged.</li>
            <li>In Continue, <kbd>Ctrl+Enter</kbd> resumes the session when available and <kbd>Ctrl+Shift+Enter</kbd> opens the handoff step; with Allow workspace writes or Read-only task checked, <kbd>Ctrl+Enter</kbd> also opens the handoff step. In the handoff step, <kbd>Ctrl+Enter</kbd> starts the new session and <kbd>Esc</kbd> returns to edit the goal. Shortcuts work only when available. Press <kbd>Esc</kbd> in the Continue step to dismiss the dialog; stacked dialogs close the topmost first.</li>
            <li>For resumable local agents the dialog footer shows latest reported context usage, for example 85K / 100K tokens. At 85% capacity it suggests a new session via handoff. Manual resumption remains available. Missing usage is estimated from history. Unknown capacity shows only token count.</li>
            <li>Review Ask or plan mode drafts in original round details. New handoff sessions inherit saved read-only outputs. Long drafts appear as excerpts with material links for full text.</li>
            <li>To write a read-only draft into the project, open Continue on the original task, describe the write or destination, enable workspace writes, confirm the executor in the handoff step and start a write session or press <kbd>Ctrl+Enter</kbd>. Resuming retains the original mode.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Retries and interruption recovery</h3>
          <ul className="help-list">
            <li>After failure or stopping, retry the task or current pipeline stage. Select materials and prompt versions: Retry runs the current stage again using the current context. When the previous local session can resume, the dialog also offers Continue, which reuses that session and completed progress. For Agent stages, Retry, Continue and handoff retries share one optional message. It is sent once as plain text without changing the goal or carrying over to later stages or retries. Leave it empty for normal execution. Test command stages have no message field. Use Retry if the original session cannot be restored. An available handoff summary also lets you start a new session. A stopped task also shows Continue at the top to enter a new goal and resume or start a session; retry stays available as a secondary action and still reruns the original goal for the current stage.</li>
            <li>In Resume interrupted task check the interrupted stage, open evidence via file changes or test exit code, and expand additional messages. Continue this task at the top of the card to try local resumption or start with a recovery summary. Recovery defaults to manual approval. Copy extra messages or add them to the goal. Check the original session before resending messages already in transit. Top-level retry reruns the current stage. Check existing workspace changes before confirming.</li>
            <li>If continuation fails before reconnecting, start a new session with the handoff summary at the top of failed task details. This adds an attempt to the current task, keeping goal and attachments and including the source handoff and shareable read-only outputs.</li>
            <li>Preferences → Defaults → Session response timeout (seconds) covers local session creation, recovery and branching. It defaults to 60 seconds and applies to the next connection after saving. Execution merges connection, waiting and request outcome notices into an expandable system log entry whose summary shows request duration and replay update count; expand it to review each request’s duration and last arrival time, and it expands automatically on timeout or failure.</li>
            <li>While awaiting a local agent session response, a countdown with a reset icon appears beside execution status, for example 03s until timeout. Click anywhere on it to restart the original timeout while keeping the request active. Response, timeout or stopping ends the countdown.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Hand off to another agent or desktop app</h3>
          <ul className="help-list">
            <li>Open finished local Codex sessions on desktop. For other engines, copy context to pass goals and materials to the native app.</li>
            <li>To transfer work to another agent, export handoff from details and copy or download Markdown. The recipient should open it in the corresponding project workspace.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Archive and restore</h3>
          <p className="help-text">Archive tasks, iterations and projects to freeze them without deletion. Restoring brings back the previous state.</p>
          <div className="help-table-wrap">
            <table className="help-table help-table--sharing">
              <thead><tr><th scope="col">Level</th><th scope="col">Where</th><th scope="col">Requirements</th><th scope="col">Restrictions after archiving</th></tr></thead>
              <tbody>
                <tr><td>Task</td><td>Archive icon at the end of a history row</td><td>Execution was requested and has finished. Unstarted tasks cannot be archived.</td><td>No body access, start, retry, continuation or editing. The list retains title, status and time.</td></tr>
                <tr><td>Iteration</td><td>Archive iteration in details</td><td>No tasks queued, running or cleaning up in this iteration</td><td>Tasks leave everyday views until restoration.</td></tr>
                <tr><td>Project</td><td>Archive project in details</td><td>No tasks queued, running or cleaning up in this project</td><td>Tasks and iterations leave everyday views. Project and configuration become read-only.</td></tr>
              </tbody>
            </table>
          </div>
          <ul className="help-list">
            <li>Continuations archive and restore as one conversation. Archive in history once every task qualifies.</li>
            <li>Restore parents first. Restore the project before restoring or activating its iterations.</li>
            <li>Check archive origin under Task history → Archived. Tasks archived with projects or iterations allow historical review. Grouped by project or iteration, a shared restore target appears once on the group row as Restore project or Restore iteration; the list view still shows the link at the row end. Independently archived records remain archived after restoring the parent. Linked calendar schedules hide or reappear with their owners.</li>
            <li>Only independently archived conversations support individual or bulk deletion in history. Row Delete stays muted until hover or keyboard focus, then uses the warning style; Delete selected in the toolbar stays prominent. Deletion permanently removes continuations, logs, attachments and project task schedules. Project directories, workspace files and iteration schedules remain.</li>
            <li>Only independently archived conversations can be checked. Rows archived with a parent show a disabled checkbox with a restore-with-parent hint. The header select-all control is hidden when this page has no selectable rows. After selecting, confirm Delete selected once. Paging preserves selections and changing filters clears them. Any selected conversation’s archive status changing stops the entire deletion.</li>
          </ul>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-plans" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><CalendarRange size={20} /></div>
        <div><h2>Calendar and task reports</h2><p>Manage schedules centrally and export release and acceptance progress as a task report.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Create and edit schedules</h3>
          <ul className="help-list">
            <li>Scheduling an iteration or entering a direct project task delivery date creates a linked calendar plan. Create, backfill, edit or drag schedules even in the past. Delivery or end must be on or after start. Linked edits update the source. Remove iteration schedules in the iteration editor.</li>
            <li>Click Add plan item, click an empty date or drag a date range. Plans default to standalone. Alternatively link an existing project task or iteration under plan source and select an unscheduled direct task or iteration by project. Saving updates dates, status and notes on the source, displaying one linked plan. Edit existing plans on the calendar, direct task dates in Task overview or iteration dates in Edit iteration. Saving schedules never starts agent execution.</li>
            <li>The iteration task dialog shows iteration schedule status below the title. Recent linked tasks show latest execution status on the right. Click a row to open that execution.</li>
            <li>Tasks, iterations and manual plans share delivery shortcuts. Today and Tomorrow select those dates, This week selects Friday and One week selects the fifth working day counting from tomorrow, excluding weekends. Dates before the entered start are disabled. Choosing a shortcut fills an empty start date with today for tasks and iterations.</li>
            <li>Drag vertically to interleave manual and linked plans starting the same day. Drag horizontally to adjust dates. Linked dates update their sources.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Status, overdue work and extensions</h3>
          <ul className="help-list">
            <li>Direct project tasks and iterations start as not started. When execution, a manual retry, a continuation or a queued follow-up turn actually starts, the original task or its iteration moves to in progress, reopening completed work. This includes read-only tasks. Queueing, same-turn messages, internal retries, stage changes, execution results and acceptance never overwrite manual changes.</li>
            <li>Mark delivery complete manually in Task history, iteration details or the calendar editor. You can change back to any status. Adding, changing or removing dates preserves status unless you explicitly change it too. On upgrade, scheduled work keeps its displayed status. Unscheduled work defaults to not started.</li>
            <li>Purple dashed outlines mark unstarted plans, bright orange marks ongoing and green strikethrough marks completed. Icons beside text or entries match history. Ongoing uses a stationary brand-blue hammer with a pulsing halo.</li>
            <li>Ongoing plans ending before today automatically appear coral red with Overdue and a stationary warning. Unstarted plans retain their status past the end date.</li>
            <li>Right-click or focus and press Shift+F10 for shortcuts. Delete manual plans here. Calendar deletion is disabled for linked task and iteration plans. Remove schedules in Task overview or Edit iteration respectively.</li>
          </ul>
          <div className="help-table-wrap">
            <table className="help-table">
              <thead><tr><th>Status</th><th>Start</th><th>Complete</th><th>Extend to today</th><th>Delete manual plan</th></tr></thead>
              <tbody>
                <tr><td>Not started</td><td>Available, sets start to today</td><td>Disabled</td><td>Hidden</td><td>Available</td></tr>
                <tr><td>In progress</td><td>Disabled</td><td>Available</td><td>Only when overdue</td><td>Available</td></tr>
                <tr><td>Completed</td><td>Disabled</td><td>Disabled</td><td>Hidden</td><td>Available</td></tr>
                <tr><td>In progress · Overdue</td><td>Disabled</td><td>Available</td><td>Available, sets end to today</td><td>Available</td></tr>
              </tbody>
            </table>
          </div>
          <ul className="help-list">
            <li>Start applies only to unstarted plans. It sets start to today, moves past end dates to today and marks the plan in progress.</li>
            <li>Extend to today appears only for overdue ongoing plans. Optionally enter a reason when confirming. The end becomes today, leaving start unchanged. Review or edit the reason in the plan editor. Blank submissions retain the previous reason.</li>
            <li>Complete applies only to ongoing plans. Start an unstarted plan first.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Navigate the calendar and mark dates</h3>
          <ul className="help-list">
            <li>Use previous month, next month, the month picker or This month. The wheel scrolls the page by default. Enable normal or reversed month switching in Calendar settings. This browser saves your choice automatically and retains earlier reverse-wheel settings.</li>
            <li>Changing months or saving refreshes visible plans, same-day order and date markers together. Dragging changes participating entries while preserving other same-day entries’ relative order.</li>
            <li>Top totals cover pending delivery, ongoing and overdue plans across all three sources. Overdue means ongoing past the end date and counts toward ongoing totals too. Numbers match the label color at zero, use the theme blue when nonzero, and show red for a nonzero overdue count. Click statistics to open Plans.</li>
            <li>Today appears in white on blue. Mark dates such as holidays or study days with colors, styles and notes. Background styles automatically choose black or white text for contrast.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Export task reports</h3>
          <ul className="help-list">
            <li>Choose Export task report on the calendar for this week through today, last week, the displayed month or custom dates. Filter by project or iteration. Iteration tasks use iteration schedules and direct tasks use start through delivery. Any overlap qualifies. Delivery-only tasks count on delivery day. Removing dates removes that schedule from the report. Manual completions still count in the period even without matching dates if the work remains complete at the cutoff. Conversations are grouped using plan status at the cutoff. Acceptance is shown separately. Completed items include tasks whose own plan or parent iteration was manually completed in the period and still complete at the cutoff. Migrated records without a known completion time are excluded from completion counts.</li>
            <li>After preview, download Excel (.xlsx) by default with report, iteration schedules and task details. Expand advanced options to upload Excel or Markdown templates with placeholders or choose a summary executor and prompt. Generating with an executor sends task names, statuses and acceptance results. If generation fails, download the record-based version. Collapsing advanced options retains selections.</li>
          </ul>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-todos" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><ListTodo size={20} /></div>
        <div><h2>Standalone Todo page</h2><p>The Todo page is separate from the workbench and shows document checklists together with manually added todos.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Access and pairing</h3>
          <ul className="help-list">
            <li>Open <code>/todos</code> after the workbench address (for example <code>http://127.0.0.1:4317/todos</code>). The page loads on its own without the workbench sidebar. The server also accepts local loopback addresses.</li>
            <li>On the first visit or after the session expires, the page asks for the pairing code printed in the terminal or to confirm resuming. It shares the management session with the workbench, so an already paired browser opens directly.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Content and actions</h3>
          <ul className="help-list">
            <li>My todos lets you enter and add an item, and edit or delete items. Items are saved in the separate <code>todos.json</code> file in the active data directory, not in SQLite. The page does not mark items complete.</li>
            <li>Document todos read <code>- [ ]</code> and <code>- [x]</code> checklist items from all Markdown files under this repository's <code>docs/</code> in real time, grouped by document and collapsed by default. Open items come first and completed items can be expanded. Search by keyword, filter by document, show only open items, or collapse and expand all groups. <code>**bold**</code> text renders as a bold lead-in, consecutive items in the same section share one section heading, and each item keeps a compact line badge.</li>
            <li>After updating iteration or module progress in docs, click Refresh or return to the page to see the latest checkbox state. The page never writes back to docs.</li>
          </ul>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-engines" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Cable size={20} /></div>
        <div><h2>Engines and APIs</h2><p>Check local CLI connections, or configure provider APIs for prompt optimization and other helper features.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Local CLI</h3>
          <p className="help-text"><strong>Cursor workspace trust.</strong>When Cursor requires trust for the current directory while opening or resuming a session, the task pauses. Verify the actual path and source of the code. Choose Trust and continue only if you trust the contents, or Deny and stop. Retry tasks that already failed with this error. OctoDay passes <code>--trust</code> only for this session launch and does not automatically trust other directories. Automatic approval cannot confirm this request. Tool approval rules, read-only restrictions and MCP authorization remain independent.</p>
          <p className="help-text"><strong>Codex MCP. </strong>Click Manage MCP at the top of the Local agents card in Engines &amp; APIs, then select the Codex configuration and actual working directory. OctoDay checks services in a temporary read-only thread without sending a task. Authenticated only indicates credentials. Check the server status and tool count as well. Missing services show a question mark for global-only, unverified or incomplete lists.</p>
          <p className="help-text">Select Authorize in the single directory view or Sign-in required in Project overview. Review the server and permissions in your browser and wait for the follow-up check. Close the dialog to cancel the wait. On timeout or unsupported versions, run codex mcp login &lt;server&gt; in the same directory with the same CODEX_HOME and refresh. Recheck matching services in other directories when prompted. Refreshing a temporary thread does not update existing tasks. Start a new session if needed.</p>
          <p className="help-text">Use Check connection or Manage MCP to review directory trust and project configuration. A session can start with project configuration skipped. If it was skipped or trust is unknown, open Codex in the actual directory, review native trust settings and check again. OctoDay never grants trust on your behalf.</p>
          <p className="help-text"><strong>Claude Code MCP management.</strong>In Engines &amp; APIs, select a test directory, click Manage MCP at the top of the Local agents card, and select the Claude Code configuration. Single and batch checks run <code>claude mcp list</code> by default and may connect to enabled servers. Folder trust, pending project <code>.mcp.json</code> approval and server sign-in are separate. For a server that needs sign-in when CLI results are complete and the adapter version is 0.118.1, select Authorize to open a temporary session and run <code>/mcp reconnect &lt;server&gt;</code>. The engine opens the browser for OAuth and the wait lasts up to three minutes, then the status refreshes automatically. Closing the dialog stops the wait. Authorization may connect enabled servers; one-click authorization is not offered for untrusted folders, pending approvals, incomplete lists or an unexpected version. Otherwise start <code>claude</code> in that directory, review the folder and servers before responding to prompts, then use <code>/mcp</code> to manage servers or sign in. Refresh in OctoDay. Trust stays unknown without explicit evidence, even when servers connect.</p>
          <p className="help-text">Select Compare ACP for one directory and confirm to repeat the CLI check and run <code>/mcp</code> in a temporary session. This may start local project servers. Proceed only if you trust their source. Both comparison and project connection checks skip session creation for untrusted folders, pending approvals, an unavailable CLI or incomplete results. Session checks require a verified adapter version. Differences in server lists or states are flagged. Existing tasks may have different tools from the temporary session. OctoDay never grants trust or approves servers automatically.</p>
          <p className="help-text"><strong>MCP status across projects.</strong>In Engines &amp; APIs, click Manage MCP at the top of the Local agents card, then Project overview. The overview displays cached results and timestamps from the current server session without automatically scanning all projects. Check again after changing a project directory. Authorization uses the actual directory and scope from that row’s check; linked paths and case differences resolve to the actual directory.</p>
          <p className="help-text">A unified Manage MCP button appears at the top whenever at least one installed local engine supports MCP queries. Inside the dialog, use the selector to switch between supported configurations (opening with the highest-ranked installed configuration by default). Switching configurations or closing the dialog cancels the current check. Directory trust and server status are tracked separately. Retry a failed check by refreshing its project. For Git worktrees, verify the task working directory under Task context. Project root results apply only to the root.</p>
          <ol>
            <li>Refresh projects checks the visible projects, up to two at a time. Archived projects are excluded by default. You can refresh a single row. Canceling a batch retains completed results.</li>
            <li>Select a server to view its column. Issues only shows projects with servers that are not ready or checks that failed. With All servers selected, it also includes required or inconclusive directory trust checks. Unchecked projects and cells marked — (not configured) alone do not count as issues.</li>
            <li>A temporary Cursor session checks directory trust without sending a task or granting trust. For Cursor, Trusted means the session opened without a prompt at check time. Click Trust required for details and confirm when running a task. Directory trust and MCP authorization are independent. Hover over the trust status for its own check time.</li>
            <li>Click Sign-in required to authorize that server for the project. Its server list refreshes automatically. Click a project name or another issue to open the single directory check. Different IDs are shown separately.</li>
          </ol>
          <p className="help-text"><strong>Cursor MCP authorization.</strong>Click Manage MCP at the top of the Local agents card in Engines &amp; APIs and select a Cursor configuration. The dialog starts with the Test directory selection and lets you switch projects independently. With no project selected, it checks the workspace directory. Verify the full path and server ID. Subdirectories, worktrees and different IDs for the same service may require separate authorization.</p>
          <ol>
            <li>Opening the dialog, switching directories or clicking Refresh status runs <code>agent mcp list</code> in that directory. Engine sign-in and individual MCP server status are checked separately.</li>
            <li>For a server marked Sign-in required, click Authorize to run <code>agent mcp login &lt;server ID&gt;</code> through Cursor CLI. Review the service and permissions in the browser before confirming. The authorization wait lasts up to three minutes. Closing the dialog stops the wait.</li>
            <li>Status refreshes automatically after authorization. Look for Ready. Start a new session if your existing session has not loaded the tools. If the browser does not open, run the login command manually in the same directory and refresh.</li>
            <li>For Approval needed or Disabled, review trust or enable the server in Cursor CLI in that directory. Manage IDs with special characters manually in the CLI. OctoDay does not store or copy authorization credentials between directories.</li>
          </ol>
          <p className="help-text">The page briefly reuses the latest CLI path check. After installation or relocation, click Check connection to search immediately and verify protocol and authentication. Enter custom executable paths manually. Connection help stays collapsed by default and expands automatically when the CLI is missing, sign-in is required or a check fails; commands appear in a separate code block with a copy icon at the end.</p>
          <ul className="help-list">
            <li>When projects exist, Connection check directory appears at the top of the local agents card. Choose a project to verify the session in that directory, or leave it as the workbench directory. Local engine rows, engine selectors and their expanded options show the matching engine brand mark, while executor selectors and their expanded options, the execution settings summary, and the run execution bar and stage list show the mark of the selected local engine or provider API. Edit and delete icons stand out on hover or keyboard focus.</li>
            <li>Engines not checked yet show a quieter Not checked status. After checking, connection, protocol, authentication and project session results appear. Executable and working directory paths use lighter secondary text; hover for the full path.</li>
          </ul>
          <div className="help-table-wrap">
            <table className="help-table">
              <thead><tr><th scope="col">Engine</th><th scope="col">Sign-in checks</th></tr></thead>
              <tbody>
                <tr><td>Cursor</td><td><code>agent login</code>, then <code>agent status</code> to check status</td></tr>
                <tr><td>Codex</td><td><code>codex login</code>, then <code>codex login status</code> to check status. Uses the bundled Codex App Server</td></tr>
                <tr><td>Claude Code</td><td>Install the Claude Agent ACP adapter separately with <code>npm install -g @agentclientprotocol/claude-agent-acp</code>; the Claude Code CLI alone is not detected. Then sign in with it using <code>claude auth login</code></td></tr>
                <tr><td>GitHub Copilot</td><td>Install an ACP-compatible Copilot CLI and run <code>copilot login</code></td></tr>
                <tr><td>OpenCode</td><td><code>opencode auth login</code>, connect a model provider and configure an available model</td></tr>
                <tr><td>Antigravity</td><td>Install Google Antigravity CLI 1.5.0 or newer separately. Sign in with <code>agy acp --login</code> if needed, then check the connection in Engines. Once successful, select Antigravity for new tasks</td></tr>
              </tbody>
            </table>
          </div>
          <ul className="help-list">
            <li><strong>Model</strong>. Use the refresh icon next to Model to fetch models from the local CLI. The status appears to the right of the icon. You can also enter a model ID manually. Save custom executable paths first. ACP engines open a temporary session in the selected working directory and may query effort options again after a model change. No task is submitted.</li>
          <li><strong>Reasoning effort</strong>. Choose from the levels reported for the engine and model. Switching models restores default effort when compatibility is unknown. The reset icon to the right of the reasoning effort selector restores both CLI defaults. Save to apply. After resetting an explicit effort level, follow-ups use a handoff to a new session to avoid retaining the old level. Run details show the settings for each attempt and model information reported by the engine.</li>
            <li><strong>Run mode</strong>. Agent · Development edits code, Plan · Planning produces plans only and Ask · Read-only handles analysis and questions. Override individually per template stage.</li>
            <li>Antigravity uses CLI <code>default</code> for development and <code>plan</code> for planning. Questions use the advertised read-only mode when available, otherwise <code>plan</code>.</li>
            <li><strong>Approval mode</strong>. Confirm manually, automatically allow this action or automatically deny. Where applicable, change it temporarily in the execution bar during a task.</li>
            <li>Automatic dispatch favors connected, authenticated engines. Manual selection always takes priority.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Provider APIs</h3>
          <ul className="help-list">
            <li>Provider APIs store models and encrypted API keys. Each row, provider selector and expanded provider options show the matching provider brand mark and support editing, connection checks and deletion. Provider APIs are for helper generation such as prompt optimization, experience summaries and plan reports; they cannot execute tasks, which require a local agent engine. Profiles with the default name show Provider · Model as the title and reasoning effort plus “Prompt optimization only” in the subtitle; custom names keep provider, model, effort and that label in the subtitle.</li>
          <li>The refresh icon next to Model fetches models using the newly entered API key or, if blank, the saved key for this profile and provider. The result appears to the right of the icon. Presets and manual model IDs remain available if fetching fails.</li>
          <li>Reasoning effort depends on known model capabilities. Some models only support an on/off switch. Unknown models retain the existing request defaults. The reset icon to the right of the reasoning effort selector restores the first provider preset and default effort. Save to apply above; keys are preserved.</li>
            <li>Deleting the API used for prompt optimization disables optimization and clears its executor.</li>
          </ul>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-accounts" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><KeyRound size={20} /></div>
        <div><h2>Resource accounts</h2><p>Configure access credentials for online resources that require sign-in.</p></div></div></div>
      <div className="help-body">
        <ul className="help-list">
          <li>In Resource accounts choose Add account or edit an existing one. Save account refreshes the list and displays the saved account. Each account row uses a name initial badge; the source address opens in a new window, and authentication and credential source appear as light chips. Edit and delete icons stay subdued until the row is hovered or receives keyboard focus.</li>
          <li>For web login, if all addresses are Fake-IP (198.18.0.0/15), OctoDay sends only the hostname to Cloudflare encrypted DNS for domains with a public suffix. If public addresses cannot be confirmed, reading stops. Check your proxy or use real DNS for the domain. No new password is needed.</li>
          <li>Basic, Bearer, custom headers and web login are supported. The account and URL must share protocol, host and port.</li>
          <li>For Web login (form), enter the trusted target URL, username and password. Leave the sign-in URL, POST URL and marker blank for automatic detection. Same-origin redirects and links identify email or username forms without extra task instructions. For ambiguous forms, specify the sign-in and POST URLs or require text unique to the signed-in page. Re-enter the password when changing bindings. Only same-origin public HTTPS is supported. Script-dependent login, verification challenges and cross-site login are unavailable.</li>
          <li>Web login (local browser) uses an isolated temporary browser context with locally installed Chrome or Edge, never reads your everyday browser profile or sessions, and does not bundle a browser. Automatic sign-in with real passwords is disabled by default and only testable in an explicitly admitted synthetic environment; the page shows discovered browser paths and missing-browser hints. A single same-origin sign-in form is detected automatically; ambiguous or changed forms stop filling, and restricted declarative rules can name the sign-in URL, username field, password field, submit button, success marker and content region. Test sign-in runs independently, destroys its session and authorizes no task. Captchas or MFA pause the task timeline in place with a waiting-for-verification notice, continue and cancel actions; waiting defaults to 300 seconds with a hard cap of 600 seconds and never forwards screen or input to the agent. Only cleaned single-page text from the configured region is delivered, never raw DOM, form values, hidden fields or links with authentication parameters. Rebindings, revocation, retries, stage end and service exit cancel in-flight sign-ins and destroy their sessions.</li>
          <li>Enable content reading on the URL resource and link this account. Choose Test content access or read it in a task. Concurrent reads share a request within a single stage attempt. Up to 12 page entries are retained for five minutes. Responses marked no-store retain no body. Critical status or a prior read alone does not trigger a recommendation. Each turn considers explicit selections and current goal matches. Other authorized entries remain available on demand. Events show selection basis, snapshot miss reason, login submission attempt and outcome. New requests sign in independently with fresh cookies. An optional same-origin read-only path such as /items/ allows only linked direct children with numeric or UUID identifiers and no query or fragment. Re-enter the password to change the scope. Check the reported entry, form, authentication, session or content issue before retrying. Each web login response is limited to 8 MB and extracted text to 1 MB. Keep passwords and session details out of notes.</li>
          <li>Store encrypted credentials locally or provide an environment variable name to read from the startup terminal at runtime.</li>
          <li>Account notes accompany the linked materials so the agent knows the account’s purpose. Notes show up to three lines in the list; hover for the full text.</li>
          <li>Other URL reads accept text, HTML and JSON up to 1 MB per response. Oversized responses and pages without extractable static text are marked unread, retaining the original link. OctoDay denies recognized requests for workbench databases and browser credentials when the executor requests approval. Local processes that do not request approval still need separate isolation.</li>
        </ul>
      </div>
    </section>

    <section className="panel help-section" id="help-templates" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><GitFork size={20} /></div>
        <div><h2>Pipeline templates</h2><p>Arrange analysis, implementation, tests and manual gates in sequence.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Select or edit a template</h3>
          <ul className="help-list">
            <li>Without a template the agent executes directly, useful for focused changes. Use templates to analyze before developing, test after developing or require intermediate human review.</li>
            <li>Select a pipeline template under execution settings in New task. On Pipeline templates edit built-ins or create a template.</li>
            <li>Each template runs 1 to 25 stages from top to bottom. Template cards use two columns on wide screens and one on narrow screens. Stage icons distinguish test commands, read-only, planning, development and inherited engine mode; stages that wait for manual release show a Manual approval badge. Edit and delete icons on each card stand out on hover or keyboard focus. Clicking any stage node card (or pressing Enter while it is focused) opens the template editor scrolled to and highlighting that stage's form with its Stage name input focused for immediate edits. Clicking the top-right edit icon still starts from the template name for whole-template edits.</li>
          </ul>
          <div className="help-table-wrap"><table className="help-table">
            <thead><tr><th>Built-in template</th><th>Default workflow and deliverables</th></tr></thead>
            <tbody>
              <tr><td>Frontend delivery</td><td>Review scope and acceptance read-only, develop after manual release, then run stage or project tests.</td></tr>
              <tr><td>Requirements</td><td>Review requirements and evidence read-only, then use development mode to write a Markdown agent development document in the task workspace. Read it back and report relative path and open questions.</td></tr>
              <tr><td>Issue overview</td><td>Collect and deduplicate read-only, then prioritize by impact and evidence.</td></tr>
              <tr><td>Issue fix</td><td>Locate and reproduce read-only, then fix in development mode and verify regressions.</td></tr>
              <tr><td>Problem analysis</td><td>Establish evidence read-only and provide a root-cause assessment, recommended fix and verification checklist.</td></tr>
              <tr><td>Implementation plan</td><td>Check current state and dependencies read-only, then use planning mode for implementation, acceptance and rollback steps.</td></tr>
            </tbody>
          </table></div>
        </section>
        <section className="help-subsection">
          <h3>Configure stages</h3>
          <ul className="help-list">
            <li><strong>Type</strong>. Agent stages delegate work to an executor. Test command stages run commands and record outcomes.</li>
            <li><strong>Executor and run mode</strong>. Inherit dispatch settings or choose per stage. Inherit executor mode or specify Agent · Development, Plan · Planning or Ask · Read-only. Use development for document or code writes.</li>
            <li><strong>Subagents</strong>. Enable delegation as needed when supported locally. Built-ins enable it for investigation and implementation stages suited to division. The engine must support delegation. The main agent reviews and integrates results or handles everything when unsupported.</li>
            <li><strong>Stage prompt</strong>. Extra requirements for this stage accompany background and resources.</li>
            <li><strong>Resource scope</strong>. Defaults to all task project and iteration resources. Select only those needed for this stage if preferred.</li>
            <li>Default prompts use task type for the overall goal and current stage for this round’s deliverable. Read-only stages analyze, planning stages propose plans and development stages change only what the current delivery needs. Test interpretation is read-only.</li>
            <li><strong>Stage acceptance</strong>. Choose manual review, file change verification or tests. Specify a test command or leave blank for the project command.</li>
            <li><strong>Interpret test logs</strong>. In test command stages enable read-only agent interpretation to summarize logs.</li>
            <li><strong>Next stage</strong>. Choose automatic continuation on success or manual release. At a manual gate, execution waits after the stage so you can review before proceeding.</li>
          </ul>
          <p className="help-text">Previous stage results and handoff summaries carry forward automatically. You need not repeat background.</p>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-commands" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><SquareSlash size={20} /></div>
        <div><h2>Instructions and skills</h2><p>Maintain reusable slash commands and prompt snippets and reference locally discovered skill descriptions.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Custom commands</h3>
          <ul className="help-list">
            <li>Expand Execution in the sidebar and open Instructions &amp; skills. Switch among Commands, Skills and MCP at the top. On Commands filter global or project entries beside New command. Separate cards group global and individual project scopes. Create with New command, click a card to edit, use the right switch to disable or enable and the delete icon to remove.</li>
            <li>MCP describes OctoDay’s local read-only service. Expand each tool for parameters, results, limits and a sample call. Copy prompts such as finding this iteration’s designs. Replace sample paths and IDs with real values.</li>
            <li>Expand Built-in rules (read-only) to see the defaults. Select Edit instructions, add up to 4,000 characters and save to append them to the rules. Select Restore defaults and save to clear your additions. Copy full instructions includes both parts. All projects in this data directory share the instructions. Omit secrets and project-specific information.</li>
            <li>Open Setup guide and select the workspace and iteration in the project’s Shared context. Cursor and Claude Code support automatic setup. For Codex, use Generate MCP configuration for manual setup. Reconnect or start a new session after changes and replace any manually pasted copies. Call <code>get_workspace_context</code> to verify the project and iteration. Instructions do not change access permissions.</li>
            <li>The command name follows <code>/</code> in the input. Use lowercase letters, numbers and hyphens, without leading or trailing hyphens. Prompt text is required. Optional descriptions appear in the list.</li>
            <li>Choose global or a specific project. Within a project, matching project commands override global ones, which override built-ins. Duplicate names within one scope are disallowed. Disabled commands are ignored.</li>
            <li>Saving rejects prompt bodies over 6,000 characters so stored text reaches the executor without truncation.</li>
            <li>Initial setup creates global <code>/fix</code>, <code>/assess</code> and <code>/is-ready</code>. Edit, disable or delete them; deletion is permanent across initialization. The assessment command evaluates the parameter content across feasibility, cost, necessity and benefit, with evidence, risks and recommendations. <code>/is-ready</code> runs a read-only check before edits or modifications: a non-<code>main</code> branch is compared with <code>main</code>, <code>main</code> is compared with <code>origin/main</code>, and the working tree is checked for cleanliness. If either check fails or cannot be confirmed, stop and report the reason; continue the rest of the authorized work only after both checks pass. The command does not fetch, merge, commit or clean existing changes.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Local skills</h3>
          <ul className="help-list">
            <li>Skills group by source. Home directory skills appear under User, unassigned manually registered global directories under System and project skills under project icon and name. Pages, input menus and previews show skill names and available titles without <code>/</code>. Command lists show name, description and labels without <code>/</code>. Instructions &amp; skills automatically scans project and home directories under <code>.claude/skills</code>, <code>.agents/skills</code>, <code>.codex/skills</code>, <code>.cursor/skills</code> and <code>.opencode/skills</code>. Skill subdirectories require <code>SKILL.md</code> for name and description. Names normalize to lowercase letters, numbers and hyphens. Project skills belong to that project and home skills work across projects.</li>
            <li>Skills are read-only and source files stay in place unchanged. Click a card for full description, source path and SKILL.md contents. The icon beside the path opens SKILL.md with the local default application, requiring a desktop environment. The card’s right switch disables or re-enables a skill. Disabled skills leave resolution and new <code>/</code> menus. Descriptions show up to two lines; hover for the full text. Refresh scan rereads directories. Descriptions over 1024 characters show a truncation warning on cards and in previews; hover the label or open the preview for the limit.</li>
            <li>Missing, denied or unreadable directories leave other scans unaffected. The page lists inaccessible directories.</li>
            <li>Skill expansion includes only name, description and source path. <strong>SKILL.md text is never inlined</strong>. Agents read it from the path when needed. Full previews load on demand for local viewing only and stay out of task submissions. Descriptions over 1024 characters are truncated with a preview warning.</li>
            <li>Local executors generally read skill paths directly. Uncertain readability allows sending with a warning in preview and the injected section that only the description may be available.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Scan directories and name conflicts</h3>
          <ul className="help-list">
            <li>Manage directories shows manual registrations and automatic directories with discovered skills, hiding empty automatic directories. Project groups summarize directory count, skill count, latest scan and status. Directories with skills list their names.</li>
            <li>Register a directory by entering the absolute path containing skill subfolders or browsing local folders. Optionally associate a project. Associated directories resolve only there and override global skills. Others work everywhere. Registering, disabling or removing manual directories immediately rescans and updates groups and the <code>/</code> menu.</li>
            <li>Refresh scan reads changes in manual and automatic directories. Disable, enable or remove individual manual directories in the dialog. Removal only unregisters the path, leaving directories and files untouched. Project and home directories manage automatic scanning.</li>
            <li>Name conflicts shows resolution globally and per project. Active indicates the chosen entry and overridden indicates an unused one. Disabled commands, skills and manual directories are ignored. With no conflicts a single collapsed row expands for details.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Prompt text and arguments</h3>
          <ul className="help-list">
            <li>Commands expand to full prompt text. Include the <code>{'{{input}}'}</code> placeholder once to replace it with the arguments after <code>/name</code>. Without arguments the placeholder disappears.</li>
            <li>Without <code>{'{{input}}'}</code>, arguments follow the body after a blank line. Only the current line contributes arguments, never the next.</li>
            <li>Arguments run from after <code>/name</code> until the line end, the next enabled command or an inline image. Text on the same line after an image becomes regular message text. Skills occupy only <code>/name</code> and do not treat the rest of the line as arguments.</li>
            <li>Separate commands and arguments with spaces, full-width spaces or tabs. To mention a command without invoking it, type <code>\/fix</code>. The backslash is removed when sent. In <code>/assess “Compare /is-ready and /fix”</code> only the first command expands and the quotes stay in the argument. Use straight single or double quotes, curly quotes or Chinese corner brackets. An open quote protects text until the line ends or an image appears.</li>
            <li>Inline code in backticks and fenced blocks using at least three backticks or tildes are sent unchanged. Commands and skills inside them do not expand. Unclosed blocks extend to the end of the input. Spaces inside the placeholder are allowed, for example <code>{'{{ input }}'}</code>. Dollar signs in arguments are preserved.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Use slash commands in input</h3>
          <ul className="help-list">
            <li>Type <code>/</code> at line start or after whitespace to open a menu near the caret. It opens upward if space below is limited. Entries group by project commands, global commands, local skills and built-ins. Filter by name, description or skill title. Use arrows to select, Enter or Tab to insert and Esc to close. Chinese input method composition suppresses the menu.</li>
            <li>Inserted commands remain tokens in the body. Enter arguments on the same line. Backspace after a token or Delete before it removes the command and retains arguments. New tasks, continuations, read-only tasks and the composer support <code>/</code> commands.</li>
            <li>Hover over a command or its highlighted arguments to preview the match and injected text. Moving away closes it. In rich text inputs arguments share the command background color, and hovering them notes that all highlighted text is treated as arguments. Skills show source paths and warnings for truncation or possible access issues. Unknown <code>/xxx</code> passes through as plain text with a notice below the input; unregistered text inside arguments is not reported.</li>
            <li>Tasks and additional messages place commands in a separate emphasis and additions section. Optional skills have their own section. Goals and messages retain text and links following skill tokens. Additional messages with skills use a separate user message section. Snapshots retain original input.</li>
            <li>Skills offer optional methods. Executors decide based on goals and materials. They may skip unrelated skills or missing prerequisites without asking or interrupting solely because a skill was selected.</li>
            <li>Every task and additional message saves its expansion snapshot. Editing, disabling or deleting commands leaves existing tasks, history and retries unchanged. Editing an unstarted task regenerates its snapshot at start using current definitions. Resolution occurs once on sending. Later edits cannot change sent content.</li>
            <li>Commands reuse agent prompt text without changing executors, read-only boundaries, permission modes or pipeline stages. Expanded text is sent with the task to the chosen local executor.</li>
          </ul>
          <p className="help-text">Resolution uses the task project. Project commands override global commands, followed by scanned skills and built-ins. Project skills override user and unassigned manual directory skills. Ties follow scan or registration order. Skills inject only name, description and source path into goals or messages, leaving executors, read-only boundaries, permissions and stages unchanged.</p>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-optimizer" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Sparkles size={20} /></div>
        <div><h2>Prompts and optimization</h2><p>Manage task and stage prompts and decide when to optimize, try or set defaults.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Edit prompt templates and restore defaults</h3>
          <ul className="help-list">
            <li>Choose scope and template under Prompt templates on the Prompts page. The current preview can collapse; a chip on the right of its header shows the active source (system default, global default, project override or one-time trial), and expanding shows the effective text in a dedicated preview area. The light-blue Edit prompt button adds requirements. Automatically filled sections use actual task materials.</li>
            <li>General instructions apply to new sessions and test analysis. Image instructions appear only for goals with images. Pipeline stage instructions fill in the stage mode automatically. Manually saved stage text takes precedence over automatic assembly.</li>
            <li>Project settings override global defaults, which fall back to system defaults. Load a previous version for older text or restore defaults. Calendar reports use global prompts.</li>
            <li>Edit the template in Pipeline templates in the sidebar to change an individual stage prompt.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Improve from task results</h3>
          <ul className="help-list">
            <li>Built-in guidance asks for actual screenshot comparison in design work, retesting original scenarios for fixes and distinguishing simulated from real API requests. Continuations preserve confirmed requirements and follow the latest clear goal. Test analysis distinguishes success, failure and incomplete results. Exit codes alone cannot identify individual cases.</li>
            <li>Standalone automatically classified read-only questions usually omit default handoff formatting. Pipelines, continuations, specified types and custom handoff instructions retain it. Without structured records a summary can be extracted from the original reply.</li>
            <li>Historical provider API task examples show all tools. Actual task previews and execution provide only linked material tools when project file access is disabled. With access, read-only stages offer reads only and development mode adds writes.</li>
            <li>Built-in polishing preserves scope, numbers and confirmation conditions. Calendar summaries distinguish plans, execution and acceptance. Experience extraction merges repeated practices and skips unverifiable conflicting conclusions.</li>
            <li>Template versions are fixed at task start and carry through subsequent stages. Retry independently offers the latest templates. Manual stage text saved before start takes priority.</li>
            <li>Select a stage and attempt in Task context for actual sent text; historical provider API tasks also show system instructions. Choose Improve task body or a related action beside Prompt sent to agent to open the template used, preview a draft and set project or global defaults. Historical sent text stays available.</li>
            <li>Try and retry once immediately retries with the draft for this attempt alone. With optimization enabled, ask AI to edit using feedback and output excerpts. Generation sends the text, feedback and entered examples to the chosen executor. Replace the draft with a suggestion to save as default or try once.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Enable prompt optimization</h3>
          <ul className="help-list">
            <li>On Prompts choose an executor under prompt optimization and enable it, then save the card with Save optimizer settings. Use a local CLI or provider API. Manage provider models and keys in Engines &amp; APIs.</li>
            <li>Deleting the active API disables optimization. Choose another executor and enable it again.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Optimize a goal or individual prompt</h3>
          <ul className="help-list">
            <li><strong>Optimize task goal</strong>. During creation or editing click Optimize goal on the right of the goal label. Only the goal and type are sent, excluding project and resource content. Hovering the button shows the scope and character limit.</li>
            <li><strong>Optimize stage prompt</strong>. Before starting choose Optimize prompt in Task context’s prompt editor. This sends the current body, potentially including project background and resources. Verify executor access first.</li>
            <li>Both generate suggestions first. Apply the result or suggestion to replace the original. Otherwise it stays unchanged. Each operation accepts up to 12,000 characters.</li>
          </ul>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-experience" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Lightbulb size={20} /></div>
        <div><h2>Memory and learning</h2><p>Manage project memories for later tasks based on applicability.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Record and manage project memories</h3>
          <ul className="help-list">
            <li>Open Project memory beside project background for current project and iteration memories. Alternatively open the library from Memory &amp; learning and filter by project, type and status. Existing experience and sources remain.</li>
            <li>Choose Add memory and select a project, or expand an execution round and choose Remember this beside a goal or result; supplements can also be remembered individually. The dialog separates the original message from an editable confirmed excerpt and saves only confirmed text. Enter optional triggers and restrict iteration messages to their source iteration if desired. It shows the project or iteration scope and when the entry takes effect. After saving, the original place shows the target scope, status and effective timing with View saved entry and View source links; business facts note that review remains. Duplicate saves create nothing new and exact matches offer View existing entry without attributing the existing entry to this source. Cancellation, invalidation or save failure keeps the original task and message.</li>
            <li>Manually confirmed experience, preferences and past decisions activate immediately for local tasks within existing matching and budget rules. Business facts await confirmation and conversion to resources. Record decisions with reasons. Editing active decision text can supersede the previous version, accessible only under superseded decisions. Converted memories distinguish converted to pending resource from converted to confirmed resource at the bottom of the card and open the original resource for status review.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Extract and review experience</h3>
          <ul className="help-list">
            <li>For eligible completed tasks open Task execution → More actions → Extract experience. Select any finished round in the current conversation, including continuations. Entire task covers only the current submission. Enter manually or generate suggestions with an executor, then adjust scope and submit.</li>
            <li>Suggestions combine agent progress messages and the final summary for the selected round to identify practices supported by actual results. Authorize transmission of trimmed records before cloud generation. Cloud models through local CLIs and direct provider APIs follow the same sharing rules.</li>
            <li>Expand applicability when reviewing or editing to enter business module, full stage name, triggers and exclusions. Modules match names in the goal or related resources. Comma-separated phrases match goals, custom titles, notes, scope and requirements. All conditions must hold. Any exclusion skips the entry. Blanks impose no limit. Changing conditions versions the content, isolating new versions from older feedback.</li>
            <li>Local tasks keep only one general experience lacking type, module, stage and trigger constraints, related text and positive feedback. Near-identical punctuation and whitespace variants count once. No experience is selected if none qualifies.</li>
            <li>Describe triggers, actions and verification for a class of problems. Keep specific campaign names, entry points and pages in source records.</li>
            <li>When editing or extracting, choose all task types or a preset under applicable type. For custom tasks select custom type and enter its exact name.</li>
            <li>Memory &amp; learning manages project, iteration and cross-project experience. A +N badge counts all pending memories and updates after review or dismissal. Action buttons in the top-right corner of each memory card show icons only and stay subdued until the card is hovered or receives keyboard focus; hover to see their names. Edit, ignore or disable memories; disabling uses the warning tone while red is reserved for deletion. Delete pending, ignored or disabled memories directly with the top-right delete icon. Disable active memories first. Historical tasks retain the content used.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Review knowledge updates</h3>
          <ul className="help-list">
            <li>Select pending confirmation in Memory &amp; learning → Library. Automatic scanning attempts to distinguish experience, user preferences, previous decisions and business facts. Decisions need manual confirmation. Scanning identifies applicability and fills modules, stages, triggers and exclusions from sources. Use the edit icon in the top-right corner of the card to change type or conditions. Leave unsupported conditions blank.</li>
            <li>Automatically extracted preferences require user statements from at least two independent task chains. Once confirmed and enabled, they apply conditionally only within the designated project or iteration. One-off instructions or agent self-reports alone cannot establish a lasting preference.</li>
            <li>Business facts never become automatic execution rules. Verify the source and use the convert-to-pending-resource icon in the top-right corner of the card. The dialog lists existing resources and links in the legal scope, supports editing the original source and explains the destination scope, pending status and next steps. Enter name, text and optional fact ID. Confirmation adds a pending text requirement in the original scope, excluding provider transmission by default. The original suggestion moves to Ignored with its source. Open pending resource from the receipt to review versions in project or iteration resources before confirming, replacing or disabling.</li>
            <li>Memory type chips use soft tints to distinguish execution lessons, business facts, user preferences and past decisions, while scope and task type remain neutral. All-zero feedback counts use lighter styling. Knowledge update suggestions keep extra spacing and a subtle border as a separate review area.</li>
            <li>Expand knowledge update suggestions to compare similar pending and active entries. Text overlap, numbers and negations detect only some conflicts. Compare and merge similar experiences with matching project, iteration, type and conditions. Edit and confirm the merged text. The first retains its status with a new version, the second becomes disabled and both sources remain. Old feedback stays separate. Opposing rules found together stay pending for individual review.</li>
            <li>At least two Not applicable ratings exceeding Helpful ratings on the current version prompt review. Edit triggers or disable in Active. Suggestions never automatically edit or delete memories.</li>
            <li>Expand Usage history on a memory card. Matched and sent counts are distinct tasks for the current content version. Sent means the submitted prompt included text or an excerpt. Inheritance, omission and unknown historical records do not count as new sends. This does not prove that the executor used the rule. Pages of 20 attempts include older versions and retries. Open a task to inspect its context. Archived tasks retain history, while deleted tasks drop out.</li>
            <li>Filter the library by possible conflicts, negative feedback, last sent over 90 days ago, merged or superseded decisions, archived or deleted sources, or no recorded sends. Status, type and scope filters still apply. In task context, View memory opens the current entry for editing, scope changes or disabling. Feedback applies to that task and content version. It does not automatically change a rule.</li>
            <li>Filter by project above for resource suggestions from its latest 100 completed unarchived records. Two independent chains reading the same pair suggest a link. Tasks reading over 12 items at once are excluded from pairing. Two chains missing review or three reading with linked acceptance passed suggest key status. Confirm Apply suggestion to activate. If acceptance flags outdated evidence, open the resource for manual review.</li>
            <li>Reuse suggestions in task details only point out user supplements or similar requirements repeated across independent task chains in the same project. Project-wide rules can apply across iterations; iteration-scoped rules stay in their source iteration, and saving into another iteration or widening to a project rule requires explicit confirmation, never automatic scope expansion. Cross-iteration suggestions show the source iteration, current task iteration and target save scope. Business facts still require confirmation after saving. Existing active knowledge is linked for viewing first; disabled, ignored, archived or retired knowledge is never re-enabled automatically, and similar content distinguishes existing knowledge, changed content and conflicts. Conflicts require owner confirmation before updating. Updating existing knowledge requires the same applicable scope and knowledge category and binds to the current revision; if another window already changed it, the latest content and the proposal are shown and the update writes only after reconfirmation, never overwriting the latest edit. Incompatible updates are rejected and keep the original content, type, scope and status unchanged; the suggestion can be saved as new knowledge in the appropriate scope, and business facts still require confirmation after saving. You can inspect sources, save as project knowledge, use only in the current iteration, copy to the current iteration, update existing knowledge, mark as this-task-only or ignore. Ignore and only-once are recorded separately; the same evidence does not prompt again, continuations and retries are not double-counted, and source links locate the specific turn and original supplement index. Suggestions use only existing local data, call no model and add no required step.</li>
            <li>Knowledge maintenance suggestions list actionable resource and memory issues by actual impact. Supported actions are view and edit, view memory, ignore, or manually recheck local paths and online resources. They never access protected online pages automatically and never modify or delete knowledge automatically. Scope is filtered consistently across project-common, current iteration and whole-project views, so memories from other iterations do not leak into the current iteration. Highly similar memories and grouped conflicts merge into one suggestion that preserves member counts and evidence for expansion. A limited page is shown by default in stable impact order, with more loaded on demand. Ignored items stay hidden until evidence changes, and healthy projects get no extra reminders.</li>
            <li>Reuse and supplementation metrics in Task quality show repeated supplement chains, goal-only first-review pass, linked-material reuse, delivered but first-review failed, post-correction retest, preparation cost and user maintenance cost. Repeated supplements are calculated from experience revision history available at the chain’s first actual execution (the root task’s first attempt): first introduction is not repeated, and later saves, edits, retries or continuations never rewrite past results. Control messages are excluded; known omission or unverified follow-through, delivered with explicit acceptance failure, wrong scope, disabled or expired, text-similar candidates only, new requirements and insufficient history are counted separately, with similar candidates kept apart from reliable matches. Delivered-not-followed requires first-attempt delivery plus explicit acceptance failure; delivery alone never implies the model understood, and old records without an actual start time stay unknown. Each metric lists numerator, denominator, unknowns and source; without evidence it shows No data, insufficient history is marked unknown, and maintenance time is not collected and remains unknown.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Configure and run automatic summaries</h3>
          <ul className="help-list">
            <li>Open automatic summary configuration, choose a default agent or API and click Test on the right. Testing, Unconfirmed and Test failed appear as button text, while Test passed appears as a green check mark; the result resets to Test after 3 seconds, and a reason appears below only when confirmation fails or the test fails. Checks match Engines &amp; APIs. Local agents check connectivity and authentication in the default workbench directory. Provider APIs check model response. Defaults scan every 24 hours looking back 30 days. Disabling summaries keeps active experience in use.</li>
            <li>In Projects to scan, every project card shows its icon, name and a Scope dropdown for scanning the whole project or one iteration. Click the card to select or deselect it; changing the scope on an unselected card selects that project. Deselecting the last selected project turns automatic summaries off. With a provider API or cloud inference, the cloud sending scope is explained once below the project section title, and each card can allow sending to the cloud model separately.</li>
            <li>After saving a working default executor and scan scope, click Run beside configuration for an immediate batch of new tasks. Manual and automatic scans share configuration and progress. Manual execution works with automation off but is disabled during tasks or scans.</li>
            <li>Invalid scan formats retry once automatically. If still unreadable, check the default executor or change models and run again.</li>
            <li>While idle, OctoDay batches newly finished tasks. User corrections across conversations may corroborate each other. Clear project experience without detected guidance conflicts may activate automatically. Review cross-project suggestions and cases requiring judgment in pending confirmation.</li>
            <li>Automatic scanning and in-task extraction share agent progress, summaries and credential filtering rules. Individual results and agent-reported verification can create pending memories. Automatic activation requires independent evidence. Existing project cloud scanning permission also covers historical tasks using ordinary experience. Suspected credentials are filtered before sending. Explicitly local or restricted materials and associated agent messages stay in local inference.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>How experience enters tasks and sharing</h3>
          <ul className="help-list">
            <li>Local agents select experience at stage start using scope and feedback within prompt length and item budgets. Task context retains versions and accepts Helpful or Not applicable ratings. Feedback primarily affects this project and execution’s main type. Automatic tasks use the recorded execution type. Missing historical types count as unknown. Negative feedback on other types cannot disable recommendations here. Custom prompts run as saved.</li>
            <li>Extraction favors manual task type, otherwise the type recorded during execution. Open Task context in details for selected versions and reasons, plus reasons other memories were omitted. Unselected bodies stay out of the prompt.</li>
            <li>Local automatic prompts use the latest 100 completed unarchived project records, limited to the current iteration for iteration tasks. Exclude the current chain and compare matching task types and experience versions. Among records using just one experience, priority drops slightly if two independent chains share an explicit first acceptance issue and that version’s first pass rate is at most half. New requirements and other reasons do not qualify. Scans also exclude targeted continuations for new requirements from user corrections. Rewritten versions accumulate fresh evidence.</li>
            <li>Existing and new engines default to cloud or unknown inference. Once you verify that models and tools process data locally, edit the engine under Engines &amp; APIs and set experience extraction inference to local. This determines materials prepared for extraction and scanning.</li>
            <li>Experience accompanies local workbench agent context. Historical provider API stages and shared workspace task reads omit related handoff content. Manual Markdown handoff exports can include related output by choice.</li>
          </ul>
        </section>
      </div>
    </section>

    <section className="panel help-section" id="help-data" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Database size={20} /></div>
        <div><h2>Data, preferences and maintenance</h2><p>Manage local data locations, backup, recovery and appearance.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Concurrent edits when saving</h3>
          <p className="help-text">When you save a project, iteration, resource, pipeline template, local agent configuration or regular plan item, OctoDay compares it with the version you opened. Changes to separate fields merge automatically. For each conflicting field choose your input or the latest saved value. Cancel saving to keep editing. Project background fields, iteration schedules and template stages each count as a single unit. Conflicting calendar edits to an iteration schedule prompt a review. When editing agent guidance separately, changes to the guidance or project directory block saving and preserve your input.</p>
        </section>
        <section className="help-subsection">
          <h3>Interface language</h3>
          <ul className="help-list">
            <li>System → Preferences → Appearance → Interface language follows browser preferences in order by default, falling back to Simplified Chinese if none match. Select English or 简体中文 manually and click Save settings. From Chinese, open 系统设置 → 偏好设置 → 外观 → 界面语言 and click 保存配置. Restore defaults and save to follow the browser again. Switching leaves project materials, history and agent execution language unchanged.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Data directory</h3>
          <ul className="help-list">
            <li>workbench.sqlite stores projects, iterations, resources, tasks and events. workbench.sqlite.key stores the encryption key for accounts and API keys.</li>
            <li>Create consistent backups in Backup and restore while running. Stop the service before manual copying and keep the database with its matching key. Copy the preferences file as well to retain interface settings.</li>
            <li>Wait for tasks and saves to finish, choose a new data directory in Storage and save settings. The save button is unavailable until the directory changes. Continue once Saved appears. Current data is copied to the new directory and the old directory remains intact.</li>
            <li>Only one OctoDay service can use a data directory at a time.</li>
            <li>Completed task raw events, agent text chunks and tool events use lossless block compression. Opening the directory after upgrade processes older records. Full output and raw payloads remain in task details.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Storage management</h3>
          <ul className="help-list">
            <li>In Storage → Backup and restore create a backup and choose a destination. OctoDay creates a separate directory containing database, existing credential key, preferences and verification manifest. Keep it private because it contains local credentials.</li>
            <li>Prepare a recovery copy, selecting the backup directory and then the copy destination. After verification review project, task, pipeline template and credential counts. To use the copy, point <code>OCTODAY_PREFERENCES_FILE</code> at the indicated preferences file and start OctoDay yourself. Preparation keeps the current data directory active.</li>
            <li>Open Storage management in Storage to check database, write log and reusable internal space. Select categories, clean selected data and confirm. Only completed tasks are affected. Confirmed cleanup is irreversible.</li>
            <li>Use Analyze projects at the right of the Storage management title to view content sizes of task records, logs, images and diff previews by project, including archives and grouping continuations as one task. Totals exclude configuration, indexes and database overhead. Select cleanup categories to preview totals across all projects. Actual reclaimed space depends on compaction.</li>
            <li>Clearing raw debug logs preserves task text, tools and logs, conversation rounds and usage. Clearing file diff previews retains changed file lists but removes text diffs.</li>
            <li>SQLite reuses freed space first. After tasks finish, reclaim disk space to compact and shrink the database. Alternatively exit OctoDay and run <code>pnpm octoday storage:compact</code> in the project directory for before and after sizes.</li>
          </ul>
        </section>
        <section className="help-subsection">
          <h3>Refresh and connection</h3>
          <p className="help-text">In the foreground, running task counts, pending memories and schedule summaries refresh together. Project materials and preferences load initially, on return and periodically. Saving updates related data. Individual refresh failures show module errors while retaining loaded content. Background tabs pause polling but task details continue receiving live output.</p>        </section>
        <section className="help-subsection">
          <h3>Preferences</h3>

          <div className="help-table-wrap">
            <table className="help-table">
              <thead><tr><th scope="col">Preference</th><th scope="col">Effect</th></tr></thead>
              <tbody>
                <tr><td>Data directory</td><td>Database and key location. Switch in Storage.</td></tr>
                <tr><td>Default engine</td><td>Used for new tasks without a chosen executor. Leave blank for automatic selection.</td></tr>
                <tr><td>Default task type</td><td>Preselection for new tasks. Leave blank for agent judgment.</td></tr>
                <tr><td>Recent task count</td><td>Entries on the project overview, project and iteration pages, 1 to 30, default 5.</td></tr>
                <tr><td>Follow latest output on open</td><td>Opening a running task scrolls execution to the newest content.</td></tr>
                <tr><td>Appearance</td><td>Theme choices are System, light or dark and preview immediately; interface language choices are Follow browser, 简体中文 or English and apply after saving.</td></tr>
              </tbody>
            </table>
          </div>
        </section>
        <section className="help-subsection">
          <h3>Interface fonts</h3>
          <p className="help-text">See About in the sidebar for fonts and licensing. Body text uses HarmonyOS Sans on the workbench, the standalone Todo page, and collaborator pages (served from bundled subsets by the local collaboration service without external font requests). Code and logs prefer Consolas among system monospace fonts.</p>
        </section>

      </div>
    </section>

    <section className="panel help-section" id="help-faq" tabIndex={-1}>
      <div className="panel-header"><div className="icon-heading"><div className="section-icon"><BookOpen size={20} /></div>
        <div><h2>Frequently asked questions</h2><p>Troubleshoot execution, materials, schedules and archives by symptom.</p></div></div></div>
      <div className="help-body">
        <section className="help-subsection">
          <h3>Execution and connections</h3>
          <div className="help-faq">
            <details><DisclosureSummary>Where did running tasks go after restart?</DisclosureSummary><p>Unfinished tasks become interrupted. Review recovery details and retained messages in Resume interrupted task, then resume the session, start via handoff or retry the original stage.</p></details>
            <details><DisclosureSummary>Why does the workbench show signed out after terminal login?</DisclosureSummary><p>Compare CLI paths, startup environment and CODEX_HOME. After PATH changes restart from the corresponding terminal. For custom installations enter the complete executable path under Engines &amp; APIs.</p></details>
            <details><DisclosureSummary>Why didn’t a new task start immediately?</DisclosureSummary><p>Regular tasks wait for regular work in overlapping directories. Run now and confirm risks for concurrent changes. Read-only tasks skip directory waits. Resuming the same agent session still requires waiting.</p></details>
            <details><DisclosureSummary>Why did the agent miss recently edited materials?</DisclosureSummary><p>Tasks use background and resources at start. Pending details show differences since saving. Active runs retain their snapshot. After stage failure retry using the latest project, iteration and resources.</p></details>
            <details><DisclosureSummary>Why did prompt optimization turn off?</DisclosureSummary><p>Deleting its provider API disables optimization and clears the executor. Configure the API again and re-enable optimization.</p></details>
          </div>
        </section>
        <section className="help-subsection">
          <h3>Archives and plans</h3>
          <div className="help-faq">
            <details><DisclosureSummary>Why can’t I archive a task?</DisclosureSummary><p>Execution must have been initiated and ended. Pending and running tasks cannot archive. Delete unstarted tasks directly in details or start and stop before archiving. Archive continuations together in history.</p></details>
            <details><DisclosureSummary>What if asked to restore an archived project or iteration first?</DisclosureSummary><p>Check archive origin in history or details and restore the corresponding project or iteration. If archived independently, restore the project first and then the iteration.</p></details>
            <details><DisclosureSummary>How do archiving and deletion differ?</DisclosureSummary><p>Archiving preserves content for restoration anytime. Permanently delete an archived conversation in history. Archived projects support permanent deletion after a second confirmation, including iterations, task records and materials.</p></details>
            <details><DisclosureSummary>Why is Start or Complete unavailable?</DisclosureSummary><p>Start requires an unstarted plan and Complete requires an ongoing one. Only ongoing plans past their end become overdue and support extending to today. Unstarted plans retain their state past the end. Starting moves a past end date to today.</p></details>
          </div>
        </section>
        <section className="help-subsection">
          <h3>Maintenance and development checks</h3>
          <div className="help-faq">
            <details><DisclosureSummary>How can I repeat release checks with real executors?</DisclosureSummary><p>With the workbench running, use <code>node scripts/release-smoke.ts</code> from the project directory to check Codex and Cursor connections. Add <code>--execute</code> for full checks with synthetic materials. Successful regression projects archive automatically.</p><p>Run <code>node scripts/release-baseline.ts</code> to measure backup and recovery with temporary data. Add <code>--run</code> and a task ID for real history size or <code>--workspace</code> and a directory to time actual file checks. Browser first load uses <code>--browser</code> and requires the service to have loaded the release candidate.</p></details>
            <details><DisclosureSummary>Do pages update when I save development changes?</DisclosureSummary><p>With <code>pnpm octoday dev</code>, Vite hot updates the frontend. Saving TypeScript under <code>server/</code> or <code>shared/</code> restarts development services automatically after running and queued tasks finish, then reloads the browser. With <code>pnpm octoday start</code> rebuild and restart after changes.</p></details>
          </div>
        </section>
      </div>
    </section>
  </>
}
