# 本机引擎的目录信任与第三方 MCP 管理

状态：部分实施

[模块索引](../README.md) · [OctoDay 对外提供的服务](../workspace-mcp/README.md)

规划关联见 [Agent 敏感资源访问控制](../agent-resource-access/README.md)。目录信任和第三方服务授权继续独立管理，后续按引擎验证工具调用能否在执行前受控。

Cursor、Codex 和 Claude Code 已接入。OpenCode、GitHub Copilot、Antigravity 仍需逐个验证，重复服务治理暂缓。

## 现有功能与使用方法

在「执行配置 → 引擎与 API → 本地 Agent → 管理 MCP」核对引擎能否在指定目录使用目标服务。入口在有已安装且支持 MCP 查询的本地引擎时显示。未出现入口时先检查引擎安装与连接。配置 OctoDay 对外共享范围请前往项目的「共享上下文」。

### 单个目录

1. 选定引擎配置及要检查的项目目录。未选项目时使用工作台目录。任务使用 Git worktree 时先核对任务实际目录，不能沿用项目根目录的信任结论。
2. 检查连接、目录信任、项目配置加载情况和服务状态。分别查看证据及检查时间。首次未检查、检查后未知、版本不支持查询、确认未配置的含义不同。
3. 仅在引擎报告可授权时使用授权入口。确认配置、目录、服务名与授权范围，完成浏览器授权后等待复查。手动处理后主动刷新。切换配置或关闭弹窗会取消当前检查。新检查结果可能需要在新会话中生效。

| 引擎 | 目录与服务检查 | 处理方式及限制 |
| --- | --- | --- |
| [Cursor](../../../server/executors/local/cursor-mcp.ts) | 无额外信任参数建立临时会话，不发送任务。信任结论仅适用于本次检查的目录 | 刷新在目标目录执行 `agent mcp list`，授权调用 `agent mcp login <服务标识>`，等待最多 3 分钟，完成后复查。任务遇到明确的目录信任请求时由用户决定，允许仅对本次启动生效。服务授权不代替目录确认 |
| [Codex](../../../server/executors/local/codex-mcp.ts) | 临时只读线程核对服务、工具数量与项目配置。标明线程范围、仅全局、范围未知或不支持 | 认证、服务就绪和工具可见分别判断。授权后重载并复查。必要时在相同目录与 CODEX_HOME 下运行 `codex mcp login <服务名>`，同名服务待复查时逐项核对 |
| [Claude Code](../../../server/executors/local/claude-mcp.ts) | 默认运行 `claude mcp list`，可能连接已启用服务。区分目录信任、项目服务批准和认证。单目录可确认后核对 ACP | 目录与 CLI 结果完整且适配器版本为 0.118.1 时，对需要认证的服务可点「授权」：临时 ACP 会话运行 `/mcp reconnect <服务>`，通过 URL elicitation 打开浏览器完成 OAuth，最多等待 3 分钟，完成后重新执行 `claude mcp list`。授权会连接已启用服务；目录未信任、项目服务待批准、列表不完整或版本不符时不提供自动授权，继续在对应目录启动 `claude` 处理信任和项目配置批准，通过 `/mcp` 手动管理。批量检查不启动 ACP，也不执行授权 |

### 项目概览

打开「项目概览」先展示当前服务运行期间的缓存。可筛选服务、只看异常、包含归档项目、单行检查、批量刷新或取消。默认排除归档项目，每批最多同时检查两个项目。引擎、CLI、身份环境、项目或目录改变后重新检查。服务重启后缓存清空。选择具体服务时，「仅异常」关注该服务未就绪或检查失败的项目。选择全部服务时还包括需要确认信任或信任无结论的目录。尚未检查和确认未配置不计入异常。

| 看到的情况 | 下一步 |
| --- | --- |
| 目录需确认或项目配置被跳过 | 在对应目录按引擎原生流程处理后复查，不自动修改信任文件 |
| 服务需授权、待批准或已禁用 | 分别进行服务登录、批准项目加载或在客户端启用服务 |
| 服务已认证但没有可见工具 | 核对服务运行状态、工具数量、当前配置范围和会话是否需要刷新 |
| 列表不完整、超时或版本不支持 | 保留原因和已知结果。只有确认范围完整时才可把未列出的服务判为未配置 |
| CLI 与 ACP 结果不一致 | 分开呈现两侧证据，以任务实际使用的适配器和版本进一步验证，不从会话成功推断信任 |

### 实现与验证依据

- [单目录弹窗](../../../src/config/EngineMcpDialog.tsx)、[项目概览](../../../src/config/EngineMcpOverview.tsx)、[状态类型](../../../shared/engine-mcp.ts)、[目录判断](../../../server/executors/local/directory-trust.ts)。[HTTP 接口](../../development.md)中 `GET /api/engines/:id/mcp` 只读缓存，`POST` 按能力进行检查、授权或核对。
- [共用适配器测试](../../../tests/engine-mcp.test.ts)、[目录信任测试](../../../tests/cursor-trust.test.ts)、[Cursor](../../../tests/cursor-mcp.test.ts)、[Codex](../../../tests/codex-mcp.test.ts)、[Claude Code](../../../tests/claude-mcp.test.ts)覆盖协议、降级和授权分支。Claude 授权通过 ACP URL elicitation 获取引擎返回的授权地址，只接受 `https:` 且不含用户名密码的地址，不记录地址或凭据。模拟回调不能证明真实账户完成授权。
- [批量检查](../../../tests/browser/cursor-mcp-overview.spec.ts)、[Codex 页面](../../../tests/browser/codex-mcp.spec.ts)、[Claude Code 页面](../../../tests/browser/claude-mcp.spec.ts)用于验证筛选、取消、切换配置、授权和错误提示。记录真实引擎版本与实际环境后再声明现场验证通过。
- 现场验证：Claude Code CLI 2.1.358 与 `@agentclientprotocol/claude-agent-acp` 0.118.1，在项目目录对 Figma HTTP MCP 完成一键授权并复查为已连接（2026-12-25）。

## 后续接入计划

以下待办针对[本机引擎适配器](../../../server/executors/local/engine-mcp.ts)，与 OctoDay 对外提供的 MCP 服务分别推进。

| 顺序 | 引擎 | MCP 管理 | 目录信任 |
| --- | --- | --- | --- |
| 1 | [OpenCode](https://opencode.ai/docs/cli/) | 验证 `opencode mcp list`、`mcp auth list`、`mcp auth <name>` 的输出及回调 | 区分路径访问权限与工作区信任 |
| 2 | [GitHub Copilot](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference) | 优先验证 `copilot mcp list --json`，交互授权引导至 `/mcp auth` | 分别验证普通 CLI 和 `--acp --stdio` 的信任请求 |
| 3 | [Antigravity](https://antigravity.google/docs/cli/mcp/) | 验证 `agy acp` 可见的服务及认证方式，确认存在稳定入口后接入 | 缺少可靠证据时保留未知 |

- [ ] **E01** 逐个记录本机版本、启动方式、检查范围和实测结果。普通 CLI 与任务会话结果不一致时提示差异。先交付已验证的查询能力，授权流程验证后再开放一键授权；已开放 Cursor、Codex 与 Claude Code 的授权，新适配器仍按此顺序推进。
- [ ] **E02** 分开判断目录信任、项目配置加载、服务状态和授权范围。证据不足时保留未知，列表不完整时不推断服务未配置。按引擎、身份、配置、项目和实际目录隔离缓存，授权前复核范围，取消或迟到的结果不能覆盖新检查。
- **边界约束（非待办）**：暂缓重复服务检测、合并和删除。保留原始服务标识。厂商 API 不作为任务执行器，不扩展其 MCP 执行能力。

### 分阶段验收

| 阶段 | 要确认的问题 | 通过条件 |
| --- | --- | --- |
| 版本和能力探测 | 当前版本能否稳定列举服务、工具与认证状态 | 保留版本、实际工作目录和可复现实验。不能可靠解析时展示不支持或未知 |
| 单目录与项目概览 | 同名服务、不同身份和 worktree 是否串用状态 | 显示各自证据与时间，覆盖部分返回、取消和迟到结果。未支持的功能不给可执行按钮 |
| 授权与复查 | 授权范围、取消、回调和重载结果能否确认 | 成功后重查工具，回调不匹配或超时不标为成功。未验证授权时提供原生处理步骤 |
| 目录信任 | 能否区分目录信任、项目加载和路径访问权限 | 只对引擎明确提出的当前目录请求提供确认。拒绝、目录替换或请求失效均不能放行 |

新适配器逐项启用。回退时关闭该适配器的能力入口，既有引擎仍能正常工作。凭据由引擎维护，缓存和诊断不保存令牌、授权链接或原始协议输出。

## 交付检查

- [ ] **E03** 同步中英文界面、帮助和相关接口文档。运行 pnpm build、node --test tests/i18n.test.ts tests/browser/language.spec.ts 及对应模块测试。
- [ ] **E04** 使用隔离服务与测试数据，验证桌面和窄屏的加载、成功、失败、空状态、筛选和取消。本机引擎覆盖单目录、批量检查、信任确认和授权降级。

<a id="dispatch"></a>

## 分批交接 · 目录信任与引擎 MCP

**第 1 批 E，E01–E02。** 从 [引擎入口](../../../server/executors/local/engine-mcp.ts)对照 Cursor、Codex、Claude Code 的现有实现，先记录 OpenCode、GitHub Copilot、Antigravity 的可用版本和探测证据。每个引擎独立交付。比较主目录与 worktree、普通 CLI 与任务会话、完整与部分列表。覆盖身份改变、取消和迟到响应。对未安装或无法稳定解析的组合记录未知。只读探测不得改变用户信任和授权。

**第 2 批 E，逐个完成 E01–E04。** 只接入首个证据充分的引擎，默认依上述顺序选择。先交付只读查询，再核对原生授权、取消、回调与重载。只对可核实的能力开放操作。用同一组断言复测现有引擎，失败时只关闭新增能力。后续引擎分别重用本卡，不把一个引擎的结果计入其他引擎。

每次交付执行 `node --test tests/engine-mcp.test.ts tests/cursor-mcp.test.ts tests/codex-mcp.test.ts tests/claude-mcp.test.ts` 及对应浏览器用例。E03 与 E04 是每次界面交付的验收条件，列出中英文、桌面与 390px、批量切换、空状态和取消结果。保留版本、实测日期及剩余平台，避免把版本样本当作永久支持声明。

返回[批次安排与交付规则](../../system-optimization/README.md#dispatch)。
