# PROGRESS.md — Macro-Finance Hub 开发进度与质量台账

> 每轮派单前必读 `SPEC.md` 与本文档；每轮验收通过后即时更新并存档。
> 部署目标：`https://macro.zibo-zhou.top`（Cloudflare Workers Static Assets）

## 1. 四轮开发总路线

| 轮次 | 阶段名称 | 核心交付物 | 状态 | 验收结果 |
| :--- | :--- | :--- | :--- | :--- |
| **Round 1** | **高颜值底座** | Next.js 静态导出底座 + 亮色智库 UI、固定顶栏与“微观金融库”切换入口、侧边栏导航、全局搜索（`⌘K`）、MDX + KaTeX 渲染、双学科各 1 篇复杂公式样板文、首批金融公式核 + Vitest | `DONE` | ✅ tsc 0错 / Vitest 87/87 / build 7页 / 浏览器通过 |
| **Round 2** | **知识库填充 + 实战操演** | 补齐双学科全部 10 篇核心知识条目；上线央行政策与收益率曲线沙盒、IRP 抛补套利计算器、蒙代尔-弗莱明交互图、宏观情景测验 | `DONE` | ✅ tsc 0错 / Vitest 139/139 / build 16页 / 零违规 |
| **Round 3** | **宏观数据看板** | 利率/利差/汇率/宏观指标 CSV 导入与校验、3 套内置经典宏观数据集、ECharts 多维对比双轴/标准化图、利差倒挂图与相关性热力图 | `IN_PROGRESS` | 进行中 |
| **Round 4** | Pyodide 计量建模工作台 | Web Worker 集成 Pyodide（`numpy`/`pandas`/`scipy`/`statsmodels`）、ADF、ARIMA、GARCH(1,1)、相关性/协整与 VAR 脉冲响应 | `LOCKED` | — |
| **Release** | 上线发布 | `cloudflare.config.ts` 配置 + `cf deploy ./out` 绑定 `macro.zibo-zhou.top` 并验证线上可用性 | `LOCKED` | — |

---

## 2. 当前轮次监控：Round 3（宏观数据看板）

- **当前状态**：`IN_PROGRESS`
- **熔断计数器**：`0 / 3`（连续失败达 3 次自动熔断汇报）
- **本轮允许 Codex 创建/修改的文件白名单**：
  - 内置经典宏观数据集：`public/datasets/*.csv`
  - 页面与导航更新：
    - `src/app/page.tsx`, `src/app/globals.css`, `src/app/data/page.tsx`
    - `src/components/layout/TopNav.tsx`
    - `src/components/charts/*`, `src/components/data/*`, `src/components/ui/*`
  - 数据解析与统计内核及单元测试：
    - `src/lib/quant/csv.ts`, `src/lib/quant/datasets.ts`
    - `src/lib/quant/__tests__/*`, `src/lib/content/__tests__/*`
- **本轮严禁触碰**：`SPEC.md`、`PROGRESS.md`、`content/**`、`src/app/workbench/**`

---

## 3. Round 3 自动化验收清单

- [ ] `npx tsc --noEmit` 退出码 `0`
- [ ] `npm run test` 全量通过（含 CSV 解析边界、缺失值处理、描述统计、利差与倒挂占比、基期标准化、相关性矩阵及 3 套内置 CSV 完整性校验，误差 `< 1e-4`）
- [ ] `npm run build` 静态导出构建退出码 `0`（`/data/` 及 `public/datasets/*.csv` 完整输出至 `out/`）
- [ ] 全仓扫描零 `TODO` / `FIXME` / `Coming Soon` / `any`

---

## 4. 验收与存档日志

| 时间 | 轮次 | 事件 | 详情 |
| :--- | :--- | :--- | :--- |
| 2026-12-29 | Init | 独立工作区初始化 | 创建 `C:\Users\Zhou Zibo\Desktop\macro-finance-hub`，写入 `SPEC.md` 与 `PROGRESS.md` |
| 2026-12-29 | Round 1 | 验收通过并存档 | `tsc` 0 错 / Vitest 87/87 / `next build` 7 页 / 浏览器视觉验收全量通过 |
| 2026-12-29 | Round 2 | 验收通过并存档 | `tsc` 0 错 / Vitest 139/139 / `next build` 16 页（10 篇完整研报 + `/sandbox/` 全部交互模块）/ 487 处 KaTeX 0 错 / 零违规标记 |
