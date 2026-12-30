# T01-A 浏览器测试静态清单与隔离/并行风险盘点

- 生成时间：2026-12-30T09:03:25.441Z
- 范围：只读静态扫描 `tests/browser/*.spec.ts`、`tests/support.ts`、`tests/fixtures/`、`package.json`、`pnpm-lock.yaml`；按任务约束未运行浏览器测试、未构建、未发送系统通知。
- 此清单为实施前静态快照，基于 `1eb1d28` 及当时工作区。实际执行结果见[最终验收](formal-acceptance.md)。
- 交付物：`verification/t01/inventory.md`（本文件）与 `verification/t01/inventory.json`（机器可读，供 T01-B/C/主 Agent 使用）。

## 1. 结论摘要

- 浏览器测试文件共 **50** 个；总行数 8591，总字节 549383。
- 静态 `test()` 注册行 **115** 条；实际运行时用例 **116** 个。差异来自 `execution-observation.spec.ts` 第 75–76 行的 `for (const provider of ['cursor','codex'])` 动态注册（1 个源码注册点展开为 2 个用例；该文件 2 行注册 = 3 个运行时用例）。**不能用简单正则或文本搜索统计用例总数。**
- 未发现 `describe`/`suite`、`t.test()` 子用例、`test.skip/only/todo` 或条件注册；但最终仍应以运行时结构化事件逐项核对 116 个用例。
- 所有 50 个文件均使用 `browserHarness`，每个运行时用例都新建独立临时目录、Node 服务进程（`FRONT_DAY_PORT=0` 动态端口、独立数据库/偏好）与全新 headless Chromium 进程；预计一次全量串行运行启动 **116 个服务进程 + 116 个 Chromium 进程**。这是全量回归的主要固定开销。
- 隔离总体良好：通知默认静默（N01）、无跨测试浏览器复用、无真实用户浏览器登录态、无外部网络依赖；但存在两类跨文件共享风险：**端口探测后重绑**与**操作系统级剪贴板**，另有默认继承 HOME/父环境的残留风险。
- 静态发现 116 个用例中 **8 个未显式设置 test timeout**；共 **20 处 `waitForTimeout`（合计 22,610ms）**、11 处 `setTimeout` 固定等待/轮询、13 处显式 wait 超时，以及 `support.ts` 中的 15s 启动超时与 80ms×150 的 `waitForRun` 轮询。
- 并行建议：优先对照 Node 原生 `--test-concurrency=2`（资源允许再试 3）；其次按文件耗时从长到短均衡分片（2 片、片内并发 1），并将端口/剪贴板风险文件放在同一片串行。任何方案必须先在 T01-A 固定基准与运行时用例级对照下证明等价。本文件不做最终采纳结论。

## 2. 验证环境与基线元数据

| 项 | 值 |
| --- | --- |
| 操作系统 | Microsoft Windows 11 专业版（10.0.26300，win32） |
| CPU | 12th Gen Intel(R) Core(TM) i3-12100F，4 物理核 / 8 逻辑处理器 |
| 内存 | 总计约 31.85 GiB（34192400384 字节）；查询时空闲约 8.47 GiB |
| 磁盘 | 查询时 C: 可用约 82.96 GiB |
| Node | v24.15.0（`--test-concurrency`、`--test-shard`、`--test-reporter`、`--test-timeout` 可用） |
| pnpm | 12.5.1 |
| 浏览器解析顺序 | `OCTODAY_BROWSER` → `FRONT_DAY_BROWSER` → Chrome → Edge → 其他 |
| 默认 Chrome | `C:/Program Files/Google/Chrome/Application/chrome.exe`，版本 159.0.8154.113 |
| 备用 Edge | `C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`，版本 159.0.4402.78 |
| 浏览器驱动 | `playwright-core` 1.65.1，`headless: true`，每个用例全新浏览器进程，无持久化用户目录 |
| 构建产物 | `dist/`（含 `dist/index.html`）修改时间 2026-12-30 16:42；哈希见 JSON `baseline.hashes` |
| 关键哈希（sha256） | package.json `69f0e1d2b55fe076…`，pnpm-lock.yaml `6e6a6ed7857447c0…`，tests/support.ts `4f5761462a75d224…`，tests/fixtures/agent.ts `6bf16631db5f4a7e…`（完整值见 JSON） |
| 锁文件 | lockfileVersion 9.0；关键锁定版本：playwright-core 1.65.1、typescript 5.9.3、vite 7.3.8、react 19.3.1、@modelcontextprotocol/sdk 1.32.2 |
| 测试命令 | `pnpm test:browser` = `node --test --test-concurrency=1 tests/browser/*.spec.ts`；`pnpm test` = 逻辑/集成测试（本轮未执行） |

> 基线风险：工作区存在大量未提交/未跟踪修改（61 个已跟踪文件改动，2623 插入/300 删除，加未跟踪项）。T01 计时前必须冻结代码与构建产物，按 `inventory.json` 中的文件哈希校验；不同哈希/浏览器版本的结果不可混合。

## 3. 全部浏览器测试文件清单（50 项）

字段：行数、字节、内容 sha256 前 12 位（完整值在 JSON）、静态注册行、运行时用例数、显式 test timeout、关键标签、并行分类。
运行时用例数 = 静态注册行 + 1（仅 execution-observation 的循环额外产生 1 个用例）。

| 文件 | 行 | 字节 | sha256(12) | 静态注册 | 运行时用例 | test timeout | 关键标签 | 并行分类 |
| --- | ---: | ---: | --- | ---: | ---: | --- | --- | --- |
| `accounts-view.spec.ts` | 82 | 5034 | `833fcf8454c5` | 2 | 2 | 45s | — | parallel-safe |
| `approval-position.spec.ts` | 69 | 4514 | `9f4990ab16f4` | 2 | 2 | 35s | — | parallel-safe |
| `branch-composer.spec.ts` | 43 | 2843 | `53b6cf984870` | 1 | 1 | 45s | 轮询运行状态 | parallel-safe |
| `claude-mcp.spec.ts` | 66 | 3763 | `5bbf042a29ab` | 1 | 1 | 60s | preload、环境覆盖 | parallel-safe |
| `codex-mcp.spec.ts` | 41 | 2652 | `37f9d963e12b` | 1 | 1 | 60s | 环境覆盖、HOME/CODEX覆盖 | parallel-safe |
| `collaboration-knowledge.spec.ts` | 166 | 11693 | `2ec387acf186` | 2 | 2 | 40–45s | 本地HTTP、本地HTTP、端口探测重绑、多上下文/标签、轮询运行状态 | **serial-group-conditional** |
| `collaboration.spec.ts` | 643 | 41313 | `4065a57173c8` | 3 | 3 | 无显式超时(默认) | 本地HTTP、本地HTTP、端口探测重绑、固定等待、轮询运行状态、路由mock | **serial-group-conditional** |
| `continuation-handoff.spec.ts` | 184 | 12503 | `0f1be2ae8bc5` | 4 | 4 | 45s | 合成剪贴板、轮询运行状态 | parallel-safe |
| `cursor-mcp-overview.spec.ts` | 214 | 12886 | `8fe065d31704` | 2 | 2 | 75s | 路由mock | parallel-safe |
| `cursor-mcp.spec.ts` | 103 | 6670 | `015ab64d2905` | 1 | 1 | 75s | — | parallel-safe |
| `cursor-trust.spec.ts` | 55 | 3394 | `2c3bf4d4b09f` | 1 | 1 | 65s | 轮询运行状态 | parallel-safe |
| `engines-view.spec.ts` | 98 | 6236 | `c55ee4a2cecc` | 1 | 1 | 45s | 动态注册 | parallel-safe |
| `execution-observation.spec.ts` | 141 | 8401 | `049545b21030` | 2 | 3 | 45s | 固定等待、preload、环境覆盖、HOME/CODEX覆盖、轮询运行状态、动态注册 | **parallel-safe-dynamic-registration** |
| `experiences-view.spec.ts` | 172 | 11187 | `c58d3b06a6ec` | 3 | 3 | 45s | — | parallel-safe |
| `experiences.spec.ts` | 149 | 9149 | `3913486185aa` | 3 | 3 | 30s | 固定等待、路由mock | parallel-safe |
| `instruction-input.spec.ts` | 168 | 9501 | `b42a410892d4` | 3 | 3 | 45–60s | 合成剪贴板、环境覆盖、HOME/CODEX覆盖、轮询运行状态 | parallel-safe |
| `instructions.spec.ts` | 69 | 4269 | `d255e16a02c4` | 1 | 1 | 45s | — | parallel-safe |
| `knowledge-maintenance-fifth.spec.ts` | 87 | 5780 | `57aa57265242` | 2 | 2 | 60s | 固定等待、轮询运行状态 | parallel-safe |
| `knowledge-reuse-flow.spec.ts` | 99 | 7201 | `23ea32991650` | 2 | 2 | 35–60s | 固定等待、轮询运行状态 | parallel-safe |
| `knowledge-reuse-wrapup.spec.ts` | 273 | 16548 | `7bde928ad0f6` | 2 | 2 | 75s | 固定等待、轮询运行状态 | parallel-safe |
| `knowledge-reuse.spec.ts` | 232 | 15306 | `c842f6b80915` | 2 | 2 | 60–120s | 固定等待、轮询运行状态、路由mock | **parallel-safe-long-waits** |
| `language.spec.ts` | 91 | 5427 | `2e394bf47f01` | 2 | 2 | 无显式超时(默认) | 路由mock | parallel-safe |
| `management-access.spec.ts` | 115 | 6372 | `f48e8289f761` | 3 | 3 | 35–40s；无1项 | 多上下文/标签、preload | parallel-safe |
| `model-options.spec.ts` | 92 | 5028 | `15ac09f9adcf` | 1 | 1 | 60s | 环境覆盖、HOME/CODEX覆盖、路由mock | parallel-safe |
| `navigation.spec.ts` | 43 | 2475 | `8766874137f6` | 1 | 1 | 无显式超时(默认) | — | parallel-safe |
| `pipeline.spec.ts` | 827 | 57273 | `477465930a71` | 1 | 1 | 150s | OS剪贴板、下载、本地HTTP、环境覆盖、HOME/CODEX覆盖、轮询运行状态、路由mock | **serial-group-conditional** |
| `plans.spec.ts` | 311 | 20010 | `57e3d4c6b3e9` | 3 | 3 | 30s | 固定等待、固定时钟 | parallel-safe |
| `preferences-view.spec.ts` | 83 | 4784 | `88b905ba734e` | 1 | 1 | 45s | — | parallel-safe |
| `progress.spec.ts` | 238 | 15270 | `9b1a3f692366` | 4 | 4 | 60s | 合成剪贴板、下载、轮询运行状态 | parallel-safe |
| `project-history-settings.spec.ts` | 64 | 3465 | `f948724f1901` | 1 | 1 | 60s | — | parallel-safe |
| `projects.spec.ts` | 353 | 23476 | `f24b66dfa61f` | 6 | 6 | 30–60s | 固定等待、环境覆盖、HOME/CODEX覆盖、轮询运行状态、路由mock | **parallel-safe-long-waits** |
| `prompts-view.spec.ts` | 62 | 3120 | `3548404b0cb2` | 1 | 1 | 45s | — | parallel-safe |
| `proposal.spec.ts` | 119 | 7668 | `ed3778e1b55b` | 3 | 3 | 45–60s | 轮询运行状态 | parallel-safe |
| `restricted-approval.spec.ts` | 36 | 2522 | `6b7c6ce9f0ce` | 1 | 1 | 45s | 轮询运行状态 | parallel-safe |
| `retry-continue.spec.ts` | 57 | 3239 | `fd077cec4e08` | 1 | 1 | 45s | 轮询运行状态 | parallel-safe |
| `run-exec-meta.spec.ts` | 337 | 20232 | `0fbe2632640d` | 6 | 6 | 30–60s | OS剪贴板、下载、固定等待、preload、环境覆盖、HOME/CODEX覆盖、轮询运行状态 | **serial-group-conditional** |
| `skill-sources.spec.ts` | 188 | 12111 | `6a9c5a77ae74` | 1 | 1 | 60s | — | parallel-safe |
| `skills.spec.ts` | 96 | 6402 | `f35441b3e0a0` | 1 | 1 | 60s | — | parallel-safe |
| `storage-view.spec.ts` | 67 | 3773 | `808076d20ea8` | 1 | 1 | 45s | — | parallel-safe |
| `summary-settings.spec.ts` | 71 | 3934 | `0707ae6554c7` | 1 | 1 | 45s | — | parallel-safe |
| `task-context.spec.ts` | 223 | 15635 | `67fda68948ff` | 3 | 3 | 35–45s | 本地HTTP、轮询运行状态 | parallel-safe |
| `task-creation-ux.spec.ts` | 308 | 18190 | `229dfcaabf17` | 3 | 3 | 60s | 本地HTTP、固定等待、轮询运行状态、路由mock | parallel-safe |
| `task-dialog.spec.ts` | 389 | 28923 | `e50ace9ac465` | 8 | 8 | 30–60s | 固定等待、路由mock | **parallel-safe-long-waits** |
| `task-history.spec.ts` | 278 | 16677 | `12c36940c642` | 2 | 2 | 30s | — | **parallel-safe-time-sensitive** |
| `task-notifications.spec.ts` | 244 | 13409 | `450eb545accb` | 6 | 6 | 30–60s | 通知配置、通知record、桌面探针preload、固定等待、preload、环境覆盖、轮询运行状态 | **parallel-safe-caution** |
| `tasks.spec.ts` | 437 | 29671 | `88b0c6a2a23f` | 7 | 7 | 30–60s | 合成剪贴板、固定等待、固定时钟、preload、环境覆盖、HOME/CODEX覆盖、轮询运行状态、路由mock | **parallel-safe-long-waits** |
| `templates-view.spec.ts` | 91 | 5045 | `a9472b1379e3` | 2 | 2 | 45s | — | parallel-safe |
| `todos.spec.ts` | 75 | 4913 | `1202ff7cf406` | 1 | 1 | 无显式超时(默认) | — | parallel-safe |
| `web-login-browser.spec.ts` | 68 | 4271 | `946f11bc9918` | 2 | 2 | 45–60s | preload、环境覆盖 | parallel-safe |
| `workspace-usage.spec.ts` | 74 | 5225 | `af876d3f6e59` | 1 | 1 | 45s | 环境覆盖、HOME/CODEX覆盖 | parallel-safe |

分类计数：parallel-safe 39（其中普通、长等待、时间敏感、动态注册等细分见上表）、serial-group-conditional 4（两个协作文件、pipeline、run-exec-meta）、parallel-safe-caution 1（task-notifications）。其余特殊说明见 `inventory.json` 的 `files[].notes`。

## 4. 动态注册与用例计数依据

- 文件：`tests/browser/execution-observation.spec.ts`
- 循环位置：第 75 行，`for (const provider of ['cursor', 'codex'] as const) {`
- 注册位置：第 76 行，`test(provider + ' 跨页主动提示与用户纠偏', { timeout: 45000 }, async t => { ... })`
- 循环值：`cursor`、`codex`；展开的两个用例名称：`cursor 跨页主动提示与用户纠偏`、`codex 跨页主动提示与用户纠偏`（各 timeout 45000ms）。
- 该文件另有第 8 行的静态用例，故 **该文件 2 个静态注册 → 3 个运行时用例**；整套测试 **115 静态注册 → 116 运行时用例**。
- 不能仅用正则统计 `test(`：该文件正则只看到 2 个；且 `.test(` 正则匹配、`.spec.ts` 中以字符串形式出现的测试名都可能干扰。正确做法：T01-C 使用 `node --test --test-reporter` 事件或结构化报告输出每个用例的完整层级、名称、源码位置和结果，并与基准逐项比对。
- 已排查但未发现：`describe/suite`、`t.test` 子用例、`test.skip/only/todo`、条件注册（`if (...) test(`）、模板字符串测试名、辅助函数内注册测试。
- 建议 T01-C 同时记录同名用例出现序号 / 源码行列（Node 事件包含 `file` 与 `line`/嵌套层级）；分片比对基于「相对路径 + 完整父子名称 + 源码位置 + 同名序号」的多重集。

## 5. 支持能力、隔离机制与共享资源风险

### 5.1 `tests/support.ts` 提供的隔离（每个用例）

| 能力 | 实现与结论 |
| --- | --- |
| 临时目录 | `harness()` 用 `mkdtemp(realpath(tmpdir()) + '/front day test-')` 创建唯一目录；项目目录、wrapper 脚本（各引擎命令）、skills-home、数据目录、偏好文件、通知日志、桌面调用日志均在其中；`t.after` 递归删除（maxRetries: 5）。 |
| 服务启动/端口 | 每个用例 spawn `node server/index.ts`（可带 preload），`FRONT_DAY_PORT=0` 动态端口；stdout 匹配监听地址，超过 15s 杀进程报错；随后 POST `/api/session` 配对拿 cookie。 |
| 数据隔离 | `FRONT_DAY_DATA_DIR`、`FRONT_DAY_PREFERENCES_FILE` 唯一；`OCTODAY_SKILLS_HOME` 默认指向临时目录（除非调用方显式给 HOME/USERPROFILE/OCTODAY_SKILLS_HOME）；`CLAUDE_CODE_EXECUTABLE` 默认指向不存在的路径；PATH 前置临时 wrapper 目录。 |
| 通知隔离（N01） | 未设置 `OCTODAY_TEST_NOTIFICATIONS` 或显式 `undefined` → 一律 `silent`；非法值在 spawn 前抛错；继承的父环境通知键先删除再写入；silent 默认写测试通知日志路径且设置 `OCTODAY_DISABLE_COLLAB_NOTICES=1`；只有 `task-notifications.spec.ts` 显式 `record` 且用 `desktop-notification-probe` preload 拦截/记录桌面命令并断言日志不存在。 |
| 浏览器隔离 | `launchBrowser()` 每个用例新起 headless Chromium（Chrome 优先），不传 userDataDir，无持久 profile、无用户登录态；`browserHarness` 将当前测试服务的 cookie 以 `storageState` 注入新 page/context。多页面/多上下文仅在同一用例内有明确意图时使用（如协作双协作者、管理多标签）。 |
| 清理 | `t.after` 依次调用可选 beforeClose → browser.close() → app.stop()（kill 并等 exit）→ h.cleanup() → 可选 cleanup()（如删除下载目录）。 |

### 5.2 共享资源风险与需注意场景

| 编号 | 类别 | 涉及文件 | 级别 | 建议 |
| --- | --- | --- | --- | --- |
| SR-01-port-probe-rebind | fixed/dynamic port | `collaboration.spec.ts`<br>`collaboration-knowledge.spec.ts` | medium | Keep both collaboration files in the same shard / serial group relative to each other; validate under concurrency N=2 and 3 before allowing parallel. |
| SR-02-os-clipboard | clipboard | `pipeline.spec.ts`<br>`run-exec-meta.spec.ts` | medium | Prefer serializing pipeline.spec.ts and run-exec-meta.spec.ts relative to each other (same shard sequential or serial group); confirm multi-round stability under chosen strategy. |
| SR-03-downloads | download directory | `pipeline.spec.ts`<br>`run-exec-meta.spec.ts`<br>`progress.spec.ts` | low | Safe in parallel; verify no leftover node_modules/.handoff-downloads-* after failed/killed runs. |
| SR-04-home-and-engine-config | user home / engine config directories | `all (via tests/support.ts)`<br>`projects.spec.ts`<br>`workspace-usage.spec.ts` | low-medium | Run benchmark with a clean, fixed env; audit both directory trees before/after runs for stray .cursor/.codex/.claude writes; keep HOME overrides for any new workspace-sharing test. |
| SR-05-notifications-N01 | system notifications | `task-notifications.spec.ts`<br>`all (via tests/support.ts)` | low | Preserve N01 behavior during any scheduler/reporting change; independent reviewer must confirm no silent-mode bypass and no real OS notification in record/real paths. |
| SR-06-browser-context-and-focus | browser session / focus / visibility | `all` | low | Do not reuse browser processes across tests without proving context/cookie/cache/permission/localStorage/login/logout isolation and close recovery (T01-D). Monitor active=true foreground assertion under concurrency. |
| SR-07-http-servers-and-routes | local HTTP servers / route mocks | `pipeline.spec.ts`<br>`task-context.spec.ts`<br>`task-creation-ux.spec.ts` | low | Safe in parallel; ensure fixture servers are closed even on failure (t.after present). |
| SR-08-shared-state-and-artifacts | cross-file shared state / filesystem writes | `all` | low | Re-verify cleanup after killed shards; scheduler must not set a shared temp/data/download dir across shards. |
| SR-09-resource-contention-and-parallel-budget | CPU/memory/process budget | `all` | high-for-timing | Cap total concurrent browser tests to 2 initially, test 3 if resource stable; never run multiple Agents/full suites simultaneously; never double-layer (shard process concurrency × Node concurrency). |
| SR-10-time-dependent-tests | wall-clock date | `task-history.spec.ts`<br>`plans.spec.ts`<br>`tasks.spec.ts` | low | Run comparison rounds within same calendar day or record date; not a serial constraint. |

补充说明：

- 固定端口：未发现硬编码服务端口；应用统一 `FRONT_DAY_PORT=0`。协作文件使用「listen(0) 取端口 → close → 让协作 HTTPS 服务绑定该端口」的探测-重绑模式，存在 TOCTOU 竞态（高并发下可能偶发绑定失败）。
- 目录/共享临时目录：除 `pipeline.spec.ts` 在仓库 `node_modules/.handoff-downloads-*` 创建唯一临时下载目录（Windows 长临时路径下 Chrome 会取消下载而做的规避，t.after 清理）外，所有写入都在每个用例独立 mkdtemp 目录内；无跨文件共享可变目录。默认 Playwright 下载目录随浏览器进程独立临时目录。
- 剪贴板：`pipeline.spec.ts`（1 处）与 `run-exec-meta.spec.ts`（2 处）授予 `clipboard-read/write` 并立即 `navigator.clipboard.readText()`；Windows 剪贴板为 OS 全局资源，跨文件并发时可能互相影响。其余剪贴板用例是页面内合成 `ClipboardEvent`（continuation-handoff、instruction-input、tasks）或 stub `navigator.clipboard`（progress.spec.ts），不触碰系统剪贴板。
- 窗口焦点/可见性：全部 headless；未发现 `hasFocus`/`visibilityState` 断言；键盘/鼠标/page 操作均在各自页面内。唯一相关点是 `task-notifications.spec.ts` record 用例第 230–231 行断言 presence 上报 `active: true`（前台弹出路径），需在并发过程中复核 headless 页面可见性/前台语义是否稳定。
- 浏览器复用：当前无任何跨用例浏览器复用；若未来试验复用，必须先证明 Context、cookie、缓存、权限、localStorage、登录态以及关闭/崩溃恢复完全隔离（T01-D 验收项）。
- 环境变量与 HOME：`serve()` 会合并父 `process.env`；仅清理通知键并覆盖上述变量。默认不覆盖 HOME/USERPROFILE，父进程若带 `FRONT_DAY_FIXTURE_*`、`CODEX_HOME`、`CLAUDE_*`、`CURSOR_*` 等可能影响测试；涉及 workspace MCP 自动写入的用例已显式覆盖 HOME/USERPROFILE/CLAUDE_CONFIG_DIR（projects 第 2 个用例、workspace-usage）。`OCTODAY_BROWSER`/`FRONT_DAY_BROWSER` 可改变浏览器选择。建议基准环境固定且干净。
- 本地 HTTP 服务：`pipeline.spec.ts`、`task-context.spec.ts`、`task-creation-ux.spec.ts` 用 `createServer(...).listen(0,'127.0.0.1')` 并 `t.after` 关闭；`page.route` 仅拦截页面请求。无真实外网依赖（外部 URL 仅作为数据文本或 example.invalid）。
- 时间：`task-history.spec.ts` 用真实本地日期 `localPlanDate(new Date())`，跨午夜/月末可能导致结果变化；`plans.spec.ts`、`tasks.spec.ts` 用 `page.clock.setFixedTime` 固定时间。并行本身不影响，但基准与对照轮次应尽量同日完成并记录。
- 端口/资源上限：机器 4 物理核/8 线程、约 32GiB 内存；每个并发文件最多同时运行 1 个用例（各文件内顶层 test 默认顺序执行，未设置 test concurrency），因此并发 N 个文件≈N 个 Node 服务 + N 个 Chromium（外加 fixture 子进程）。禁止在多个 Agent 之间同时各跑全量或双层放大并发。

## 6. 固定等待、轮询与超时

### 6.1 代码中的显式等待与超时选项

> `page.waitForTimeout` 合计 22610ms（20 处）。以下 kind 为 JSON 枚举：`page.waitForTimeout`、`sleep(setTimeout)`（含轮询上限）、`explicit-timeout-option`（waitFor/goto 等超时上限，非固定等待）。`pipeline.spec.ts:227` 的 `setTimeout(...,750)` 位于写入的测试命令字符串内，供子进程运行使用，不属于测试自身等待。

| 位置 | 类型 | 毫秒 | 说明 |
| --- | --- | ---: | --- |
| `collaboration.spec.ts:341` | page.waitForTimeout | 200 | settle before reading computed colors |
| `collaboration.spec.ts:532` | page.waitForTimeout | 200 | settle after status reload |
| `collaboration.spec.ts:542` | page.waitForTimeout | 200 | settle after status reload |
| `collaboration.spec.ts:551` | page.waitForTimeout | 200 | settle after status reload |
| `execution-observation.spec.ts:23` | sleep(setTimeout) | 80（轮询上限×50） | poll execution-observation snapshot until review appears (<=4s if immediate) |
| `experiences.spec.ts:110` | page.waitForTimeout | 250 | wait for modal scale animation |
| `experiences.spec.ts:140` | explicit-timeout-option | 4500 |  |
| `experiences.spec.ts:147` | explicit-timeout-option | 4500 |  |
| `knowledge-maintenance-fifth.spec.ts:54` | sleep(setTimeout) | 250（轮询上限×12） | retry followup until fixture turn accepts (<=3s) |
| `knowledge-reuse-flow.spec.ts:25` | sleep(setTimeout) | 250（轮询上限×8） | retry followup until fixture turn accepts (<=2s) |
| `knowledge-reuse-wrapup.spec.ts:34` | sleep(setTimeout) | 250（轮询上限×16） | retry followup until fixture turn accepts (<=4s) |
| `knowledge-reuse-wrapup.spec.ts:135` | explicit-timeout-option | 5000 |  |
| `knowledge-reuse-wrapup.spec.ts:143` | explicit-timeout-option | 5000 |  |
| `knowledge-reuse.spec.ts:178` | sleep(setTimeout) | 150（轮询上限×21） | retry archive while project_busy (<=3.15s) |
| `knowledge-reuse.spec.ts:196` | page.waitForTimeout | 500 | settle before closing dialog |
| `knowledge-reuse.spec.ts:219` | sleep(setTimeout) | 350 | artificial route delay for double-submit/weak network path (350ms) |
| `plans.spec.ts:50` | page.waitForTimeout | 80 | settle month transition |
| `plans.spec.ts:64` | page.waitForTimeout | 80 | settle month transition |
| `plans.spec.ts:148` | page.waitForTimeout | 300 | settle calendar interaction |
| `progress.spec.ts:33` | explicit-timeout-option | 20000 |  |
| `progress.spec.ts:62` | explicit-timeout-option | 20000 |  |
| `project-history-settings.spec.ts:22` | explicit-timeout-option | 30000 |  |
| `projects.spec.ts:271` | sleep(setTimeout) | 8600 | artificial route delay to simulate timeout path (8.6s) |
| `projects.spec.ts:291` | explicit-timeout-option | 15000 |  |
| `projects.spec.ts:311` | sleep(setTimeout) | 300 | settle after double-click save before negative assertion |
| `projects.spec.ts:344` | sleep(setTimeout) | 150（轮询上限×21） | retry archive while project_busy (<=3.15s) |
| `run-exec-meta.spec.ts:30` | explicit-timeout-option | 8000 |  |
| `run-exec-meta.spec.ts:55` | explicit-timeout-option | 8000 |  |
| `run-exec-meta.spec.ts:70` | sleep(setTimeout) | 40（轮询上限×20） | layout stability sampling 20x40ms per viewport inside page.evaluate (~4.8s total per test) |
| `task-creation-ux.spec.ts:276` | page.waitForTimeout | 200 | negative assertion settle |
| `task-dialog.spec.ts:139` | page.waitForTimeout | 300 | settle before negative request assertion |
| `task-dialog.spec.ts:292` | page.waitForTimeout | 5600 | negative assertion after dialog close (5.6s > poll interval) |
| `task-dialog.spec.ts:333` | explicit-timeout-option | 9000 |  |
| `task-dialog.spec.ts:336` | page.waitForTimeout | 200 | settle after releasing held response |
| `task-dialog.spec.ts:353` | sleep(setTimeout) | 5800 | artificial route delay to simulate slow context-difference response (5.8s) |
| `task-dialog.spec.ts:359` | explicit-timeout-option | 10000 |  |
| `task-dialog.spec.ts:383` | explicit-timeout-option | 9000 |  |
| `task-dialog.spec.ts:387` | page.waitForTimeout | 1200 | negative assertion after close (1.2s) |
| `task-notifications.spec.ts:165` | page.waitForTimeout | 2400 | silent mode: exceed fallback window and assert no toast/desktop call |
| `task-notifications.spec.ts:202` | page.waitForTimeout | 2600 | explicit undefined silent: exceed fallback window |
| `task-notifications.spec.ts:240` | page.waitForTimeout | 2300 | record mode: wait beyond fallback window to assert no desktop write |
| `tasks.spec.ts:380` | page.waitForTimeout | 700 | negative assertion settle |
| `tasks.spec.ts:383` | page.waitForTimeout | 4800 | negative assertion after review failure (4.8s) |
| `tasks.spec.ts:431` | page.waitForTimeout | 300 | settle before review failure response |

### 6.2 支持层与轮询等待

| 位置 | 类型 | 毫秒 / 上限 | 说明 |
| --- | --- | --- | --- |
| `tests/support.ts:72` | 服务启动超时 | 15000ms | 未输出监听地址则杀子进程报错 |
| `tests/support.ts:158-167` | `waitForRun` 轮询 | 80ms × 最多 150 次（约 12s + 请求耗时） | 轮询运行状态；状态进入 failed/succeeded/stopped 且不满足时提前结束 |
| `tests/support.ts:100` | 服务停止 | 无超时包装 | 等待 child exit 事件 |
| `execution-observation.spec.ts:23` | 轮询 | 80ms × 50（约 4s 上限） | 等待 execution-observation.review |
| `knowledge-maintenance-fifth.spec.ts:54` | 轮询重试 | 250ms × 12（约 3s） | 追加消息被运行中 fixture 接受 |
| `knowledge-reuse-flow.spec.ts:25` | 轮询重试 | 250ms × 8（约 2s） | 同上 |
| `knowledge-reuse-wrapup.spec.ts:34` | 轮询重试 | 250ms × 16（约 4s） | 同上 |
| `knowledge-reuse.spec.ts:178`、`projects.spec.ts:344` | 轮询重试 | 150ms × 21（约 3.15s） | project_busy 时重试归档 |
| `run-exec-meta.spec.ts:70` | 页面内采样 | 40ms × 20 × 6 视口（约 4.8s/用例） | 布局稳定性采样循环 |

### 6.3 默认等待与超时设置

- `page.setDefaultTimeout`：49 个文件设置了 5000–16000ms 不等的默认定位超时（各文件具体值见 JSON `files[].defaultTimeouts`）；仅 1 个文件未显式设置，使用 Playwright 默认 30s。多数集中在 8000–12000ms。
- test timeout：115 个静态注册中 8 个未显式设置（collaboration.spec.ts 3 个、language.spec.ts 2 个、management-access.spec.ts 1 个、navigation.spec.ts 1 个、todos.spec.ts 1 个）；其余为 30s–150s。最长：pipeline 150s、knowledge-reuse 120s、cursor-mcp/cursor-mcp-overview/knowledge-reuse-wrapup 75s、collaboration 无超时（Node 默认无上限）。
- 慢测试/长尾高风险文件（静态推断，需以实际计时为准）：
  - `pipeline.spec.ts`：单文件 827 行、仅 1 个用例、150s 超时，含多阶段流水线、下载、剪贴板、本地 HTTP 源、多个任务运行；最长单测，分片时会造成明显长尾，应优先排期或单独占一片。
  - `knowledge-reuse.spec.ts`：单用例 120s，多轮运行+轮询重试；`knowledge-reuse-wrapup/flow/maintenance-fifth` 同样有多次任务运行与 250ms 轮询。
  - `task-dialog.spec.ts`：固定等待 5.6s + 5.8s 路由延迟 + 1.2s + 300/200ms；8 个用例。
  - `projects.spec.ts`：8.6s 路由延迟模拟超时、两次归档轮询重试、6 个用例。
  - `task-notifications.spec.ts`：3 个静默/record 用例各固定等待 2.3–2.6s 以超过回退窗口，另加任务运行等待。
  - `tasks.spec.ts`：固定等待 4.8s + 0.7s + 0.3s，7 个用例。
  - `collaboration.spec.ts` / `collaboration-knowledge.spec.ts`：HTTPS 多页面、多协作者、4×200ms 固定等待、无显式 test 超时。
  - `cursor-mcp*.spec.ts`、`claude-mcp.spec.ts`、`codex-mcp.spec.ts`、`cursor-trust.spec.ts`：多次 fixture 调用/大弹窗交互，超时 60–75s。
  - `run-exec-meta.spec.ts`：第 37 行布局采样约 4.8s/用例，且含下载/剪贴板用例。

## 7. 串行候选与并行策略建议

### 7.1 建议保留串行/同片的结构性场景（非全部必须全局串行）

1. **协作 HTTPS 端口探测组**（`collaboration.spec.ts`、`collaboration-knowledge.spec.ts`）：两文件内均存在 listen(0)→close→重绑同一端口；应放同一分片/串行执行，避免跨分片同时探测；至少要在并发 2/3 下多轮验证无绑定竞争。
2. **操作系统剪贴板组**（`pipeline.spec.ts`、`run-exec-meta.spec.ts`）：三处 grantPermissions 写读系统剪贴板；建议彼此串行（同一分片顺序执行），或作为串行组排在总耗时计算内。
3. **通知前台 record 用例**（`task-notifications.spec.ts`）：N01 下默认静默，不发送真实系统通知；record 用例依赖页面 active=true，保留 preload 探针并在并发下核验；若出现前台语义抖动再列入串行。
4. **浏览器复用假设**：当前无复用；未证明隔离前禁止采用浏览器进程复用优化，保持每用例独立浏览器/串行语义。
5. 其余文件虽无共享可变状态，但**全量回归调度本身必须全局限流**：同一机器同一时刻只允许一个调度者驱动，并发上限在进程级共享；多 Agent 分工时每个 Agent 只能领取互斥分片，禁止各自跑全量。

### 7.2 候选方案对比（供 T01-B 实测筛选）

| 方案 | 机制 | 适合/不适合 | 取舍与建议 |
| --- | --- | --- | --- |
| S0 串行基准 | 现有 `pnpm test:browser`（`--test-concurrency=1`） | 全部；作为对照与回退 | 无竞争、可追溯；116 次服务+浏览器启动/清理串行，CPU 利用低。保留默认命令直到等价与收益证明。 |
| S1 Node 原生受控并发 | `node --test --test-concurrency=2 tests/browser/*.spec.ts`（资源允许再试 3，4 需谨慎） | 全部 parallel-safe 文件；最简单；不适合把端口/剪贴板风险组放进会并发执行的不同文件槽 | 无额外依赖/脚本；单一调度器；文件内用例默认顺序（未设置 test concurrency），最大同时在跑用例数=N。缺点：不按耗时排序，长文件可能拖尾；需实测并发 2 的首跑失败/不稳定与资源峰值。建议优先与串行对照，先 2 后按资源试 3。 |
| S2 固定文件分片 | `node --test --test-shard=k/N tests/browser/*.spec.ts` 或两个互斥文件清单；片内 `--test-concurrency=1`；先两片 | 所有文件；需确定性分配；不适合简单按字母切分把协作/剪贴板组分开或造成严重负载不均 | 每片独立进程、独立输出/清理；易配合两 Agent 互斥清单；需汇总器校验并集=基准且交集为空。 |
| S3 耗时均衡分片（LPT） | 读取历史每文件耗时，从长到短依次放入当前预计总耗时最少的分片；新文件/改名/无历史文件必须纳入（给保守默认值或先放最轻片、不得遗漏）；串行组作为整体权重分配；两片、片内并发 1 | 所有文件；特别适合 pipeline/knowledge-reuse 等长文件造成的长尾；缺点是需要保存历史耗时并用基准哈希防护过期数据 | 推荐在 S1 之后作为主要分片候选；必须重新校验当前文件清单并集（含新增/改名/删除）、运行时用例多重集一致；分片数增加收益需实测。 |
| S4 多 Agent 分块 | 主 Agent 生成不可重叠清单/分片，各 Subagent 按统一 runId、基准、资源预算独立执行；主 Agent 汇总校验 | 任意划分；适合复核/运维并行，不是单机最大提速手段 | 需严格限制总并发（例如 2 个 Agent × 每片并发 1），禁止重复领取或各自全量；报告需带相同运行编号与基准摘要，否则拒绝合并。 |
| S5 其他优化 | 单次构建供所有分片复用；保留/优化真实就绪等待；仅对已证明无必要的固定等待改为状态等待；夹具初始化本身较小；控制高负载并发 | 构建复用适用于所有；固定等待多数用于超时/回退/负向断言（如 8.6s 记忆超时、2.3–2.6s 通知回退、5.6/5.8s 差异请求），不得盲删或缩短；浏览器复用未证明隔离前不可用 | 优先级低于调度方案；任何等待调整必须单独证明不改断言、不降标准且通过等价校验。 |

Node 24 已确认支持 `--test-shard` 与 `--test-reporter`/`--test-reporter-destination`（可结合结构化报告实现 T01-C；实际报告格式与用例事件字段需由 T01-C 验证）。小样本历史数据（来自系统优化清单，非本次实测）：4 文件 8 用例串行 38.353s、Node 并发 2 为 26.353s、双进程分片 23.492s；仅作为候选探索依据，不能代替全量三组交替对照。

## 8. 静态盘点未覆盖项与交接建议

- 本任务未执行任何浏览器测试/构建，**未得到每文件实际耗时、服务启动/浏览器启动/执行/等待/清理/报告汇总拆分、首跑失败、跳过/取消/超时/不稳定统计**；需由 T01-A 运行时基线在固定代码、固定构建、固定浏览器与权限环境下采集，并保留原始证据。
- 静态统计的 116 个运行时用例需由 Node 结构化报告逐项复核（尤其动态参数化名称、同名区分、跳过/取消）；分片校验必须基于完整用例多重集，而不是数量或输出顺序。
- 未检查 `tests/browser/{collaboration,engine-mcp,resource-access,web-login}/` 子目录（当前 glob 只匹配顶层 `*.spec.ts`）；若未来浏览器入口扩展，需要重新盘点。
- 环境空闲内存/磁盘为扫描时点值，当前机器可能同时有其他 Agent 进程；T01 正式计时应确认无其他测试/构建干扰。
- 建议 T01-B 先做代表性样本筛选（覆盖长测试、通知、协作、剪贴板、纯 UI 文件），再对入围方案与串行基准做 3 组交替全量对照；T01-C 同步实现结构化报告与故障注入校验；T01-D 独立复核动态端口、目录/偏好/下载隔离、N01 静默、无残留服务/浏览器/订阅及并发上限。任何等价性或不稳定问题未解决时保留串行默认。
