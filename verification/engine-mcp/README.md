# Engine MCP Read-Only Probe

> Translated from the original Chinese report. Commands, captured output, identifiers, and recorded test names are preserved verbatim.

Batch 1 E01–E02 checks were executed on 2026-12-30 on Windows 11 with Node 24.15.0.

```text
node verification/engine-mcp/probe.mjs
```

The script first records local CLI discovery results and versions, then sets temporary `HOME`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`XDG_*`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `CURSOR_CONFIG_DIR`, and a temporary project directory for this process and its children, removes credential-related environment variables, and then calls the real CLIs and existing adapters with a synthetic stdio MCP server (`mcp-fixture.mjs`) and temporary project configuration:

- Claude Code: `claude --version`, `mcp list --help`, `auth status`, `mcp list` (empty project, pending-approval project, allowed configuration project), and local `/mcp` query through real `claude-agent-acp` 0.118.1.
- Cursor: `cursor-agent --version`, `status`, `mcp * --help`, `mcp list` (empty project and project configuration).
- Codex: `codex --version`, `mcp * --help`, `login status`, `mcp list`, and `config/read`, a read-only temporary thread, and `mcpServerStatus/list` via the existing `createCodexAdapter` connected to the real app-server.
- Candidate engines that are not installed record only discovery failure; no software is installed or downloaded.

Output contains only versions, counts, status categories, and boolean judgments; original protocol output, user configuration, service names, and authorization addresses are not recorded. The script does not log in, initiate model turns, or modify user directories, trust, or authorization. Real OAuth authorization and directory trust confirmation are not covered; see the [module documentation](../../docs/features/engine-mcp/README.md) for results.

## Batch 2 candidate engine re-check (2026-12-30)

On the same Windows 11, Node 24.15.0 host, only the existing `findExecutable` was called for read-only discovery (covering `PATH`, `~/.local/bin`, `~/.opencode/bin`, `%APPDATA%\npm`, WinGet Links, `%LOCALAPPDATA%\cursor-agent`, and `%LOCALAPPDATA%\agy\bin`), without installing or downloading software, logging in, or modifying user configuration, trust, or accounts:

- OpenCode: `opencode` CLI not found.
- GitHub Copilot: `copilot` CLI not found.
- Antigravity: `agy` CLI not found (this machine still has only the desktop application).

Without reliable CLI output and real version evidence, all three remain unknown; no adapters, one-click authorization entry points, or global trust changes were added. The re-check created no persistent files.
