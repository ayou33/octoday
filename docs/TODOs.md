# 本机引擎的目录信任与 MCP 管理

## 目标与优先级

用户选择一个引擎配置和工作目录后，应能回答三个问题：这个引擎能否在这里启动？目标 MCP 服务是否可用？如果不可用，需要在哪里处理？

**先统一状态展示和操作入口，再按引擎接入已验证的能力。** 第一批保留 Cursor 全部行为，接入 Codex 的 MCP 查询和授权。目录信任单独验证，缺少可信信号时仍可交付 MCP 管理。

## 当前基线

- [x] Cursor 支持单目录查询、登录、授权后复查。服务需要授权、待批准加载、已禁用和连接失败分别显示。见 [服务端实现](../server/executors/local/cursor-mcp.ts) 和 [管理弹窗](../src/config/CursorMcpDialog.tsx)。
- [x] [项目概览](../src/config/CursorMcpOverview.tsx)支持按服务筛选、仅看异常、单行检查、批量刷新和取消。默认排除归档项目，每批最多同时检查两个项目。概览读取服务端内存缓存，服务重启后清空。
- [x] Cursor 通过未附加信任参数的 ACP 会话检查目录。执行时若收到当前目录的信任请求，任务暂停，用户确认后仅为本次启动传入 `--trust`。拒绝则停止。见 [连接检查](../server/executors/local/connections.ts)、[ACP 适配](../server/executors/local/transports/acp.ts) 和 [任务工作流](../server/run/workflow.ts)。
- [ ] [引擎页](../src/config/EnginesView.tsx)、[HTTP 路由](../server/http/api.ts)、[状态类型](../shared/cursor-mcp.ts)和任务审批目前直接依赖 Cursor。其他引擎尚未接入这套管理流程。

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

## P0 · 提取共用能力，保持 Cursor 行为

- [ ] 在[引擎定义](../shared/engines.ts)和[本机执行器](../server/executors/local/)中分别声明并实现目录检查、信任确认、服务列举、授权及重载。每项独立支持自动处理、用户手动处理或不可用。结合本机版本与实际响应决定按钮是否可用。
- [ ] 保留[现有接口](development.md)的 `GET /api/engines/:id/mcp` 缓存读取、`POST /api/engines/:id/mcp` 查询及登录语义。抽出独立目录检查逻辑，供连接检查和概览共用。两项检查各自记录时间、证据及错误，单项失败不覆盖另一项结果。
- [ ] 缓存按数据目录、引擎配置、实际 CLI 与配置目录、项目及规范化工作目录隔离。项目路径、可执行文件或身份环境变化后使相关结果失效。取消或切换范围后丢弃迟到的响应。
- [ ] 保留「引擎与 API → 管理 MCP → 单个目录 / 项目概览」，默认选中入口对应的引擎配置。允许在弹窗内切换配置。只有信任检查能力的引擎通过「检查连接」展示结果。任务使用 worktree 时明确展示实际路径，不套用项目根目录结论。
- [ ] 通用确认卡兼容历史 `cursorTrust` 记录。只接受引擎协议返回的明确请求，确认前后核对实际目录。拒绝、停止、过期回复、目录变化和重复请求均不得放行。自动审批、只读模式、工具权限和 MCP 登录各自独立。

**验收**：现有 Cursor 功能及历史任务可继续使用。关闭弹窗中止检查，取消批量刷新保留已完成结果。未适配引擎不出现无效按钮，不会收到 Cursor 专用参数。

## P1 · Codex App Server

- [ ] 复用[现有连接](../server/executors/local/transports/codex.ts)和 [CLI 发现逻辑](../server/executors/local/discovery.ts)，保持任务所用的工作目录、可执行文件及 `CODEX_HOME`。先用两个目录和两套配置验证返回范围。
- [ ] 使用 `mcpServerStatus/list` 处理分页、认证信息与服务状态。区分无需认证、已认证和实际工具可用性。验证返回的是全局配置还是目标目录的有效服务。
- [ ] 使用 `mcpServer/oauth/login` 发起授权，在同一连接等待 `mcpServer/oauthLogin/completed` 并核对目标服务。按版本支持调用 `config/mcpServer/reload`，再查询确认。取消、超时或失败时提供重试及手动路径。
- [ ] 检查配置来源和引擎诊断能否明确识别项目级配置被跳过。若无法确认，显示未知并给出 Codex 原生处理指引。保留现有沙箱与审批策略，不自行改写用户的信任配置。

**验收**：覆盖会话成功但项目配置被跳过、仅全局服务可见、分页失败、授权完成后仍不可用、旧版本不支持方法。临时连接刷新结果与既有任务会话的工具状态分开说明。

协议参考：[Codex App Server](https://developers.openai.com/codex/app-server/) · [项目配置与信任](https://developers.openai.com/codex/config-basic/)

## P2 · 其他引擎逐项验证

| 顺序 | 引擎 | MCP 管理 | 目录信任 |
| --- | --- | --- | --- |
| 1 | [Claude Code](https://code.claude.com/docs/en/mcp) | 对比 `claude mcp list` 与 ACP 适配器实际加载结果。先支持检查，交互式授权引导至 `/mcp` | 区分工作区信任与项目 `.mcp.json` 的加载批准，验证非交互启动差异 |
| 2 | [OpenCode](https://opencode.ai/docs/cli/) | 验证 `opencode mcp list`、`mcp auth list`、`mcp auth <name>` 的输出及回调 | 区分路径访问权限与工作区信任 |
| 3 | [GitHub Copilot](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference) | 优先验证 `copilot mcp list --json`，交互授权引导至 `/mcp auth` | 分别验证普通 CLI 和 `--acp --stdio` 的信任请求 |
| 4 | [Antigravity](https://antigravity.google/docs/cli/mcp/) | 验证 `agy acp` 可见的服务及认证方式，确认存在稳定入口后接入 | 缺少可靠证据时保留未知 |

**验收**：每个引擎分别记录本机版本、启动方式、检查范围和实测结果。普通 CLI 与任务会话结果不一致时明确提示差异。支持查询即可先交付，只在验证授权流程后开放一键授权。

## 每阶段验证与边界

- [ ] 扩展现有测试：[MCP 管理](../tests/cursor-mcp.test.ts)、[概览](../tests/cursor-mcp-overview.test.ts)、[目录信任](../tests/cursor-trust.test.ts)。补充跨引擎缓存隔离、同名服务、目录变化、授权取消、过期回复及能力降级。
- [ ] 复用[单目录](../tests/browser/cursor-mcp.spec.ts)、[多项目](../tests/browser/cursor-mcp-overview.spec.ts)和[任务确认](../tests/browser/cursor-trust.spec.ts)浏览器用例。覆盖中英文、窄屏、切换引擎、刷新和取消，确保状态更新时控件位置稳定、长内容仅在对应区域滚动。
- [ ] 同步中英文帮助和接口文档，运行 `pnpm build`、`node --test tests/i18n.test.ts tests/browser/language.spec.ts` 及对应模块测试。使用隔离的测试服务、模拟 CLI 和 RPC，真实引擎验证结果单独记录。
- [ ] 仅使用已登记的引擎与目录。授权前复核服务标识与授权范围，避免重复发起。凭据由引擎管理，缓存、日志及历史记录不保留令牌、授权链接或原始诊断输出。

**暂缓**：重复服务检测、合并和删除。保持服务原始标识。当前不扩展厂商 API 的 MCP 执行能力，也不改变 OctoDay 向外部 GUI 共享工作区的配置。
