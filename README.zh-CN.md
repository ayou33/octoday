<p align="center">
  <img src="public/octoday-logo.svg" alt="OctoDay 星期八" width="254">
</p>

<h1 align="center">换个项目，再回来时接着做。</h1>

<p align="center">
  OctoDay 是面向本地 AI 编程开发者的项目知识库与 Agent 工作台。<br>
  把项目背景、迭代范围和执行记录放在一起，下次继续改时不用从头解释。
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--only-blue" alt="许可证：GPL-3.0-only"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/Node.js-24%2B-339933?logo=node.js&logoColor=white" alt="Node.js 24+"></a>
  <a href="https://github.com/ayou33/octoday/actions/workflows/engine-matrix.yml"><img src="https://github.com/ayou33/octoday/actions/workflows/engine-matrix.yml/badge.svg" alt="本机引擎兼容性 CI"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="平台：Windows、macOS、Linux">
</p>

<!-- TODO: 首次发布 GitHub Release 后，可在此增加 Release 版本徽章（当前 package.json 为 private: true，未发布 npm 包）。 -->

<p align="center">
  <a href="README.md">English</a> | 简体中文
</p>

<p align="center">
  <a href="#demo"><strong>演示</strong></a> ·
  <a href="#why-octoday">为什么用它</a> ·
  <a href="#features">核心特性</a> ·
  <a href="#quick-start">快速开始</a> ·
  <a href="#usage">常见用法</a> ·
  <a href="#configuration">配置</a> ·
  <a href="docs/configuration.zh-CN.md">文档</a> ·
  <a href="#contributing">参与贡献</a>
</p>

<!-- TODO: 建议在 docs/preview/ 补充一段 15–20 秒核心操作 GIF（登记项目 → 运行只读任务 → 继续修改补充新要求 → 在任务记录回看），并放在下方静态截图处。 -->

<h2 id="demo">演示</h2>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview/overview-dark.png">
  <img src="docs/preview/overview-light.png" width="100%" alt="OctoDay 工作台中各项目的当前迭代、截止日期与最近任务入口">
</picture>

<h2 id="why-octoday">为什么用 OctoDay？</h2>

编码 Agent 擅长按提示词执行，麻烦往往在外围：上次为什么这么改、这期迭代有哪些约束、Agent 能读哪些资料、昨晚那次运行停在哪一步。换窗口或隔一天回来，这些背景很难靠记忆拼回来。

OctoDay 把这些事实留在你自己电脑上。执行器负责跑 Agent；OctoDay 负责按项目与迭代整理上下文、实时展示执行过程、把审批和提问交回给你，并把后续修改归并到同一条任务历史里。

**适合这些场景：**

- 同时维护多个本地项目或迭代，用本机 Agent CLI 写代码。
- 希望在任务开始前核对资料范围与权限，先跑只读任务，确认方案后再放开写入。
- 一个人在本机使用，希望运行记录、截图和笔记存在本地 SQLite，而不是云端账号里。

**不适合这些场景：**

- 你需要多人在线 SaaS、浏览器 IDE 或开箱即用的桌面安装包。OctoDay 从源码启动，是本机单用户服务。
- 你只有模型厂商 API Key、没有本机 Agent CLI。OctoDay 里的厂商 API 只做辅助文本生成，**不能执行任务**。
- 你需要对所有引擎都有操作系统级进程沙箱。只读限制与敏感访问检查依赖引擎自身能力：目前只有检查通过的 Codex 按强制只读处理，其他引擎可能提示「无法保证只读」。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview/project-resources-dark.png">
  <img src="docs/preview/project-resources-light.png" width="100%" alt="项目要素面板中保存的 6 条规范、设计链接、代码路径与上线说明">
</picture>

<h2 id="features">核心特性</h2>

- **按项目与迭代分层给资料。** 通用规范放项目，本期需求、设计稿链接和接口文件放迭代；提交前可核对本次会带上哪些内容。需要登录的链接资源可绑定账户（Basic、Bearer、自定义请求头或网页表单登录），按需读取正文。
- **续改接得上，不靠重开对话。** 原会话可恢复时直接续接；也可以带上交接摘要与最新项目资料开新会话。重试、会话分支和后续追问在「任务记录」里归并查看。
- **先只读探索，再明确授权写入。** 先让 Agent 读代码给方案，确认后再允许写入工作区。执行过程中的审批、提问和表单请求进入任务时间线，由你决定。
- **流水线、提示词与指令技能复用。** 把分析、实现、核对保存为流水线模板；复用提示词模板和 `/` 指令、本机技能，逐阶段预览上下文与发送范围。
- **通过 MCP 把上下文带回编辑器。** 按工作区向外部客户端提供 5 个只读 MCP 工具。Cursor 和 Claude Code 支持自动接入；Codex 及其他客户端可生成配置片段手动接入。
- **排期、记忆与可选协作。** 月历排期（排期本身不会自动触发执行）、可复查的项目记忆库，以及按需开启的局域网 HTTPS 迭代协作邀请入口。

支持作为任务执行器的 6 个本机 Agent CLI：**Codex、Cursor、Claude Code、GitHub Copilot、OpenCode、Antigravity**。其中 Codex 走原生 App Server，其余通过 ACP 连接；Claude Code 需要单独安装 `@agentclientprotocol/claude-agent-acp` 适配器。

<h2 id="quick-start">快速开始</h2>

**前置依赖**

- **Node.js 24 或更高版本**（`package.json` 要求 `>=24`），存储使用 Node 内置的 `node:sqlite`，无需编译原生 SQLite。
- **pnpm**（CI 使用 `pnpm@12.5.1`，仓库自带 `pnpm-lock.yaml`）。未安装可运行 `npm install -g pnpm`。
- 如果要真正执行任务，还需要至少**一个已安装并用同一系统用户登录好的本机 Agent CLI**。下面的示例默认用 Codex CLI。

**安装并启动**

在终端运行：

```sh
git clone https://github.com/ayou33/octoday.git
cd octoday
pnpm install
pnpm octoday
```

`pnpm octoday` 会先执行 `tsc --noEmit && vite build`，再启动 Node 服务。

**预期看到什么**

1. 终端打印本机地址 `http://127.0.0.1:4317`，以及一行 `OctoDay pairing / 配对码 · ...`。
2. 浏览器打开 [http://127.0.0.1:4317](http://127.0.0.1:4317)，输入终端里显示的**最新**一次性配对码。
3. 进入「项目与迭代」工作台。界面默认按浏览器语言选择简体中文或 English，也可在「偏好设置」手动切换。

> [!NOTE]
> 工作台只监听 `127.0.0.1`，为本机单用户模式。默认数据保存在仓库 `.octoday/`，本机偏好保存在 `.octoday.preferences.json`。执行任务时，你选的本机 Agent 可能把任务内容和相关文件发送给它背后的模型服务。

<details>
<summary>其他启动方式与命令行入口</summary>

| 用途 | 命令 | 行为 |
| --- | --- | --- |
| 构建并启动 | `pnpm octoday`（或 `yarn octoday`） | 类型检查、构建 `dist/` 后在 `127.0.0.1:4317` 启动 |
| 开发模式 | `pnpm octoday dev` | 前端走 Vite HMR；改动 `server/` 或 `shared/` 的 TS 文件后，等待当前任务与写入完成再重启并刷新页面 |
| 只启动已有构建 | `pnpm build && pnpm octoday start` | 启动时不再构建（也可运行 `pnpm start`） |
| 压缩存储 | `pnpm storage:compact` | 在停止写入后执行数据库压缩维护 |

`scripts/octoday.mjs` 已在 `package.json` 的 `bin` 中登记为 `octoday`。如果将它链接进 `PATH`，可直接使用 `octoday`、`octoday dev`、`octoday start` 和 `octoday --help`。任何时候可运行 `pnpm octoday --help` 查看用法。

</details>

<h2 id="usage">常见用法</h2>

### 1. 先只读摸清代码，再补一句要求继续改

1. **登记项目**：在「项目与迭代」点「登记项目」，选择本地代码目录保存；需要区分当期范围时再建迭代。
2. **连接执行器**：打开「执行配置 → 引擎与 API」，选本机引擎点「检查连接」。用 Codex 请先执行 `codex login`。
3. **跑只读任务**：点「新建任务」旁的下拉菜单，选「运行只读任务」。填入具体目标，例如：

   > 新人要在本地跑通这个项目，第一步该做什么？请从仓库里找出启动命令、必需的环境变量和最小验证步骤。每项附上文件路径，找不到的单独列出。

4. **继续修改**：在「任务概览」核对回答，点「继续修改」补充新要求。需要改代码时勾选允许写入工作区，并按提示处理授权请求。

第二天回来时，从项目页的「最近任务」或「任务记录」找到这条任务接着做，不用重新描述项目背景。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/preview/continue-task-dark.png">
    <img src="docs/preview/continue-task-light.png" width="100%" alt="继续修改弹窗：可恢复当前会话，或携带交接摘要开启新会话">
  </picture>
</p>

### 2. 用流水线和指令把重复检查固定下来

如果每次交付都要走分析、实现和核对，可在「流水线」保存多阶段模板并配置各阶段角色。执行时从详情页侧边栏切换阶段查看输出、回答提问、处理授权。在目标或回复框输入 `/` 可插入保存的指令或技能（内置了 `/is-ready` 等预置检查）。如果配置了厂商 API，还能在提交前让它帮你优化提示词草稿。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview/pipeline-template-dark.png">
  <img src="docs/preview/pipeline-template-light.png" width="100%" alt="结算交付流水线：方案、实现、测试三个阶段，中间设有人工放行节点">
</picture>

<details>
<summary>本机 Agent 接入方式与厂商 API 预设清单</summary>

**本机 Agent CLI（可作为任务执行器）：**

| 引擎 | OctoDay 使用的入口 | 登录命令 |
| --- | --- | --- |
| Codex | `codex app-server --listen stdio://` | `codex login` |
| Cursor | `agent acp` | `agent login` |
| Claude Code | `claude-agent-acp`（先运行 `npm install -g @agentclientprotocol/claude-agent-acp`） | `claude auth login` |
| GitHub Copilot | `copilot --acp --stdio` | `copilot login` |
| OpenCode | `opencode acp` | `opencode auth login`（还需在 OpenCode 中配置可用模型） |
| Antigravity | `agy acp`（Antigravity CLI 1.5.0 及以上） | `agy acp --login` |

**厂商 API 预设（仅辅助生成，不能作为执行器）：** OpenAI、Anthropic Claude、Google Gemini、DeepSeek、xAI Grok、Mistral AI、阿里云百炼（通义千问）、火山方舟（豆包）、Kimi、智谱 GLM、MiniMax。保存的 API Key 使用 AES-256-GCM 加密存放在本地数据目录中。

</details>

### 3. 让编辑器直接读取项目资料（对外 MCP）

在登记工作区的「共享上下文」里选择共享范围：跟随激活迭代、指定某个迭代，或只共享项目资料。

- **Cursor 和 Claude Code**：默认支持自动接入。OctoDay 会把项目级 MCP 配置与会话钩子合并进登记目录及其 Git worktree，保留已有配置。
- **Codex 等其他客户端**：点「生成 MCP 配置」，粘贴到对应客户端的配置文件中。

之后在编辑器里就能通过 5 个只读 MCP 工具按需查询项目背景、迭代信息、要素和允许读取的任务摘要，不用再手动复制一遍资料。范围限制与撤销方式见[任务、流水线与上下文](docs/task-workflows.zh-CN.md#跨-gui-共享工作区)。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview/shared-context-dark.png">
  <img src="docs/preview/shared-context-light.png" width="100%" alt="共享上下文弹窗：选择共享迭代、自动接入状态与生成的 MCP 客户端配置片段">
</picture>

<h2 id="configuration">配置</h2>

环境变量在启动 OctoDay 的终端里设置即可；日常设置大多在网页界面完成，环境变量只负责启动参数与本地路径。

| 变量 | 必填 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `OCTODAY_PORT` | 否 | `4317` | 本机回环 HTTP 端口（监听 `127.0.0.1`） |
| `OCTODAY_DATA_DIR` | 否 | 仓库内 `.octoday/` | 默认数据目录（`workbench.sqlite` 所在位置）。若偏好文件里已保存 `dataDirectory`，以保存值为准 |
| `OCTODAY_PREFERENCES_FILE` | 否 | 仓库内 `.octoday.preferences.json` | 本机偏好 JSON 文件路径 |
| `OCTODAY_COLLAB_CERT` | 否 | 自动生成的本地 CA 证书 | 自定义迭代协作 HTTPS 证书的 PEM 路径（协作服务默认端口 `4318`，未开启时不监听） |
| `OCTODAY_COLLAB_KEY` | 否 | 自动生成的本地 CA 私钥 | 自定义 PEM 私钥路径；需与 `OCTODAY_COLLAB_CERT` 一起设置并重启协作监听 |
| `OCTODAY_BROWSER` | 否 | 自动查找 Chrome/Chromium/Edge | `pnpm test:browser` 使用的浏览器可执行文件 |
| `OCTODAY_PAIR_CODE` | 否 | 未设置 | 供受信本机维护脚本一次性交换会话的配对码（见 `scripts/management-session.ts`） |

旧版 `FRONT_DAY_*` 环境变量仍作为 `OCTODAY_*` 的回退兼容。已有的 `.front-day/` 数据库和 `.front-day.preferences.json` 升级后可继续使用；新旧默认路径同时存在时优先使用新路径。

<h2 id="roadmap">项目状态与 Roadmap</h2>

当前版本为 **`0.1.0`**，处于活跃开发的早期开源阶段。本机核心闭环——项目/迭代资料、带审批的执行、只读启动与续改、流水线、任务历史和迭代协作——已经实现，并在 CI 中通过 Windows、macOS、Ubuntu 三平台的构建与后端回归测试。仓库自己的[模块索引](docs/features/README.zh-CN.md)中仍有若干模块明确标注为**「部分实施」**。

早期版本之间可能会有迁移与调整，请先在非唯一副本的项目上试用。下一步计划取自模块索引的待办方向：

- 用真实引擎会话验证项目开发过程检索与复查，细化来源标注。
- 把引擎目录信任与第三方 MCP 检查从已接入的 Cursor、Codex、Claude Code 扩展到 OpenCode、GitHub Copilot 和 Antigravity。
- 明确并落地工作区 MCP 调用记录、统计和接入验证的首批范围与隐私策略。
- 在更多真实站点上验证表单网页登录与资源读取兼容性，评估动态登录方案。
- 继续推进模块边界、声明与生命周期建设，逐步支持可信模块独立注册和启停。

目前没有公开在线 Demo，也没有发布 npm 包或桌面安装包；一切均在本地从源码运行。

## 文档

- [运行与配置](docs/configuration.zh-CN.md)（[English](docs/configuration.md)） — 配对、权限、本机 Agent、厂商 API、备份、协作服务
- [任务、流水线与上下文](docs/task-workflows.zh-CN.md)（[English](docs/task-workflows.md)） — 使用流程、资料选取规则、MCP 共享
- [开发与 HTTP 接口](docs/development.zh-CN.md)（[English](docs/development.md)） — 代码结构、开发命令、接口与 SSE 说明
- [架构与模块全景](docs/FEATURES.zh-CN.md)（[English](docs/FEATURES.md)）与[模块索引](docs/features/README.zh-CN.md)（[English](docs/features/README.md)）

应用内「帮助」支持简体中文与英文，可按功能搜索操作步骤与常见问题。

<h2 id="contributing">参与贡献</h2>

欢迎在 [GitHub Issues](https://github.com/ayou33/octoday/issues) 提交 Bug 和聚焦的功能建议。报 Bug 时请附上操作系统、Node.js 版本、本机 Agent CLI 版本和复现步骤（请隐去配对码、令牌与项目机密）。

本地开发常用命令：

```sh
pnpm install
pnpm octoday dev     # 前端 Vite HMR；server/shared 改动排空后重启
pnpm build           # tsc --noEmit && vite build
pnpm style:check     # 样式 Token、圆角、字号、层级与硬门禁检查
pnpm test            # 使用模拟 CLI 的后端与工作流回归，不需要真实 API Key
pnpm test:browser    # Playwright 界面测试，需本机安装 Chrome/Edge/Chromium
```

集成测试和浏览器测试会在独立端口与临时数据目录启动临时 OctoDay 实例，不会碰你的 `.octoday/` 数据库。修改功能时，请同步更新 `docs/features/` 下对应模块文档，以及 `src/i18n/zh-CN/HelpContent.tsx` 和 `src/i18n/en/HelpContent.tsx` 中对应的帮助章节。

提 PR 前先读 [AGENTS.md](AGENTS.md)，其中规定了产品定位、代码设计准则以及样式与国际化约定。代码入口与接口说明见[开发与 HTTP 接口](docs/development.zh-CN.md)。

<!-- TODO: 若后续新增 CONTRIBUTING.md、CODE_OF_CONDUCT.md 或开启 GitHub Discussions / 社区交流群，可在此补充社区入口链接。 -->

<h2 id="license">许可证与致谢</h2>

OctoDay 使用 **GPL-3.0-only（GNU 通用公共许可证第 3 版）** 开源，全文见 [LICENSE](LICENSE)。你可以自由使用、研究和修改；分发修改后的版本时需遵守 GPL-3.0 的相同方式共享条款。

感谢以下开源项目：React、Vite、TypeScript、Zod、ProseMirror、i18next、Lucide、`sharp`、Agent Client Protocol SDK、Model Context Protocol SDK，以及测试用的 Playwright。界面字体打包了 HarmonyOS Sans 子集，许可见 [LICENSE-HarmonyOS-Sans.txt](public/fonts/LICENSE-HarmonyOS-Sans.txt)。
