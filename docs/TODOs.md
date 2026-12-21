# 本机引擎的目录信任与 MCP 管理

## 目标与优先级

用户选择一个引擎配置和工作目录后，应能回答三个问题：这个引擎能否在这里启动？目标 MCP 服务是否可用？如果不可用，需要在哪里处理？

**先统一状态展示和操作入口，再按引擎接入已验证的能力。** 第一批保留 Cursor 全部行为，接入 Codex 的 MCP 查询和授权。目录信任单独验证，缺少可信信号时仍可交付 MCP 管理。

## 当前基线

- [x] Cursor 支持单目录查询、登录、授权后复查。服务需要授权、待批准加载、已禁用和连接失败分别显示。见 [服务端实现](../server/executors/local/cursor-mcp.ts) 和 [管理弹窗](../src/config/EngineMcpDialog.tsx)。
- [x] [项目概览](../src/config/EngineMcpOverview.tsx)支持按服务筛选、仅看异常、单行检查、批量刷新和取消。默认排除归档项目，每批最多同时检查两个项目。概览读取服务端内存缓存，服务重启后清空。
- [x] Cursor 通过未附加信任参数的 ACP 会话检查目录。执行时若收到当前目录的信任请求，任务暂停，用户确认后仅为本次启动传入 `--trust`。拒绝则停止。见 [连接检查](../server/executors/local/connections.ts)、[ACP 适配](../server/executors/local/transports/acp.ts) 和 [任务工作流](../server/run/workflow.ts)。
- [x] [引擎页](../src/config/EnginesView.tsx)、[HTTP 路由](../server/http/api.ts)和任务确认已使用共用能力与[状态类型](../shared/engine-mcp.ts)。目前已启用 Cursor、Codex 和 Claude Code 适配器。

## 状态与操作约定

| 检查项 | 可展示的事实 | 下一步 |
| --- | --- | --- |
| 引擎连接 | CLI 是否可用、账户登录状态、会话能否建立 | 沿用「检查连接」和引擎登录指引 |
| 目录信任 | 尚未检查、已信任、需确认信任、未知、不适用 | 给出证据、检查时间和处理位置。仅在引擎明确请求时提供确认 |
| 项目配置 | 已加载、因未信任被跳过、无法判断 | 引擎明确报告跳过时提示影响及恢复方法 |
| MCP 服务 | 已就绪、需要授权、待批准加载、已禁用、加载中、连接失败、未知 | 按服务提供授权、手动指引或复查 |

- 没有检查记录显示「尚未检查」。已检查但证据不足显示「未知」。确认没有该机制才显示「不适用」。引擎版本缺少查询接口时标明「不支持查询」。
- 只有完整列举成功后才能把缺失的服务标为「未配置」。分页中断、配置被跳过和查询失败均保留原因。目录需确认与服务已就绪可以同时成立。
- 把当前 Cursor 的「已信任」解释限定在本次检查可直接建立会话。其他引擎不能用会话成功、工具自动批准或 MCP 登录成功推断目录可信。
- 同一服务在不同引擎、配置、目录下的有效状态分别检查。授权范围按引擎实际报告展示，无法确定时明确标注。共享账户完成授权后，其他受影响目录标记待复查，不能批量改成已就绪。

## P0 · 已完成共用能力与 Cursor 迁移

- [x] [引擎定义](../shared/engines.ts)分别声明目录检查、手动信任、服务列举、授权和重载。[服务端](../server/executors/local/engine-mcp.ts)按适配器分派。Cursor 根据 CLI 的实际列表与服务标识开放授权，重载仍需手动处理。未接入的引擎不显示管理入口。
- [x] 保留[接口](development.md)的缓存读取、查询及登录行为。连接检查和概览共用[目录判断](../server/executors/local/directory-trust.ts)。信任和服务分别记录时间与失败原因，部分列表不推断缺项。
- [x] 缓存按数据目录、引擎配置、实际 CLI、身份与配置环境、项目和实际目录隔离。授权时复核范围与服务，取消和迟到的结果不能覆盖新检查。
- [x] 单目录与概览都可切换支持查询的配置。任务上下文标明实际目录，worktree 不继承根目录的信任结论。
- [x] 新确认使用 `directoryTrust` 并携带引擎，兼容历史 `cursorTrust`。仅响应明确协议请求，确认前后复核目录，拒绝、停止、过期、目录替换和重复请求均不放行。

**验证范围** 已用模拟 CLI、协议响应及隔离浏览器服务验证 Cursor 行为和多配置隔离，见[能力与缓存测试](../tests/engine-mcp.test.ts)及下方回归清单。Codex 实测结果见 P1。

## P1 · 已完成 Codex App Server 接入

- [x] [Codex 适配器](../server/executors/local/codex-mcp.ts)沿用本机 CLI 发现、工作目录与 `CODEX_HOME`，以临时只读线程检查，不发送任务消息。入口为「引擎与 API → Codex → 管理 MCP」。
- [x] 用线程 ID 调用 `mcpServerStatus/list` 并遍历分页。分别展示认证、工具数量和状态。仅能读取全局列表、范围不明、分页中断或配置被跳过时保留可见服务，不把缺项当作未配置。无工具时即使已认证也不判就绪。
- [x] 同一连接发起 `mcpServer/oauth/login` 并匹配 `mcpServer/oauthLogin/completed`。复核服务、线程及登录标识，完成后尝试 `config/mcpServer/reload`，用新临时线程复查。超时、取消、错误和旧版不支持均可刷新重试，手动路径为 `codex mcp login <服务名>`。已有任务需要时另开会话。
- [x] 「检查连接」和 MCP 管理共用 `config/read` 诊断。分别展示明确的信任设置和项目配置层加载状态。无可靠证据时显示未知，指引到 Codex 原生设置处理。OctoDay 不写入信任、不调整任务沙箱和审批。

**本机验证** 使用 Windows Codex CLI `0.179.0-alpha.5.1`、两套独立的临时目录和 `CODEX_HOME`，每个服务提供一个本地模拟工具。未传线程 ID 时只看到全局服务。传入临时线程 ID 后得到下表结果。两个目录均能建立会话，均接受重载请求。

| 测试目录 | 配置证据 | 实际工具列表 |
| --- | --- | --- |
| alpha | 明确信任，项目层启用，省略 disabledReason | global_alpha、alpha |
| beta | 明确未信任，项目层返回 disabledReason | 仅 global_beta |

**验证边界** [协议和集成测试](../tests/codex-mcp.test.ts)覆盖授权回调错配、超时、取消、旧版本、重载失败、授权后仍无工具和分页中断。[浏览器测试](../tests/browser/codex-mcp.spec.ts)覆盖中英文及窄屏。OAuth 使用模拟回调，未登录真实第三方账户。

协议参考：[Codex App Server](https://developers.openai.com/codex/app-server/) · [项目配置与信任](https://developers.openai.com/codex/config-basic/)

## P2 · 其他引擎逐项验证

### Claude Code 已接入

- [x] [单目录和多项目检查](../server/executors/local/claude-mcp.ts)使用 `claude mcp list`，先核对帮助是否说明待批准和跳过检查行为。检查可能连接已启用的服务。分别显示目录未信任、项目服务待批准和服务认证状态。没有明确授信证据时保留未知。
- [x] 单目录「核对 ACP」需明确确认并复查 CLI。未信任、待批准、CLI 不可用或列表不完整时阻止核对，项目连接检查也跳过建会话。已验证的适配器通过 ACP 初始化、创建临时会话和本地 `/mcp` 查询实际服务与工具数，展示两侧差异。批量检查不建会话。
- [x] 目录信任和项目服务批准交给对应目录中的交互式 `claude`，服务登录和管理使用 `/mcp`。不修改信任文件，不自动授权。见[集成测试](../tests/claude-mcp.test.ts)及[浏览器测试](../tests/browser/claude-mcp.spec.ts)。

**隔离实测** 使用独立配置和两个本地 stdio 服务，用户级与项目级各提供一个工具。直接启动适配器的对照实验仅使用自建服务，没有登录第三方账户。

| 测试目录 | Claude CLI 2.1.353 | 适配器内置 CLI 2.1.347 | claude-agent-acp 0.118.1 的临时会话 |
| --- | --- | --- | --- |
| 未信任且项目服务待批准 | 用户服务跳过，项目服务待批准 | 同左 | 两项均连接，各一个工具 |
| 已信任且已批准 | 两项均连接 | 用户服务跳过，项目服务连接 | 两项均连接，各一个工具 |

因此不能从 ACP 连接成功推断目录已授信。其他适配器版本先保留 CLI 结果，验证其本地命令行为后再开放会话核对。

### 接入顺序

| 顺序 | 引擎 | MCP 管理 | 目录信任 |
| --- | --- | --- | --- |
| 1 | [Claude Code](https://code.claude.com/docs/en/mcp) | 已完成检查、差异提示与手动授权引导 | 已区分信任与项目服务批准 |
| 2 | [OpenCode](https://opencode.ai/docs/cli/) | 验证 `opencode mcp list`、`mcp auth list`、`mcp auth <name>` 的输出及回调 | 区分路径访问权限与工作区信任 |
| 3 | [GitHub Copilot](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference) | 优先验证 `copilot mcp list --json`，交互授权引导至 `/mcp auth` | 分别验证普通 CLI 和 `--acp --stdio` 的信任请求 |
| 4 | [Antigravity](https://antigravity.google/docs/cli/mcp/) | 验证 `agy acp` 可见的服务及认证方式，确认存在稳定入口后接入 | 缺少可靠证据时保留未知 |

**验收**：每个引擎分别记录本机版本、启动方式、检查范围和实测结果。普通 CLI 与任务会话结果不一致时明确提示差异。支持查询即可先交付，只在验证授权流程后开放一键授权。

## 每阶段验证与边界（勾选表示 P0、P1 和 P2 的 Claude Code 已验证，后续阶段重复执行）

- [x] 扩展现有测试：[MCP 管理](../tests/cursor-mcp.test.ts)、[概览](../tests/cursor-mcp-overview.test.ts)、[目录信任](../tests/cursor-trust.test.ts)。补充跨引擎缓存隔离、同名服务、目录变化、授权取消、过期回复及能力降级。
- [x] 复用[单目录](../tests/browser/cursor-mcp.spec.ts)、[多项目](../tests/browser/cursor-mcp-overview.spec.ts)和[任务确认](../tests/browser/cursor-trust.spec.ts)浏览器用例。覆盖中英文、窄屏、切换引擎、刷新和取消，确保状态更新时控件位置稳定、长内容仅在对应区域滚动。
- [x] 同步中英文帮助和接口文档，运行 `pnpm build`、`node --test tests/i18n.test.ts tests/browser/language.spec.ts` 及对应模块测试。使用隔离的测试服务、模拟 CLI 和 RPC，真实引擎验证结果单独记录。
- [x] 仅使用已登记的引擎与目录。授权前复核服务标识与授权范围，避免重复发起。凭据由引擎管理，缓存、日志及历史记录不保留令牌、授权链接或原始诊断输出。

**暂缓**：重复服务检测、合并和删除。保持服务原始标识。当前不扩展厂商 API 的 MCP 执行能力，也不改变 OctoDay 向外部 GUI 共享工作区的配置。
