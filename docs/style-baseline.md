# 样式基线与回归矩阵

本文件是样式收敛的共享基线，适用于主工作台、独立 Todo 页和公开协作访客页。设计原则沿用[项目样式分层约定](../AGENTS.md#样式分层与复用)：优先复用 `src/styles/tokens.css` 与 `src/styles/` 中的共享类，不在功能样式里另建色板或平行组件。

现有偏差已由 `scripts/style-debt-baseline.json` 冻结；后续批次只允许减少债务，不新增同类写法。本文件与检查脚本不替代视觉验收，每批改动仍需按下方矩阵人工复查。

## 最小标准基线

### 颜色与主题

- 画布、表面、边框和文本只使用 `--canvas`、`--surface*`、`--line*`、`--ink*`、`--muted*`。
- 交互色使用 `--brand-ink`（链接/文字）、`--brand-500/600`（边框/焦点/图标）、`--brand-tint*`（软底）；实心主按钮沿用 `--primary-1/2` 与 `--on-brand`。
- 语义色只使用 `--ok*`、`--warn*`、`--danger*`、`--alert*`、`--info*`、`--violet*`；计划与日程状态以 `--schedule-*` 为单一来源，不在 `plans.css` 另建 `--plan-tone/fill/ink`。
- 主题切换只通过 `tokens.css` 的 `[data-theme="dark"]` 覆写；功能 CSS 不写死浅色或深色专用色值。动态用户数据与画布绘制色（如计划标记色、运行边框/饰件）除外，但需在代码中注明原因。
- 正文和说明文本维持可读对比度：小字号语义文本目标 ≥ 4.5:1。浅色成功文本使用 `--ok: #0f7a43`，运行中徽标使用高饱和绿底白字 `--status-running-ink: #ffffff`（底 `#008745`，浅深色一致，文字对比度 4.61:1；这是满足 4.5:1 前提下可用的最亮高饱和绿色），橙色警示小字使用 `--alert`（浅底配深橙字，边框/强调仍用 `--orange`），后续新增语义色同样需满足小字号对比度要求。

### 排版

| 角色 | 基线 |
| --- | --- |
| 页面主标题 | `clamp(25px, 2.4vw, 30px)`，移动端 `24px` |
| 对话框/主要卡片标题 | `18px` / `650` |
| 面板标题 | `15px` / `650` |
| 小节标题 | `14px` / `650` |
| 默认正文、控件 | `13px` |
| 次要正文、帮助 | `12.5px` |
| 说明、元信息 | `12px` |
| 徽标、状态 | `11.5px` |
| 计数、眉题 | `11px`（仅此场景使用最小字号） |

- 字号优先使用 `--text-xs/sm/base/md/lg/xl/2xl`；不再新增 `10px`、`10.5px`、`13.5px`、`14.5px` 等近邻值。
- 字重统一使用 `tokens.css` 的 `--weight-*` Token，不再直接写字重数字（仅 `inherit` 除外）：`--weight-regular`（400 正文）、`--weight-medium`（500 弱强调）、`--weight-emphasis`（550 标签强调）、`--weight-control`（600 按钮与交互控件，主工作台、Todo、访客页按钮统一此档）、`--weight-title`（650 面板/卡片/小节标题）、`--weight-strong`（700 页面主标题与强标题）。
- 单位行高统一使用 `--leading-*` Token：`--leading-solid`（1 单行轨道/徽标）、`--leading-tight`（1.2 紧凑单行/眉题）、`--leading-heading`（1.35 卡片与小节标题）、`--leading-compact`（1.4 紧凑标签）、`--leading-ui`（1.5 界面说明）、`--leading-body`（1.55 默认正文）、`--leading-reading`（1.6 输入框与段落）、`--leading-longform`（1.65 长文与帮助）、`--leading-markdown`（1.7 Agent Markdown）。仅固定几何尺寸保留像素行高（如徽标/按钮轨道的 `20px` 等）、`0` 或 `var(--rich-line-height)` / `calc(...)` 几何值。
- 中文界面默认不做负字距；大写眉题可保留 `.12em` 级别字间距。

### 空间、几何与层级

- 布局间距使用 `4 / 8 / 12 / 16 / 20 / 24 / 32px`；图标与文字间可用 `2–6px` 微间距。
- 页面留白沿用 `.main-content`：桌面 `32px 34px 56px`，`≤1050px` 横向 `24px`，`≤760px` 为 `20px 14px 36px`；页面标题区与下方内容的间距统一为桌面 `24px`、移动端 `16px`。
- 面板/行横向内边距：桌面 `20px`，移动端 `14px`；嵌套区域用 `14–16px`。
- 圆角使用 `--radius-check 4`（复选框）与 `--radius-xs 6 / sm 8 / md 10 / card 12 / lg 14 / xl 18 / pill 999`；`50%` 仅用于圆形。
- 控件高度使用 `28 / 32 / 34 / 38px`；`28` 为紧凑图标/标签，`32` 为小控件，`34` 为紧凑按钮/筛选，`38` 为标准按钮/输入。行容器可到 `40–44px`，不新增孤立中间值。
- 描边统一 `1px`；选中与强调使用颜色或 `inset box-shadow`，不改变边框宽度。虚线仅表达“待开始/占位”。
- 阴影只使用 `--shadow-xs/sm/md/lg` 与 `--primary-shadow`；浮层使用 `md/lg`，面板使用 `sm`。
- 全局壳层与浮层层级使用 Token：`--z-sticky`（固定交互坞）→ `--z-topbar`（桌面顶栏）→ `--z-chrome`（窄屏侧栏导航、访客吸顶导航）/ `--z-chrome-front`（窄屏固定快捷操作组）→ `--z-popover`（下拉与弹出浮层）→ `--z-tooltip`（提示浮层）→ `--z-menu`（全局/右键菜单）；新增浮层先补 Token 再使用。
- 局部组件内部堆叠（文字/图标抬升、伪元素装饰垫底、组件内部吸顶表头或角标、拖拽项局部抬升）只允许裸整数 `-1` 至 `3` 或 `auto`，不得用局部裸值跨组件压盖浮层；门禁已禁止 `4` 及以上和 `-2` 及以下裸数值 `z-index`。
- 主工作区最大宽度 `1440px`；Todo `880px`、Guest `840px` 作为独立页面宽度保留，表单对话框保持 `700 / 900 / 1000px`。

### 组件与状态

- 基础组件：Button、IconButton、Input/Select/Textarea/Search、Checkbox/Radio、Panel/Card、ListRow、Status、Chip/Badge、Segmented Tabs、Dialog/ConfirmDialog、Notice/Error、Empty、Progress、Disclosure。
- 状态必须覆盖默认、悬停、激活、选中、聚焦、禁用、加载、错误和空值；同一组件不得在各页面另建外观。
- 键盘焦点使用 `:focus-visible` 的不透明 2px 外框（`--focus-outline`）；输入类聚焦使用 `brand-500` 边框与 3px `--ring`，禁止用低透明度 outline 作为唯一焦点提示。
- 三端确认框（主应用 `ConfirmDialog`、独立 Todo 删除确认、访客 `confirmDialog`）统一初始焦点落在**取消按钮**；Esc/取消关闭后焦点回到打开它的触发控件（卸载延迟宏任务恢复，不覆盖用户新焦点）；有正文的确认框用 `aria-describedby` 关联正文（访客确认框使用 `aria-labelledby` 指向 `<h2>`，不再重复设置同名 `aria-label`）；三端均在 `html:has(dialog:modal)` 下锁定背景滚动（`overflow: hidden; overscroll-behavior: none`）。
- 访客卡片内边距桌面 `20px`、窄屏（`≤560px`）`14px`，卡片阴影使用面板档 `var(--shadow-sm)`；访客 `.btn` 与输入框高度使用 `--control-lg`（38px），紧凑按钮 `.btn.sm` 用 `--control-md`（34px），悬停边框 `--brand-500`、禁用透明度 `--disabled-opacity`，与主应用控件一致。
- 新建任务/续改弹窗（`.composer-layout`）内部列间距统一 `12px`（桌面列间 `18px`、分割线内缩 `18px`），弹窗滚动区内边距 `16px 20px`（窄屏 `16px 14px`）；折叠配置卡 `.optional-fields` 内边距统一 `8px 12px`，窄屏（`≤759px`）保持单列全宽卡片，不拆成半宽多列导致标题折行不齐。
- 禁用态统一使用 `--disabled-opacity` 与默认光标，不另造禁用配色。
- 触屏使用 `.quiet-actions` 与 `@media (hover: hover)`；触屏下操作按钮必须可见。
- 不使用浏览器原生 `window.confirm` / `alert` 承担业务确认或异步错误反馈；统一使用共享 Dialog 体系（访客页使用自定义确认 `<dialog>` 与带 `role="alertdialog"` 的错误 `<dialog>`）。复选框全站统一为 `input[type=checkbox]` 纯 CSS 自绘形态（16×16px、`--radius-check` 圆角、`--muted-2` 边框、选中填充 `--brand-600` 并显示 `--checkbox-check` / `--checkbox-dash` 图标，`forced-colors` 高对比度模式下回退原生 `appearance: auto`），不使用 `accent-color` 或额外 SVG 子节点变体（`.check-soft` 已移除）；文件选择、进度条、颜色输入和折叠三角由共享控件或统一样式接管。
- 表格表头统一走全局 `thead th`（`--surface-2` 背景、`--muted` 文本、`--text-xs`、`--weight-title`），不在各表另设表头字重。密度分两档：默认标准密度 `11px 14px`（首末列外侧 `20px`，如任务历史 `.history-table`）与紧凑变体 `.table-compact`（`8px 10px`，首末列外侧 `12px`，用于 MCP 矩阵 `.mcp-matrix` 与存储统计 `.storage-projects`，帮助表格沿用同一紧凑内边距）。列对齐规则写在组件/表格类选择器上（如 `.help-table :is(th, td):last-child`），不依赖 CSS 导入顺序覆盖全局末列对齐。业务列宽（`.history-col-*`、MCP 矩阵首列 `min-width` 等）由各表保留；宽表放在 `.table-scroll`、`.mcp-matrix`、`.help-table-wrap` 或 `.storage-projects` 等内部横向滚动容器中，不得撑出页面级横向溢出。
- 图标尺寸统一为 `12`（状态、徽标内图标）/`14`（Chevron、元信息、链接箭头）/`15`（行内操作按钮与正文图标）/`17`（列表、表单、侧栏导航与图标按钮）/`20`（区块标题、品牌/展示区图标），TSX 中 `size` 属性只使用这 5 个档位（`tests/style-baseline.test.ts` 守卫）。Lucide 图标尺寸通过组件 `size` prop 渲染宽高，CSS 自定义属性无法直接驱动该 prop，因此不另建 `--icon-*` Token。线宽统一使用 Lucide 默认 `2`（不单独传 `strokeWidth` 覆盖）；垂直对齐沿用 `base.css` 的 `svg { flex-shrink: 0; vertical-align: middle }` 与按钮/图标容器的 flex/grid 居中。

### 响应式

- 跨页面断点：`1360 / 1050 / 940 / 760 / 560 / 460px`；保留的组件内部断点为 `640`、`540` 与成对边界 `1100`（`min/max` 配对）、`760/759`（`min/max` 配对）、`370` 下限；已合并退役 `980`、`900`（并入 `940`），`700`（并入 `640`），`600`（并入 `560`），`520`（并入 `540`），`420`（并入 `460`）——`tests/style-baseline.test.ts` 禁止这 6 个旧断点回潮。
- 触屏 hover：无 `:focus` 配对、非 `.quiet-actions` 的 `:hover` 规则统一置于 `@media (hover: hover)` 内（保留原位置不改变层叠顺序）；带 `:focus-visible` / `:focus-within` 的回退分支保留在媒体查询外，保证键盘与触屏聚焦可用。`.quiet-actions` 与 Todo 行操作（`.todos-item-actions`）在 `@media (hover: none)` 下直接完整可见。
- 窄屏（`≤760px`）`.log-toolbar` 吸顶工具栏内顶距调整为 `14px`（桌面保持 `10px`），避免短视口静置/吸顶首行文字紧贴上方吸顶下缘。
- 组件内部布局优先使用 `@container`，避免把所有响应逻辑堆在页面级 `@media`。
- 视口高度使用 `100dvh`，不使用 `100vh`。
- 移动端顶栏、侧栏、固定交互栏的规则归属工作台壳层，不依赖 CSS 导入顺序。

## 样式债务检查

### 命令

| 命令 | 用途 |
| --- | --- |
| `pnpm style:check` | 扫描样式债务并与 `scripts/style-debt-baseline.json` 比较；超出基线时返回非零退出码 |
| `pnpm style:baseline` | 在确认没有新增债务、且仅减少既有债务后，重新记录基线 |
| `node --test tests/style-baseline.test.ts` | 运行样式基线回归测试；`pnpm test` 会自动包含 |

### 检查范围

检查 [scripts/check-styles.ts](../scripts/check-styles.ts) 扫描 `src/**/*.css`（不含 `src/assets/**`）与 `server/collaboration/guest-styles.ts`：

- **硬编码颜色**：`src/styles/tokens.css` 之外声明值中的 `#hex`、`rgb()/rgba()`、`hsl()/hsla()`。Todo 页面已通过别名引用主 Token；访客页在 `guest-styles.ts` 生成时直接读取 `src/styles/tokens.css` 的 `:root` 与 `[data-theme="dark"]` 声明块（同时注入系统深色媒体回退块），语义别名指向 `--canvas`、`--brand-ink`、`--overlay` 等主 Token，仅保留 `--bg-glow` 等 3 处装饰光晕/投影色值。
- **未使用 CSS 变量**：在 CSS 中定义、但未在 `src` 样式/脚本或访客样式中通过 `var(...)` 引用的自定义属性。
- **非标准字号**：未使用 `var(--text-*)`，且不属于允许值 `11px / 24px / 30px / inherit / clamp(25px, 2.4vw, 30px)` 的 `font-size` 或含 `px` 字号的 `font` 简写。
- **非标准圆角**：`border-radius` 及逻辑角属性的每个空格/`/` 分隔分量都必须是 `var(--radius-*)`（含基于 `--radius-*` 的 `calc(...)`）、`0`、`50%` 或 `inherit`；`var(--radius-sm) 3px` 这类 Token 与裸值混写会被判定违规。
- **裸 `z-index`**：除 `auto`、`var(--z-*)` 与局部堆叠区间整数 `-1` 至 `3` 之外的 `z-index`；`rawZIndex` 基线已收紧为 `0`。

此外，`pnpm style:check` 同时执行两条**硬门禁**（不写入基线 JSON，违规数恒须为 0，任一违规即返回非零退出码）：

- **非标准字重 `nonStandardFontWeights`**：`font-weight` 只能是 `var(--weight-*)` 或 `inherit`。
- **非标准行高 `nonStandardLineHeights`**：`line-height` 只能是 `var(--leading-*)`、`var(--rich-line-height)`、`0`、像素值或含 `calc(...)` 的几何值。

### 已登记的非 Token 字号与圆角例外

以下 **8 处字号**与 **8 处圆角声明**经逐项复核确认为平台或几何显示例外，保留裸值并冻结在 `scripts/style-debt-baseline.json` 中（`nonStandardFontSizes: 8`、`nonStandardRadii: 8`）；`tests/style-baseline.test.ts` 按 `(file, property, value)` 精确签名锁定，同文件等量替换其他值也会失败。后续新增例外须同时更新本表、测试签名清单并确认基线。

**字号例外（8 处）**

| 位置 | 值 | 选择器与保留理由 |
| --- | --- | --- |
| `src/styles/base.css` | `16px` | `h2` 全局基础元素默认字号：介于 `--text-xl`（15px）与 `--text-2xl`（18px）之间的文档级标题兜底，面板/对话框标题由组件类覆盖 |
| `src/styles/responsive.css` | `16px` | `.run-interactions--reply :is(textarea, input[type=password])`（窄屏媒体查询内）：移动端 iOS Safari 输入框聚焦防自动缩放平台限制（<16px 会触发页面放大） |
| `src/styles/run.css` | `16px` | `.run-guidance input[type=text]`（`max-width: 540px` 媒体查询内，由 `520px` 合并而来）：窄屏输入框 iOS 聚焦防缩放平台例外 |
| `src/styles/run.css` | `16px` | `.markdown h2`：Markdown 正文标题层级，需衔接 `h1`（20px）与 `h3`（`--text-lg` 14px），改用 15px 会压缩层级差 |
| `src/styles/run.css` | `20px` | `.markdown h1`：Markdown 正文一级标题阅读层级（区别于界面面板标题 `--text-2xl` 18px） |
| `src/styles/views.css` | `22px` | `.project-icon-preview .project-icon-emoji`：28px 图标预览框内的 Emoji 图形尺寸，属图形尺寸而非文本角色字号 |
| `src/styles/views.css` | `19px` | `.quality-metrics strong`：质量指标 KPI 大数字读数展示字号，不属于正文或标题角色 |
| `src/styles/views.css` | `16px` | `.commands-fold-summary h2`：命令分组折叠标题，沿用全局 `h2` 16px 标题层级 |

**圆角例外（8 处声明，对应 6 条规则）**

| 位置 | 属性与值 | 选择器与保留理由 |
| --- | --- | --- |
| `src/styles/plans.css` | `border-radius: 1px` | `.plan-event-edge::after`：2px 宽 × 9px 高的拖拽指示细条，半径为宽度一半（1px）才能形成两端半圆，最小 Token `--radius-xs`（6px）会改变胶囊造型 |
| `src/styles/run.css` | `border-radius: 2px` | `.conversation-evidence h4::before`：3px 宽装饰竖条的微圆角，6px 会使 3px 宽竖条两端变成半圆头 |
| `src/styles/views.css` | `border-radius: 3px` | `.project-icon-image`：15×15px 小图标缩略图的比例圆角，与图标本身 15px 光学尺寸匹配 |
| `src/styles/views.css` | `border-start-end-radius: 3px`、`border-end-end-radius: 3px` | `.new-task-actions > .button:first-child`：分体按钮（split button）主按钮接缝侧内圆角，收小以避免与相邻按钮外圆角重叠露缝 |
| `src/styles/views.css` | `border-start-start-radius: 3px`、`border-end-start-radius: 3px` | `.new-task-actions > .button:last-child, .new-task-options > .button`：分体按钮下拉侧接缝内圆角（与上一行成对） |
| `src/todos-page/todos.css` | `border-radius: 0 2px 2px 0` | `.todos-doc-progress > span`：1.5px 高进度细轨道填充条的右端微圆角（垂直半径受轨道半高约束），6px 不适用 |

### 限制与使用约定

- 基线按“规则 + 文件”的未处理声明数量冻结，只阻止**净增**；同文件同规则删除一条又新增一条等量替换不会被脚本发现，需在代码审查中核对。
- 不检查 TSX 内联样式、动态画布色、`box-shadow`、间距、过渡和内边距；这些仍按本文件基线与复查执行（字重与非几何行高已纳入 `pnpm style:check` 硬门禁；Todo 刷新规则顺序、访客色板别名、无原生 `alert`/`confirm`、混合圆角拒绝逻辑与 `--canvas` 一致性由 `tests/style-baseline.test.ts` 断言）。
- 修复债务后，先确认浅/深色与窄屏效果，再运行 `pnpm style:baseline` 下调基线；不要为了让检查通过而放宽脚本规则。
- **跨文件搬迁规则时的基线处理**：基线按「规则 + 文件」上限冻结，把既有声明原样搬到另一个文件会触发目标文件上限超限。流程为：(1) 搬迁前记录 `pnpm style:check` 输出的各规则总数；(2) 只做原样搬迁，不修改属性值或顺手新增声明；(3) 搬迁后再次运行 `pnpm style:check` 确认各规则**总数未增加**（仅文件分布变化）；(4) 此时运行 `pnpm style:baseline` 刷新文件分布，并在提交说明中写明属跨文件搬迁；若总数增加则必须先回退多余改动，禁止直接刷新基线掩盖新增债务。
- 后续批次开始时先运行 `pnpm style:check`，结束时再次运行并确认相关规则计数下降或未增加。

## 固定人工回归矩阵

每批样式改动至少在以下页面和状态下复查。视口固定为 `1440×900`、`1050×800`、`760×900`、`560×800`、`390×844`，主题固定为浅色与深色；如涉及动效，额外检查 `prefers-reduced-motion`。

| 界面与入口 | 常规态 | 边界/空值态 | 交互态 |
| --- | --- | --- | --- |
| 项目 `#/projects`、项目/迭代详情 `#/projects/:id`、`/iterations/:iterationId` | 项目列表、迭代导航、最近任务、要素与质量面板 | 无项目、无迭代、归档项目/迭代、空要素、无最近任务 | 新增/编辑/归档/恢复、切换项目与迭代、展开折叠、悬停与键盘聚焦 |
| 任务历史 `#/runs` | 表格、筛选条、分页、会话分组 | 无任务、空筛选结果、归档任务、超长标题/路径 | 搜索、状态/类型筛选、批量选择、归档/删除/恢复、翻页 |
| 任务详情 `#/runs/:id` | 标题、侧栏阶段、上下文/总览/对话/日志页签 | 运行中/失败/阻塞/等待审批、已归档、空上下文、恢复提示 | 审批与提问、输入框聚焦、追加消息、工具折叠、复制、窄屏固定交互栏 |
| 计划 `#/plans` | 月历、工具条、图例、计划项与日期标记 | 无计划项、跨日事件、逾期/未开始/未排期、月份切换 | 新建/编辑/删除、拖拽/调整、右键菜单、日期标记颜色与弹窗 |
| 偏好 `#/preferences`（及提示词/命令/存储/协作） | 主题与语言选择、默认执行器/任务类型、偏好字段 | 未保存、保存成功、字段校验失败、禁用项 | 键盘切换、悬停、加载态、窄屏折行与操作栏 |
| 独立 Todo `/todos` | 手工待办与文档待办分组、计数、筛选 | 无手写待办、无文档、筛选无结果、加载/失败、配对页 | 新增/编辑/删除、展开/收起详情、勾选/完成折叠、触屏操作可见性 |
| 公开协作访客页（协作服务开启后由邀请链接进入） | 请求表单、请求列表、历史记录与主题切换 | 空请求、校验错误、只读/关闭状态、超长说明 | 展开折叠、上传附件、选择迭代、提交后刷新、普通与深色主题 |

> 复核时记录批次名、页面、主题、视口与观察结果；如产生截图，请放入未跟踪的本地验证目录并按 `页面-主题-视口-状态` 命名，不要提交临时截图。

### 2026-12-25 样式收敛矩阵勾选记录（经用户授权按 `/ego-browser` 实测结果勾选）

复核环境：独立隔离实例（随机端口、独立临时 SQLite 数据目录与独立偏好文件，含 1 个项目、1 个迭代、1 条 `start:false` 已保存任务、1 条手工待办与测试记忆）；视口固定 `1440×900 / 1050×800 / 760×900 / 560×800 / 390×844`，浅色与深色全组合。访客页另用独立 HTTPS 协作实例以 Playwright `ignoreHTTPSErrors` 直连验证真实访客 URL，并在 `/ego-browser` 中经本机回环代理访问同一访客服务完成 5 视口 × 2 主题矩阵。截图保存在未跟踪的本地验证目录 `octoday-style-20261225/matrix/`（按 `页面-主题-视口-状态.png` 命名，未提交到仓库）。

| 矩阵行 | 勾选 | 视口 × 主题结果 | 边界/空值与交互观察 |
| --- | --- | --- | --- |
| 项目 `#/projects`、项目/迭代详情 | [x] | 项目列表、项目详情、迭代详情各 10/10 组合无页面级横向溢出，浅/深可读 | 新建/编辑入口正常；新建任务弹窗在 `390px` 折叠卡全宽同宽（331px = 列宽 331px），Esc 后焦点回到「新建任务」按钮（含自动聚焦输入框场景） |
| 任务历史 `#/runs` | [x] | 10/10 组合 `scrollWidth === clientWidth`，标准密度表头 `--weight-title` 650 | 搜索不存在关键词显示「没有匹配的任务」空态且无横溢；表格宽表在 `.table-scroll` 内滚动，批量复选框为统一 16×16 自绘形态 |
| 任务详情 `#/runs/:id` | [x] | 10/10 组合无页面级横向溢出 | 390px 下切换「执行过程 / 任务概览 / 任务上下文 / 工具与日志」4 页签均无横溢；`.log-toolbar` 内顶距实测 `14px`、首行控件距上缘 17px，不再紧贴上方工具条下缘 |
| 计划 `#/plans` | [x] | 10/10 组合无页面级横向溢出 | 月历加载后「添加计划项」弹窗（宽 695px、头/体 `18px 20px`）打开正常，Esc 关闭后焦点回到「添加计划项」按钮 |
| 偏好及提示词/命令/存储/协作 | [x] | `#/preferences`、`#/prompts`、`#/commands`、`#/storage`、`#/collaboration` 各 10/10 组合无横溢 | 偏好标题后间距实测桌面 24px / 390px 16px；复选框浅/深 16×16 `--radius-check` 清晰选中，高对比度回退原生；协作「自启」框 8px 间距、垂直偏差 0 |
| 独立 Todo `/todos` | [x] | 10/10 组合无横溢；另在断点间隙 16 档宽度扫描 0 溢出 | 搜索无结果空态正常且 `390px` 无横溢；工具栏同排搜索与开关 34px、第二行芯片 28px；删除确认初始焦点在取消、正文含目标标题 `aria-describedby`、Esc 焦点回到删除按钮；触屏 `hover: none` 下行操作透明度 `1` |
| 公开协作访客页 | [x] | `/ego-browser`（经回环代理）5 视口 × 浅/深 10/10 无横溢；Playwright 直连真实 HTTPS 在 `1280/1050/760/560/540/390` × 浅/深 12/12 无横溢 | 卡片内边距桌面 20px / 窄屏 14px、按钮与输入框均 38px 高；确认框无重复 `aria-label`、落取消、Esc 焦点回到「退出」按钮、背景滚动锁定；`prefers-reduced-motion` 下过渡为 0s |

补充全局检查：`#/settings`、`#/help`、`#/about` 亦各完成 10/10 组合实测无横溢（帮助表格末列左对齐、单元格 `8px 10px`）；触屏 `hasTouch: true` 实测 `.quiet-actions` 图标与 `.todos-item-actions` 在 `hover: none` 下均直接可见；主应用 `prefers-reduced-motion: reduce` 媒体查询匹配正常。自动化全量终验（最终代码与文档状态）：`pnpm build`、`pnpm style:check` 通过，`pnpm test` **456/456** 通过，`pnpm test:browser` 完整无中断一次 **74/74** 通过（0 失败、0 跳过、退出码 0）。

## 后续批次约定

1. 每批只修改计划列出的文件/组件，先收敛 Token 或共享类，再替换目标范围。
2. 不修改现有文案、交互逻辑、数据绑定、DOM 语义、键盘聚焦、无障碍属性、响应式与多主题兼容。
3. 功能涉及界面帮助时，仍需按 [AGENTS.md](../AGENTS.md#功能更新必须同步帮助文档) 同步更新应用内帮助。
4. 批次完成后输出改动文件、逐处摘要、建议复查组合与遗留项，并运行 `pnpm style:check`、`pnpm build` 与相关测试。
