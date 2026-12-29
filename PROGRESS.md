# PROGRESS.md — Macro-Finance Hub 开发进度与质量台账

> 每轮派单前必读 `SPEC.md` 与本文档；每轮验收通过后即时更新并存档。
> 线上地址：**`https://macro.zibo-zhou.top`**（Cloudflare Workers Static Assets）

## 1. 四轮开发与发布总路线

| 轮次 | 阶段名称 | 核心交付物 | 状态 | 验收结果 |
| :--- | :--- | :--- | :--- | :--- |
| **Round 1** | **高颜值底座** | Next.js 静态导出底座 + 亮色智库 UI、固定顶栏与“微观金融库”切换入口、侧边栏导航、全局搜索（`⌘K`）、MDX + KaTeX 渲染、双学科各 1 篇复杂公式样板文、首批金融公式核 + Vitest | `DONE` | ✅ tsc 0错 / Vitest 87/87 / build 7页 / 浏览器通过 |
| **Round 2** | **知识库填充 + 实战操演** | 补齐双学科全部 10 篇核心知识条目；上线央行政策与收益率曲线沙盒、IRP 抛补套利计算器、蒙代尔-弗莱明交互图、宏观情景测验 | `DONE` | ✅ tsc 0错 / Vitest 139/139 / build 16页 / 零违规 |
| **Round 3** | **宏观数据看板** | 利率/利差/汇率/宏观指标 CSV 导入与校验、3 套内置经典宏观数据集、ECharts 多维对比双轴/标准化图、利差倒挂图与相关性热力图 | `DONE` | ✅ tsc 0错 / Vitest 190/190 / build 17页 / 零违规 |
| **Round 4** | **Pyodide 计量建模工作台** | Web Worker 集成 Pyodide（`numpy`/`pandas`/`scipy`/`statsmodels`）、ADF、ARIMA、GARCH(1,1)、相关性/协整与 VAR 脉冲响应 | `DONE` | ✅ tsc 0错 / Vitest 234/234 / build 18页 / WASM误差 3.58e-6 |
| **Release** | **全站浏览器实测 + 上线发布** | 全站端到端浏览器实测（含实测 Pyodide WASM）+ Cloudflare Workers 静态部署并绑定 `macro.zibo-zhou.top` | `DONE` | ✅ 线上 `https://macro.zibo-zhou.top` 全路由 200 OK |

---

## 2. 验收与存档日志

| 时间 | 轮次 | 事件 | 详情 |
| :--- | :--- | :--- | :--- |
| 2026-12-29 | Init | 独立工作区初始化 | 创建 `C:\Users\Zhou Zibo\Desktop\macro-finance-hub`，写入 `SPEC.md` 与 `PROGRESS.md` |
| 2026-12-29 | Round 1 | 验收通过并存档 | `tsc` 0 错 / Vitest 87/87 / `next build` 7 页 / 浏览器视觉验收全量通过 |
| 2026-12-29 | Round 2 | 验收通过并存档 | `tsc` 0 错 / Vitest 139/139 / `next build` 16 页（10 篇研报 + `/sandbox/`）/ 487 处 KaTeX 0 错 / 零违规 |
| 2026-12-29 | Round 3 | 验收通过并存档 | `tsc` 0 错 / Vitest 190/190 / `next build` 17 页（`/data/` + 3 套经典宏观 CSV）/ 零违规 |
| 2026-12-29 | Round 4 | 验收通过并存档 | `tsc` 0 错 / Vitest 234/234 / `next build` 18 页（`/workbench/` + `pyodide-worker.js`）/ 真实 Pyodide WASM 校验最大误差 `3.58e-6 < 1e-4` / 全程熔断 0/3 |
| 2026-12-29 | E2E QA | 全站浏览器端到端实测 | 5 大核心路由全量实测通过（0 控制台报错、0 失败请求、0 横向溢出；真实浏览器 Pyodide WASM 跑通 ADF 与 Engle-Granger/VAR IRF） |
| 2026-12-29 | Release | 线上发布 | 部署至 Cloudflare Workers (`macro-finance-hub`, Version `19d60695-b2ed-43a4-9857-f61e7d9980a5`)，绑定自定义子域名 `https://macro.zibo-zhou.top` 并验证线上全路由 HTTP 200 |
