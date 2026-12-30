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

打开「项目概览」先展示当前服务运行期间的缓存。可筛选服务、只看异常、包含归档项目、单行检查、批量刷新或取消。默认排除归档项目，每批最多同时检查两个项目。引擎、CLI、身份环境、项目或目录改变后重新检查。服务重启后缓存清空。选择具体服务时，「仅异常」关注该服务未就绪或检查失败的项目。选择全部服务时还包括需要确认信任或信任无结论的目录。尚未检查和确认未配置不计入异常。授权时提交该行检查得到的实际目录与范围；链接目录或大小写差异按实际目录核对，项目目录、引擎配置或身份变化后旧结果与旧范围失效。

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
- 第 1 批 E01–E02 只读核对（2026-12-30，Windows 11、Node 24.15.0）：按[隔离探测脚本](../../../verification/engine-mcp/README.md)用临时 HOME/配置目录、合成 stdio MCP 服务与临时项目复跑真实 CLI 和现有适配器，不登录、不发起模型轮次、不修改用户配置。当天版本样本：Cursor Agent CLI 2026.12.15-99da7c2（`agent.cmd`），Codex 桌面应用的 `codex-cli 0.180.0-alpha.5.1`，Claude Code CLI 2.1.358 与 `@agentclientprotocol/claude-agent-acp` 0.118.1；OpenCode、GitHub Copilot、Antigravity CLI 未安装（Antigravity 仅有桌面应用）。
  - Cursor：空目录 `agent mcp list` 完整返回空列表；项目 `.cursor/mcp.json` 未经批准时解析为 `unapproved`；`mcp`、`mcp list`、`mcp login` 的 `--help` 均可用；未登录时 `status` 判为已退出，ACP 会话在建会话阶段以 `-32000` 拒绝。真实目录信任请求与授权未在登录账户下验证。
  - Codex：真实 app-server 在隔离 `CODEX_HOME` 的临时只读线程返回线程范围清单、服务就绪与工具数；受信项目配置加载并列出项目服务，未受信项目跳过项目配置且 `incomplete` 为真、不把未知服务判为未配置。真实项目层禁用原因中的 “add … as a trusted project …” 原先未被识别，已修复并补测试；Windows 下项目信任键需使用本机路径分隔符（反斜杠），否则引擎跳过项目配置。`codex mcp list` 与 app-server 清单的全局/受信项目范围一致。真实 OAuth 回调未验证。
  - Claude Code：`claude mcp list` 空目录完整返回空列表；项目 `.mcp.json` 未批准时解析为 `unapproved`、`approvalPending` 并使 ACP 核对保持关闭；`--help` 含 `Pending approval` 与 `Not checked` 能力标记，未登录时 `auth status` 返回 JSON。真实 0.118.1 适配器的 `/mcp` 在空项目与本机 CLI 一致；在待批准项目实测报告项目服务已连接且有 1 个工具，而 CLI 仍为待批准，因此该差异下不开放自动核对或授权。隔离配置中写入 `enabledMcpjsonServers` 或 `enableAllProjectMcpServers` 未解除待批准（与文件夹信任相关，具体原因未验证）；“folder not trusted” 行与批准后状态仍只有模拟样本。
  - 主 Agent 整合复核补充：Cursor 输出中出现重复服务标识时保留 `unknown` 并同时置 `incomplete`，与 Claude/Codex 的列表不完整语义一致（[cursor-mcp.ts](../../../server/executors/local/cursor-mcp.ts)、[Cursor 测试](../../../tests/cursor-mcp.test.ts)）；项目概览的已检查行改按项目 ID 关联，避免引擎返回的真实路径与保存路径在符号链接或 Windows 大小写差异下显示为未检查（[EngineMcpOverview.tsx](../../../src/config/EngineMcpOverview.tsx)）。
- 第 2 批 E 复验（2026-12-30）：项目概览原按项目 ID 取缓存，授权时提交登记的 `project.directory`，服务端按实际目录（realpath）严格核对，链接目录或 Windows 大小写差异会被 409 拒绝。现改为提交该行检查返回的实际目录与 `scope`，与单目录弹窗一致；服务端保留实际目录、`scope`、并发和目录或配置变化的 409 拒绝。Cursor 目录信任的路径匹配规范化大小写、分隔符与链接路径，仍拒绝其他目录。回归覆盖见[共用适配器测试](../../../tests/engine-mcp.test.ts)（主目录与 worktree 缓存隔离、改目录或改配置后旧 scope 失效、授权后重新列举、信任路径匹配）、[概览测试](../../../tests/cursor-mcp-overview.test.ts)（链接与大小写目录授权、改目录后旧范围拒绝）、[Cursor 测试](../../../tests/cursor-mcp.test.ts)（未登录时信任降级为需登录）及[项目概览浏览器用例](../../../tests/browser/cursor-mcp-overview.spec.ts)（链接目录授权、390px、加载、空结果和授权未就绪）。2026-12-30 运行结果：定向逻辑与集成测试 41 项、浏览器用例 6 项通过。

## 后续接入计划

以下待办针对[本机引擎适配器](../../../server/executors/local/engine-mcp.ts)，与 OctoDay 对外提供的 MCP 服务分别推进。

| 顺序 | 引擎 | MCP 管理 | 目录信任 |
| --- | --- | --- | --- |
| 1 | [OpenCode](https://opencode.ai/docs/cli/) | 验证 `opencode mcp list`、`mcp auth list`、`mcp auth <name>` 的输出及回调 | 区分路径访问权限与工作区信任 |
| 2 | [GitHub Copilot](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference) | 优先验证 `copilot mcp list --json`，交互授权引导至 `/mcp auth` | 分别验证普通 CLI 和 `--acp --stdio` 的信任请求 |
| 3 | [Antigravity](https://antigravity.google/docs/cli/mcp/) | 验证 `agy acp` 可见的服务及认证方式，确认存在稳定入口后接入 | 缺少可靠证据时保留未知 |

- [ ] **E01** 逐个记录本机版本、启动方式、检查范围和实测结果。普通 CLI 与任务会话结果不一致时提示差异。先交付已验证的查询能力，授权流程验证后再开放一键授权；已开放 Cursor、Codex 与 Claude Code 的授权，新适配器仍按此顺序推进。2026-12-30：现有三引擎完成只读核对；第 2 批复核候选引擎仍缺 CLI，现有三引擎回归与缺陷修复见上，剩余见下方准入表。
- [ ] **E02** 分开判断目录信任、项目配置加载、服务状态和授权范围。证据不足时保留未知，列表不完整时不推断服务未配置。按引擎、身份、配置、项目和实际目录隔离缓存，授权前复核范围，取消或迟到的结果不能覆盖新检查。2026-12-30：现有三引擎已复测；修复 Codex 项目层信任提示识别、Codex/OpenAI 环境身份指纹、项目概览链接与大小写目录授权、Cursor 目录信任路径匹配；补主目录与 worktree 隔离、改目录与改配置失效、授权后复查、未登录降级及迟到/取消回归。新适配器实现时沿用同一组断言。
- **边界约束（非待办）**：暂缓重复服务检测、合并和删除。保留原始服务标识。厂商 API 不作为任务执行器，不扩展其 MCP 执行能力。

### 分阶段验收

| 阶段 | 要确认的问题 | 通过条件 |
| --- | --- | --- |
| 版本和能力探测 | 当前版本能否稳定列举服务、工具与认证状态 | 保留版本、实际工作目录和可复现实验。不能可靠解析时展示不支持或未知 |
| 单目录与项目概览 | 同名服务、不同身份和 worktree 是否串用状态 | 显示各自证据与时间，覆盖部分返回、取消和迟到结果。未支持的功能不给可执行按钮 |
| 授权与复查 | 授权范围、取消、回调和重载结果能否确认 | 成功后重查工具，回调不匹配或超时不标为成功。未验证授权时提供原生处理步骤 |
| 目录信任 | 能否区分目录信任、项目加载和路径访问权限 | 只对引擎明确提出的当前目录请求提供确认。拒绝、目录替换或请求失效均不能放行 |

新适配器逐项启用。回退时关闭该适配器的能力入口，既有引擎仍能正常工作。凭据由引擎维护，缓存和诊断不保存令牌、授权链接或原始协议输出。

### 第 2 批 E 准入结论（2026-12-30）

| 引擎 | 已有只读查询证据 | 授权与目录信任验证条件 | 结论 |
| --- | --- | --- | --- |
| Cursor | 版本、`mcp list`、空列表与未批准项目已实测 | 真实 OAuth 与未受信目录请求需已登录测试账户；信任确认与拒绝有回归夹具 | 已接入，可在第 2 批复测；真实授权和信任样本待补 |
| Codex | 版本、app-server 清单、项目配置加载/跳过与工具数已实测 | 配置层信任可区分，真实项目层提示已修复；真实 OAuth 回调需账户 | 已接入，可在第 2 批复测；真实 OAuth 待补 |
| Claude Code | 版本、CLI 列表、能力标记、本地 `/mcp` 对比已实测 | 真实 OAuth 需账户；未信任目录行、批准后状态与批准持久化待实测 | 已接入，可在第 2 批复测；真实授权和信任样本待补 |
| OpenCode | 本机无 CLI；`opencode mcp list`、`mcp auth list`、`mcp auth <name>` 与 `opencode acp` 输出均未知，`auth.ts` 仅按模拟 `auth list` 输出推断认证 | 尚未区分路径访问权限与工作区信任；授权回调未知 | 需补证据，暂不能实施适配器 |
| GitHub Copilot | 本机无 CLI；`copilot mcp list --json`、交互 `/mcp auth`、`copilot --acp --stdio` 待验证；现有认证探测恒为未知 | 需分别验证普通 CLI 与 ACP 的信任请求和授权范围 | 需补证据，暂不能实施适配器 |
| Antigravity | 仅桌面应用；`agy` CLI 与 `agy acp` 未安装，稳定 MCP 入口和输出格式未知 | 认证方式 `agy acp --login` 仅有模拟会话；信任证据未知 | 暂缓，需补证据 |

现有三引擎未覆盖：真实 OAuth 回调与令牌刷新、已登录后的目录信任确认过程、文件夹已信任与项目批准后的状态变化、Git worktree 与主目录的实测对照（缓存与目录隔离已有夹具）、macOS/Linux 平台。Windows 桌面应用内的 Codex 路径由厂商目录筛选发现，其他安装方式需另行核对。第 2 批只读复核（2026-12-30）：本机仍未发现 `opencode`、`copilot`、`agy` CLI（Antigravity 仅有桌面应用），没有新的版本或输出证据；三项保持未知或暂缓，不实现猜测性适配器、不新增一键授权入口，也不修改用户全局信任、客户端配置或账户。

## 交付检查

- [x] **E03** 同步中英文界面、帮助和相关接口文档。运行 pnpm build、node --test tests/i18n.test.ts tests/browser/language.spec.ts 及对应模块测试。2026-12-30 第 2 批现有三引擎：中英文帮助和 [HTTP 接口说明](../../development.md)已同步实际目录授权与目录变化限制，`tests/i18n.test.ts`、`tests/browser/language.spec.ts` 及模块测试通过；后续新引擎界面交付沿用本卡。
- [x] **E04** 使用隔离服务与测试数据，验证桌面和窄屏的加载、成功、失败、空状态、筛选和取消。本机引擎覆盖单目录、批量检查、信任确认和授权降级。2026-12-30 第 2 批现有三引擎：定向逻辑与集成测试 41 项、浏览器用例 6 项通过；覆盖桌面与 390px、加载、成功、失败、空结果、筛选、取消、单目录与批量检查、目录信任确认及授权降级（Cursor 未登录、Claude 待批准不开放一键授权）。

<a id="dispatch"></a>

## 目录信任复验与后续引擎准入

**第 1 批复验保留项（第 2 批已处理）。** 已用临时链接目录、大小写差异目录和改目录样本复现：项目概览原按项目 ID 取缓存，授权时提交登记的 `project.directory`，服务端按实际目录核对会返回 409。现已在[项目概览](../../../src/config/EngineMcpOverview.tsx)提交该行检查返回的实际目录与 `scope`，与单目录弹窗一致；[服务端](../../../server/executors/local/engine-mcp.ts)保留目录、`scope`、并发、过期和目录变化的拒绝保护，同一项目改目录后旧快照不再返回，主目录与 worktree 不串用信任。真实授权仍未在现场账户验证，不阻断现有查询。

**后续 E01、E02。** 从 [引擎入口](../../../server/executors/local/engine-mcp.ts)对照 Cursor、Codex、Claude Code 的现有实现，先记录 OpenCode、GitHub Copilot、Antigravity 的可用版本和探测证据。每个引擎独立交付。比较主目录与 worktree、普通 CLI 与任务会话、完整与部分列表。覆盖身份改变、取消和迟到响应。对未安装或无法稳定解析的组合记录未知。只读探测不得改变用户信任和授权。

**候选引擎接入条件。** 只接入首个证据充分的引擎，默认依上述顺序选择。先交付只读查询，再核对原生授权、取消、回调与重载。只对可核实的能力开放操作。用同一组断言复测现有引擎，失败时只关闭新增能力。后续引擎分别重用本卡，不把一个引擎的结果计入其他引擎。

每次交付执行 `node --test tests/engine-mcp.test.ts tests/cursor-mcp.test.ts tests/codex-mcp.test.ts tests/claude-mcp.test.ts` 及对应浏览器用例。E03 与 E04 是每次界面交付的验收条件，列出中英文、桌面与 390px、批量切换、空状态和取消结果。保留版本、实测日期及剩余平台，避免把版本样本当作永久支持声明。

返回[分批结项记录](../../system-optimization/README.md#dispatch)。
