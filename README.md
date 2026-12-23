<p align="center">
  <img src="public/octoday-logo.svg" alt="OctoDay 星期八" width="254">
</p>

<h1 align="center">换个项目，再回来时接着做。</h1>

<p align="center">
  OctoDay 是一个本地 AI 工作台，把项目资料、迭代排期和 Agent 的执行记录放在一起。<br>
  找到上次的任务，补一句新要求，就能继续。
</p>

<p align="center">
  <a href="#快速开始"><strong>快速开始</strong></a> ·
  <a href="#试试第一个任务">试试第一个任务</a> ·
  <a href="docs/configuration.md">接入指南</a> ·
  <a href="README.en.md">English</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview/overview-dark.png">
  <img src="docs/preview/overview-light.png" width="100%" alt="三个示例项目的当前迭代、截止日期和最近任务。Orbit 商店明日到期，最近修复了切换规格后小计未更新的问题。">
</picture>

## 昨天修的购物车，今天再补个测试

昨天刚修好切换商品规格后小计不更新的问题，今天又想到一个边界情况。打开 **Orbit 商店 → 最近任务 → 修复切换规格后小计未更新**，点「继续修改」。

> 再补一个回归测试。先用优惠券，再切换商品规格，确认小计和实付金额一起更新。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/preview/continue-task-dark.png">
    <img src="docs/preview/continue-task-light.png" width="100%" alt="继续修改弹窗中已填入回归测试要求，可继续当前会话，或用交接摘要开启新会话">
  </picture>
</p>

原会话可恢复时，可以直接续接。想从新会话开始，就带上交接摘要和最新项目资料。两次任务在「任务记录」里归在一起，之后还能回看当时的修改和验证结果。

## 把项目背景留给下一次任务

| 你想做的事 | 在 OctoDay 里怎么做 |
| --- | --- |
| 让 Agent 知道这次改动的边界 | 把通用规范放进项目，把本期需求、设计稿链接和接口文件放进迭代。提交前核对这次会带上哪些资料。 |
| 先看方案，再决定怎么改 | 先运行只读任务。确认方案后，在「继续修改」中勾选「允许写入工作区」，按提示处理授权。 |
| 每次交付都做同样的检查 | 把分析、实现和核对保存为流水线模板，在执行过程中查看各阶段输出，回答提问、处理审批。 |
| 换到编辑器里继续工作 | 通过 [MCP 共享上下文](docs/task-workflows.md#跨-gui-共享工作区)，让 Cursor、Claude Code 或 Codex 按工作区读取项目资料。 |

## 快速开始

准备好 **Node.js 24+** 和 **pnpm**，在终端运行以下命令。

```sh
git clone https://github.com/ayou33/octoday.git
cd octoday
pnpm install
pnpm octoday dev
```

打开 [http://127.0.0.1:4317](http://127.0.0.1:4317)。在浏览器输入启动终端显示的最新一次性配对码。日常使用也可以运行 `pnpm octoday` 构建并启动。

> [!NOTE]
> 工作台只监听本机地址。新安装的数据默认保存在仓库的 `.octoday/`。执行任务时，所选 Agent 或厂商 API 可能将任务内容和相关文件发送给模型服务。

## 试试第一个任务

1. **登记项目**。在「项目与迭代」点「登记项目」，选择本地代码目录并保存。
2. **连接执行器**。打开「执行配置 → 引擎与 API」。已安装并登录 Codex CLI 的用户可直接检查连接。也可以[接入其他本机 Agent](docs/configuration.md#本机-agent)，包括 Cursor、Claude Code、GitHub Copilot、OpenCode 和 Antigravity。
3. **先读一遍代码**。在项目页打开「新建任务」旁的下拉菜单，选择「运行只读任务」。默认使用本机 Codex，检查通过后填入下面的目标，点「开始只读任务」。

   > 新人要在本地跑通这个项目，第一步该做什么？请从仓库里找出启动命令、必需的环境变量和最小验证步骤。每项附上文件路径，找不到的单独列出。

4. **核对结果**。在「执行过程」查看实时输出，在「任务概览」核对答案。试着点「继续修改」，请它把结果整理成新人的入门清单。

<details>
<summary>想用厂商 API 或其他本机引擎运行只读任务？</summary>

在「引擎与 API」点「配置厂商 API」，选择厂商和模型，填写 API Key，用途选「执行与优化」或「仅任务执行」。保存并检查连接后，在项目设置开启「允许厂商 API 访问项目工作区」，再到只读任务中手动选择该配置。开始后，厂商会收到任务内容、项目上下文和按需读取的文件内容。

选择其他本机引擎时，请留意「无法保证只读」提示。需要严格限制写入时，使用通过只读沙箱检查的 Codex。

</details>

## 深入了解

[运行与配置](docs/configuration.md) · [任务、流水线与上下文](docs/task-workflows.md) · [开发与 HTTP 接口](docs/development.md) · [架构与模块](docs/FEATURES.md)

工作台内的「帮助」也可以按功能搜索操作步骤和常见问题。
