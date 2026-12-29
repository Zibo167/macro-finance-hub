# PROGRESS.md — Macro-Finance Hub 开发进度与质量台账

> 每轮派单前必读 `SPEC.md` 与本文档；每轮验收通过后即时更新并存档。
> 部署目标：`https://macro.zibo-zhou.top`（Cloudflare Workers Static Assets）

## 1. 四轮开发总路线

| 轮次 | 阶段名称 | 核心交付物 | 状态 | 验收结果 |
| :--- | :--- | :--- | :--- | :--- |
| **Round 1** | **高颜值底座** | Next.js 静态导出底座 + 亮色智库 UI、固定顶栏与“微观金融库”切换入口、侧边栏导航、全局搜索（`⌘K`）、MDX + KaTeX 渲染、双学科各 1 篇复杂公式样板文、首批金融公式核 + Vitest | `IN_PROGRESS` | 进行中 |
| **Round 2** | 知识库填充 + 实战操演 | 补齐双学科全部 10 篇核心知识条目；上线央行政策与收益率曲线沙盒、IRP 抛补套利计算器、蒙代尔-弗莱明交互图、宏观情景测验 | `LOCKED` | — |
| **Round 3** | 宏观数据看板 | 利率/利差/汇率/宏观指标 CSV 导入与校验、内置经典宏观数据集、ECharts 多维对比与利差图 | `LOCKED` | — |
| **Round 4** | Pyodide 计量建模工作台 | Web Worker 集成 Pyodide（`numpy`/`pandas`/`scipy`/`statsmodels`）、ADF、ARIMA、GARCH(1,1)、相关性/协整与 VAR 脉冲响应 | `LOCKED` | — |
| **Release** | 上线发布 | `cloudflare.config.ts` 配置 + `cf deploy ./out` 绑定 `macro.zibo-zhou.top` 并验证线上可用性 | `LOCKED` | — |

---

## 2. 当前轮次监控：Round 1（高颜值底座）

- **当前状态**：`IN_PROGRESS`
- **熔断计数器**：`0 / 3`（连续失败达 3 次自动熔断汇报）
- **本轮允许 Codex 创建/修改的文件白名单**：
  - 项目根配置：`package.json`, `next.config.ts`, `tsconfig.json`, `postcss.config.mjs`, `vitest.config.ts`, `.env.example`, `.gitignore`
  - 知识库样板内容：
    - `content/monetary/interest-rates-and-yield-curve.mdx`
    - `content/international/exchange-rate-parity-and-trilemma.mdx`
  - 应用与组件源码：
    - `src/app/layout.tsx`, `src/app/globals.css`, `src/app/page.tsx`
    - `src/app/knowledge/page.tsx`, `src/app/knowledge/[discipline]/[slug]/page.tsx`
    - `src/components/layout/*`, `src/components/search/*`, `src/components/mdx/*`, `src/components/ui/*`
    - `src/lib/content/*`, `src/lib/quant/monetary.ts`, `src/lib/quant/international.ts`, `src/lib/quant/__tests__/*`
    - `src/types/content.ts`
- **本轮严禁触碰**：`SPEC.md`、`PROGRESS.md`、`src/app/sandbox/**`、`src/app/data/**`、`src/app/workbench/**`

---

## 3. Round 1 自动化验收清单

- [ ] `npx tsc --noEmit` 退出码 `0`
- [ ] `npm run test` 全量通过（含货币乘数、泰勒规则、Nelson-Siegel 收益率曲线、CIP/无套利区间、PPP 标准值校验，误差 `< 1e-4`；含内容索引与搜索测试）
- [ ] `npm run build` 静态导出构建退出码 `0`（生成 `out/` 目录，无外网字体报错）
- [ ] 全仓扫描零 `TODO` / `FIXME` / 空壳页面
- [ ] 浏览器视觉验收（亮色智库质感、皇家蓝 + 琥珀金点缀、固定顶栏与跨站切换器、三栏阅读页、KaTeX 公式无截断、`tabular-nums` 对齐、`⌘K` 搜索可用）

---

## 4. 验收与存档日志

| 时间 | 轮次 | 事件 | 详情 |
| :--- | :--- | :--- | :--- |
| 2026-12-29 | Init | 独立工作区初始化 | 创建 `C:\Users\Zhou Zibo\Desktop\macro-finance-hub`，写入 `SPEC.md` 与 `PROGRESS.md`，锁定静态部署目标 `macro.zibo-zhou.top` |
