# PROGRESS.md — Macro-Finance Hub 开发进度与质量台账

> 每轮派单前必读 `SPEC.md` 与本文档；每轮验收通过后即时更新并存档。
> 线上地址：**`https://macro.zibo-zhou.top`**（Cloudflare Workers Static Assets）

## 1. 开发与发布总路线

| 轮次 | 阶段名称 | 核心交付物 | 状态 | 验收结果 |
| :--- | :--- | :--- | :--- | :--- |
| **Round 1** | **高颜值底座** | Next.js 静态导出底座 + 亮色智库 UI、固定顶栏与“微观金融库”切换入口、侧边栏导航、全局搜索（`⌘K`）、MDX + KaTeX 渲染、双学科各 1 篇复杂公式样板文、首批金融公式核 + Vitest | `DONE` | ✅ tsc 0错 / Vitest 87/87 / build 7页 / 浏览器通过 |
| **Round 2** | **知识库填充 + 实战操演** | 补齐双学科全部 10 篇核心知识条目；上线央行政策与收益率曲线沙盒、IRP 抛补套利计算器、蒙代尔-弗莱明交互图、宏观情景测验 | `DONE` | ✅ tsc 0错 / Vitest 139/139 / build 16页 / 零违规 |
| **Round 3** | **宏观数据看板** | 利率/利差/汇率/宏观指标 CSV 导入与校验、3 套内置经典宏观数据集、ECharts 多维对比双轴/标准化图、利差倒挂图与相关性热力图 | `DONE` | ✅ tsc 0错 / Vitest 190/190 / build 17页 / 零违规 |
| **Round 4** | **Pyodide 计量建模工作台** | Web Worker 集成 Pyodide（`numpy`/`pandas`/`scipy`/`statsmodels`）、ADF、ARIMA、GARCH(1,1)、相关性/协整与 VAR 脉冲响应 | `DONE` | ✅ tsc 0错 / Vitest 234/234 / build 18页 / WASM误差 3.58e-6 |
| **Release v1** | **首次上线发布** | 全站浏览器实测 + Cloudflare Workers 静态部署并绑定 `macro.zibo-zhou.top` | `DONE` | ✅ 线上 `https://macro.zibo-zhou.top` 全路由 200 OK |
| **Round 5** | **数据库全维度深度充实** | 知识库 10→18 篇（双学科各 9 章含高阶与危机实证专题，757 处 KaTeX 0 错）、宏观实证数据集 3→6 套、宏观情景测验 8→16 题、补齐 UTF-8 响应头并重新发布上线 | `DONE` | ✅ tsc 0错 / Vitest 287/287 / build 26页 / 线上重部署中 |
| **第一轮改版 01–03** | **本地集成复核** | ADF 与下游判断统一、时间缺口与协整前提保护、三种利差口径及导出复现 | **已完成（仅本地）** | tsc 0 错 / Vitest 364/364 / build 26/26 / WASM 26/26 / 禁用标记 0 |
| **第二轮改版 A + B + C** | **计算、界面与集成复核** | 操演链接、入模统计与诊断、移动端判定、派生列、全局检索及美中历史试点 | **本地完成，待用户确认** | tsc 0 错 / Vitest 528/528，0 跳过、0 警告 / build 26/26 / WASM 32/32 / 快照 9 文件字节一致 / 禁用标记实代码 0 |
| **第三轮改版 A + B + C** | **宏观研究与 Choice 私人库接入** | 本人认证与回退、16 项概览、12 专题、对比与私人计量工作台、数据和权限隔离复核 | `DONE` | 离线模拟另计 4/4，Python 41/41，tsc 0 错，Vitest 576/576（0 跳过、0 警告），build 27/27，资源 162/162，官方 9/9，公开读取私库 0 次。仅用合成库 |
| **Release v3（公网静态上线）** | **Cloudflare 公网部署与实测** | 纯静态 `out/` 部署至 `https://macro.zibo-zhou.top`（Version `34d8d36f-e9d2-499d-8ea7-04ea99991eef`） | `DONE` | ✅ 线上 6 项浏览器验收全过（首页/全局搜索/政策操演/官方试点/工作台/`/private/` 静态隔离/390px & 320px 零横向溢出）；未推送 GitHub、未建定时任务 |
| **第四轮 V4.1 + Release v4.1** | **网页首次激活、在线改密与公开端 P01–P06 修复** | `stage-activation`（Argon2id 24h 单次窗口）、`/auth/activate`、`/auth/change-password` 全设备撤销与既有账号/TOTP 保留、账户安全面板、看板 URL 持久化、极小样本相关性护栏、自动 VAR 暂停与探索模式；公开静态站升级至 `bcb45832-0d3b-4aaa-8786-162ddf97adff` | `DONE（公开站上线；正式私人后端待受控主机）` | ✅ V4.1 包内 69/69、Python 48/48（含 argon2-cffi）、tsc 0 错、Vitest 33 文件 589/589、build 27/27、export 162/162（私库 0 读）、预发布双标签激活/改密实测 6/6、线上公开站 P01–P04 + 隔离实测 5/5；未推 GitHub |

---

## 2. 验收与存档日志

第三轮改版阶段 B、C 白名单（私人工作台与本地集成验收）

- B 的导航、`src/app/private/page.tsx`、`src/app/globals.css`、`src/components/private/` 和本地静态网关。C 仅在这些路径、`src/lib/private/`、`scripts/private-server/` 内复核并修复权限、数据展示和竞态问题，补充测试。
- 本台账、第三轮本机交接记录和忽略目录 `.handoff/` 中的脱敏验证证据。保留第二轮记录和第三轮验收清单原件。

第三轮改版阶段 A 白名单（本人研究服务，只做本地开发）

- `scripts/private-server/` 服务、管理命令、合成测试与说明，`src/lib/private/` 契约、适配器和测试。共享代码仅在 `src/lib/quant/metadata.ts` 增补私人来源枚举，并在 `src/components/ui/MetadataDrawer.tsx` 的穷举类型表补齐相应标签。
- 本台账与本机 `macro-private-v3/05_第三轮交接记录.md`。沿用第二轮未提交版本，不改公开内容、正式快照、静态导出设置或第二轮交接记录。

第二轮改版阶段 B、C 白名单（本地界面与集成复核）

- 沿用 A 的计算和数据范围。B 的界面涉及 `src/app/{layout.tsx,globals.css}`、`src/components/search/GlobalSearchDialog.tsx`、`sandbox/{PolicyLab,Sandbox,ScenarioQuiz}.tsx`、`workbench/{Workbench,ModelPanel,Results}.tsx`、`data/{DataDashboard,Analysis}.tsx` 和 `ui/MetadataDrawer.tsx`，组件路径相对 `src/components/`。
- C 在 `src/lib/content/__tests__/` 和数据模块测试中补集成回归，仅修复确认的口径、交互与边界问题。证据留在本机 `.handoff/` 和 `macro-handoff-v2/05_交接记录.md`，不改原始数据、发布配置或验收清单原件。

第二轮改版阶段 A 白名单（本地计算与数据，未发布）

- `src/lib/{quant,pyodide,content,search,official}/` 内本轮内核、索引与对应测试，`src/types/content.ts`、`public/workers/pyodide-worker.js`。
- `scripts/macro-data/`、`public/official/`、`.gitattributes` 的快照字节保护。组件仅兼容 `src/components/{data,workbench,sandbox,ui}/` 既有入口。
- `vitest.config.ts` 仅传入本地测试 Python 环境变量，`.env.test.local` 和 `.handoff/` 仅供本机验证。本台账与本地 `macro-handoff-v2/05_交接记录.md`。保留原始数据、文章、部署配置与用户已有改动。

第一轮 01–03 阶段 C 白名单（复核 A、B 的本地改动）

- 沿用下列 A 白名单，补充首页 `src/app/page.tsx`、B 的 `src/components/{ui/{Benchmarks,MetadataDrawer,TimeAuditBanner,ArticleCurveReproduce},charts/EChartsClient,mdx/MdxRenderer}.tsx`、`src/components/charts/macroOptions.ts`、`src/app/globals.css` 和利率文章表 1 入口。
- 组件回归用例与辅助函数放在 `src/lib/content/__tests__/`，`package.json`、`package-lock.json` 仅用于 DOM 测试开发依赖。原始数据、线上环境与部署配置不变。

第一轮 01–03 阶段 A 白名单（本地计算与数据，未发布）

- `src/lib/quant/{csv,timeIndex,datasets,metadata,monetary,curvePresets,econometrics}.ts`、`src/lib/pyodide/{types,scripts,sample,modelData}.ts` 及相关 `src/lib/{quant,content,pyodide}/__tests__/*.test.ts`。
- 仅兼容既有计算入口及判定展示的 `src/components/{data/{DataDashboard,Analysis},workbench/{ModelPanel,Results,Workbench},sandbox/PolicyLab}.tsx`。
- 本台账与本地 `macro-handoff/04_交接记录.md`，临时验证在已忽略的 `.handoff/`。不更改部署配置、依赖、原始数据或文章。

| 时间 | 轮次 | 事件 | 详情 |
| :--- | :--- | :--- | :--- |
| 2026-12-29 | Scheme A-1 | 公网同源 `/api/private/*` 加密隧道接入实测通过 | 经用户确认采用本机受控主机 + Cloudflare 免费加密隧道方案，并同步干净公开代码至 GitHub（`Zibo167/macro-finance-hub`）。新增仅拦截 `/api/private/*` 的 Cloudflare Worker 代理（Version `7b3c018c-273e-4cc6-afbc-090018bea649`，`runWorkerFirst: ["/api/private/*"]`）、Cloudflare Tunnel `macro-private-origin` 及本机共享密钥防绕过校验（`X-Macro-Tunnel-Secret`）；所有凭据、令牌与 `cloudflared` 均隔离存放于项目外 `C:\Users\Zhou Zibo\MacroPrivate\`（NTFS 仅限本人与 SYSTEM）。真实浏览器实测通过：离线 503 降级、在线 `https://macro.zibo-zhou.top/api/private/health` 200（`no-store`）、直连隧道源站 403 拦截、公开 `/data/` 200 零影响。待本人自行解压真库至 `C:\Users\Zhou Zibo\MacroPrivate\ChoiceV3` 后执行只读对账并开启 24 小时一次性网页激活窗口。 |
| 2026-12-29 | 第四轮 V4.1 + Release v4.1 | 网页激活/改密集成、公开端 P01–P06 修复与公网静态升级 | 在保留第一至三轮全部功能与 TOTP 认证基础上完成 V4.1 增量移植：后端新增 `stage-activation`（支持 24 小时主机绑定窗口、Argon2id 组合校验与已有账号保护）、`POST /auth/activate`、`POST /auth/change-password`（204 全设备会话撤销并保留 TOTP）及 `GET /auth/session` 不续期；前端新增首次激活表单、账户安全改密面板、未确认退出重试标记与跨标签同步；公开端完成 P01–P06（看板 URL 双向持久化与无效链接拒绝回退、极小样本相关性“样本不足/仅作描述”、单整未定自动 VAR 暂停与显式探索模式）。验证：包内 69/69、Python 48/48、tsc 0 错、Vitest 589/589、build 27/27、`check_export.py` 164 产物零泄漏；临时同源预发布实测 6/6 通过；Cloudflare 公网静态站部署至 Version `bcb45832-0d3b-4aaa-8786-162ddf97adff` 并完成线上 P01–P04 与 `/private/` 隔离实测。34 项验收矩阵留档于 `macro-v4.1/qa/验收矩阵_2026-12-29_v4.1_集成与预发布及公开站.csv`，真库对账与公网私人后端待受控主机获准接入后由本人完成。 |
| 2026-12-29 | Release v3 | 公网 Cloudflare 静态上线并验收通过 | 经用户确认后执行 `cf deploy ./out`（静态资产 213 文件，更新上传 93 文件，零私库/凭据文件），Worker `macro-finance-hub` 线上版本 `34d8d36f-e9d2-499d-8ea7-04ea99991eef`，绑定 `https://macro.zibo-zhou.top`。真实浏览器实测通过：首页与 `Ctrl+K` 分组检索（`10Y-2Y` 6 入口 / `2Y-10Y` 方向提示）、`/sandbox/?preset=article-table-1`（`+54.03 bp` -> `?preset=steady` `+70.2 bp`）、`/data/` 官方试点（`hub-v2-20261229` 美债 `eom +71.00 bp` / `mean +64.23 bp`，中国 `m1_2025` @ `2025-02-14` `-6.1` -> `-6.6`、差值 `-0.5`、反例 `2.1`）、`/workbench/?task=adf`、`/private/` 公开静态隔离（`/api/private/health` 404，安全回退提示且零私库泄漏）、以及 `390×844` 与 `320×568` 移动端零横向溢出。尚未提交或推送至 GitHub。 |
| 2026-12-29 | 第三轮 C · Codex | 本地完成，待用户确认 | 同分支保留 A、B 和公开改动。修复静态白名单、退出与过期清理、切月及入模竞态、缺期断线和 320px 对比控件溢出。公开 528 + A 14 + C 34 = 576，31 个文件全过。Chrome 四档视口实际运行合成库 ADF，移走合成库后五个公开入口、检索、CSV 与异步 ADF 均通过。扫描 164 个产物、可服务资源 162 个，SQLite 打开 0 次。九项证据见本机 `macro-private-v3/05_第三轮交接记录.md` 与 `.handoff/v3-c-*.txt`。数据说明的频率分项与总计相差 4 项、1,172 条，待本人核对真库。未接触加密包，未提交、推送、部署或创建定时任务。 |
| 2026-12-29 | 第三轮 B · 反重力 | 私人工作台接入 | 接入独立登录页、目录与历史、12 专题、三种对齐、周期回看和私人模型。B 记录 542/542、27/27 及合成浏览器证据，C 复核见上。 |
| 2026-12-29 | 第三轮 A · Codex | 本地服务、聚合接口与契约交接 | 从 main 的 b50cc46 保留第二轮工作区，在本地分支 `macro-private-v3-a` 完成。基线 28 文件 528/528，新增 14 项后 29 文件 542/542。Python 38/38，随包离线模拟另计 4/4。全计数合成库通过两项原版校验、对账和回退。静态导出 26/26，扫描 157 文件，回环核对 155 个资源，官方 9 文件保持一致。禁用标记实代码 0，空白检查通过。入口见 `scripts/private-server/README.md` 及本机 `macro-private-v3/05_第三轮交接记录.md`。未接触真实加密包。本人正式接入、系统权限及私人界面待验，未提交、推送、部署或创建调度。 |
| 2026-12-29 | 第二轮 C | 本地集成复核完成 | 在 B 的 476 项上新增 52 项，28 个文件 528/528 通过。修复分享反馈、预热诊断、过期上传与截止日残留、派生列单位和方向、聚合及稀疏序列重导。实跑四类模型、曲线和差值脚本，4 份 XML 复算与隔离回退通过。54 个检索入口本地 HTTP 200。C 复看 B 四档工作台截图，浏览器连接不可用，独立窗口分享用 jsdom 复核。详见本机 `macro-handoff-v2/05_交接记录.md` 与 `.handoff/v2-c-*.txt`。当前无新提交、推送、部署或调度。待用户确认后决定是否提交、推送、部署，公开前仍需核实数据授权。 |
| 2026-12-29 | 第二轮 B | 界面与交互本地交接 | 沿用 A 的接口与快照，完成模型、检索、看板、操演界面及移动端适配。B 记录 476/476、本地浏览器 Pyodide 与 320、390、768、1280px 工作台验收。 |
| 2026-12-29 | 第二轮 A | 本地计算与数据交接 | 基于 main 的 b50cc46。新增 112 项，24 文件 476/476，无跳过或警告。首版 hub-v2-20261229 包含美债 749 对和中国 7 条分版本事实。真实 XML 四份原件摘要匹配，隔离故障演练通过。接口、复核命令及未测界面见本地 `macro-handoff-v2/05_交接记录.md`。未发布。 |
| 2026-12-29 | 第一轮 C · 01–03 | 本地复核完成 | 在 B 的 339 项基础上新增 25 项。严格类型检查 0 错，Vitest 17 文件 364/364，0 跳过、0 警告。Next 导出 26/26 页，Pyodide 26/26 符合预期（含 5 个应拦截用例）。源码及内容 100 文件、扩展扫描 114 文件均无禁用标记。核对 3 条曲线各 120 个期限点、看板 132 期及带口径 CSV 重导，脚本和展示一致。真实双视口引用 B，C 复跑 DOM、静态产物、Python 和 WASM。证据与限制见本地 `macro-handoff/04_交接记录.md` 和 `.handoff/phase-c-*.txt`。未推送、未部署，04 及以后待另行派单。 |
| 2026-12-29 | 第一轮 B · 01–03 | 交互与界面本地交接 | 引用 B 记录。接入口径抽屉、日历审计、文章固定曲线、工作台设定与证据表。B 在 Chromium 桌面 1440×900、手机 390×844 实测五页并留存截图。 |
| 2026-12-29 | 第一轮 A · 01–03 | 计算与数据本地交接 | 原版 287 项。严格类型检查通过，Vitest 14 文件 339/339，Pyodide 0.27.5 本地 WASM 26/26 符合预期（含 5 次应拦截输入），静态导出 26 页，100 个源码与内容文件扫描无命中。未发布。接口、基线与 B 接入见本地 `macro-handoff/04_交接记录.md`。 |
| 2026-12-29 | Init | 独立工作区初始化 | 创建 `C:\Users\Zhou Zibo\Desktop\macro-finance-hub`，写入 `SPEC.md` 与 `PROGRESS.md` |
| 2026-12-29 | Round 1 | 验收通过并存档 | `tsc` 0 错 / Vitest 87/87 / `next build` 7 页 / 浏览器视觉验收全量通过 |
| 2026-12-29 | Round 2 | 验收通过并存档 | `tsc` 0 错 / Vitest 139/139 / `next build` 16 页（10 篇研报 + `/sandbox/`）/ 487 处 KaTeX 0 错 / 零违规 |
| 2026-12-29 | Round 3 | 验收通过并存档 | `tsc` 0 错 / Vitest 190/190 / `next build` 17 页（`/data/` + 3 套经典宏观 CSV）/ 零违规 |
| 2026-12-29 | Round 4 | 验收通过并存档 | `tsc` 0 错 / Vitest 234/234 / `next build` 18 页（`/workbench/` + `pyodide-worker.js`）/ 真实 Pyodide WASM 校验最大误差 `3.58e-6 < 1e-4` |
| 2026-12-29 | Release v1 | 首次线上发布并浏览器实测 | `https://macro.zibo-zhou.top/` 全 5 路由（含实跑 Pyodide ADF）浏览器验证 100% 通过 |
| 2026-12-29 | Round 5 | 数据库深度扩容验收通过 | `tsc` 0 错 / Vitest 287/287 / `next build` 26 页（18 篇研报、757 处 KaTeX 0 错、6 套宏观 CSV、16 道情景测验零死链、联储净流动性恒等误差 `8.88e-16`）/ 全程零熔断 |
