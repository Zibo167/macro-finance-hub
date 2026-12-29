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

---

## 2. 验收与存档日志

第一轮 01–03 阶段 C 白名单（复核 A、B 的本地改动）

- 沿用下列 A 白名单，补充首页 `src/app/page.tsx`、B 的 `src/components/{ui/{Benchmarks,MetadataDrawer,TimeAuditBanner,ArticleCurveReproduce},charts/EChartsClient,mdx/MdxRenderer}.tsx`、`src/components/charts/macroOptions.ts`、`src/app/globals.css` 和利率文章表 1 入口。
- 组件回归用例与辅助函数放在 `src/lib/content/__tests__/`，`package.json`、`package-lock.json` 仅用于 DOM 测试开发依赖。原始数据、线上环境与部署配置不变。

第一轮 01–03 阶段 A 白名单（本地计算与数据，未发布）

- `src/lib/quant/{csv,timeIndex,datasets,metadata,monetary,curvePresets,econometrics}.ts`、`src/lib/pyodide/{types,scripts,sample,modelData}.ts` 及相关 `src/lib/{quant,content,pyodide}/__tests__/*.test.ts`。
- 仅兼容既有计算入口及判定展示的 `src/components/{data/{DataDashboard,Analysis},workbench/{ModelPanel,Results,Workbench},sandbox/PolicyLab}.tsx`。
- 本台账与本地 `macro-handoff/04_交接记录.md`，临时验证在已忽略的 `.handoff/`。不更改部署配置、依赖、原始数据或文章。

| 时间 | 轮次 | 事件 | 详情 |
| :--- | :--- | :--- | :--- |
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
