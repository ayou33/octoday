# 引擎 MCP 只读探测

2026-12-30 于 Windows 11、Node 24.15.0 执行第 1 批 E01–E02 核对。

```text
node verification/engine-mcp/probe.mjs
```

脚本先记录本机 CLI 发现结果与版本，然后为本进程及子进程设置临时 `HOME`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`XDG_*`、`CODEX_HOME`、`CLAUDE_CONFIG_DIR`、`CURSOR_CONFIG_DIR` 与临时项目目录，删除凭据类环境变量，再以合成的 stdio MCP 服务（`mcp-fixture.mjs`）和临时项目配置调用真实 CLI 与现有适配器：

- Claude Code：`claude --version`、`mcp list --help`、`auth status`、`mcp list`（空项目、待批准项目、允许配置项目）以及经真实 `claude-agent-acp` 0.118.1 的 `/mcp` 本地查询。
- Cursor：`cursor-agent --version`、`status`、`mcp * --help`、`mcp list`（空项目与项目配置）。
- Codex：`codex --version`、`mcp * --help`、`login status`、`mcp list`，以及通过现有 `createCodexAdapter` 连接真实 app-server 的 `config/read`、只读临时线程与 `mcpServerStatus/list`。
- 未安装的候选引擎只记录发现失败，不安装或下载软件。

输出仅包含版本、计数、状态类别与布尔判断；不记录原始协议输出、用户配置、服务名或授权地址。脚本不登录、不发起模型轮次，也不修改用户目录、信任或授权。未覆盖真实 OAuth 授权与目录信任确认；结果见[模块说明](../../docs/features/engine-mcp/README.md)。

## 第 2 批候选引擎复核（2026-12-30）

在同一 Windows 11、Node 24.15.0 主机上仅调用现有 `findExecutable` 做只读发现（覆盖 `PATH`、`~/.local/bin`、`~/.opencode/bin`、`%APPDATA%\npm`、WinGet Links、`%LOCALAPPDATA%\cursor-agent` 与 `%LOCALAPPDATA%\agy\bin`），不安装或下载软件，不登录，不修改用户配置、信任或账户：

- OpenCode：未发现 `opencode` CLI。
- GitHub Copilot：未发现 `copilot` CLI。
- Antigravity：未发现 `agy` CLI（本机仍只有桌面应用）。

没有可靠 CLI 输出和真实版本依据，三者保持未知，未新增适配器、一键授权入口或全局信任修改。复核未创建持久化文件。
