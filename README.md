# Macro-Finance Hub（宏观金融研究库）

> 集 **体系化知识库（MDX + KaTeX）**、**交互式实战操演**、**宏观数据看板** 与 **浏览器端 Python 计量建模工作台（Pyodide）** 于一体的静态优先宏观金融研究平台。

- **线上访问**：[https://macro.zibo-zhou.top/](https://macro.zibo-zhou.top/)
- **部署架构**：Next.js 15 App Router 静态导出（`output: "export"`）+ Cloudflare Workers Static Assets（零后端算力成本）

---

## 核心功能模块

### 1. 体系化知识库（`/knowledge/`）
涵盖 **货币银行学（9 章）** 与 **国际金融学（9 章）** 共 **18 篇** 研报级 MDX 专题（757 处 KaTeX 公式推导、机制批注与 `tabular-nums` 实证算例表），支持 `⌘K` / `Ctrl+K` 全文与章节实时检索：
- **货币银行学**：货币供给与信用创造、央行政策工具与利率走廊、利率决定与 Nelson-Siegel 收益率曲线、商业银行资产负债管理（ALM）、通胀与金融危机传导、影子银行与回购抵押品乘数、QE/QT 与影子利率、CBDC 与稳定币、财政货币协调与 FTPL。
- **国际金融学**：国际收支平衡表、利率平价（CIP/UIP）与购买力平价（PPP）、蒙代尔-弗莱明模型与“不可能三角”、外汇市场与风险对冲、全球流动性与美元周期、三代货币危机与突然中断（Sudden Stops）、主权债违约与主权-银行厄运循环、外汇套息交易与 `HML_FX` 因子、国际货币体系与人民币国际化。

### 2. 交互式实战操演（`/sandbox/`）
- **货币银行学沙盒**：央行政策与利率模拟器（调节准备金率、政策利率、通胀预期与产出缺口，实时联动货币乘数、泰勒规则目标利率与 Nelson-Siegel 收益率曲线形态）。
- **国际金融学沙盒**：利率平价（IRP）抛补套利计算器（含买卖价差与交易成本的无套利区间及套利方向）+ 蒙代尔-弗莱明（IS-LM-BP）固定/浮动汇率均衡交互图。
- **宏观情景测验**：16 道真实宏观与国际金融事件三维度传导判断（债市收益率 / 本币汇率 / 广义流动性），即时判分、机制解析并直达对应知识库章节。

### 3. 宏观数据看板（`/data/`）
- 内置 **6 套** 教学模拟经典宏观时间序列 CSV（中美利率与汇率、美欧日政策与通胀、全球流动性与新兴市场、美联储资产负债表与净流动性、中国货币与信用周期、外汇套息与波动率），支持自定义 CSV 拖拽上传与导出。
- 提供双轴原值 / 基期=100 标准化对比主图、双变量利差与倒挂阴影图、相关性热力图及完整描述统计表，支持一键送入计量工作台继续建模。

### 4. Pyodide 浏览器端计量建模工作台（`/workbench/`）
- 通过独立 Web Worker（`public/workers/pyodide-worker.js`）在浏览器端按需运行 Pyodide v0.27.5（`numpy` / `pandas` / `scipy` / `statsmodels`），零服务器开销：
  - **ADF 单位根与平稳性检验**（原序列与一阶差分同步检验 + ACF/PACF 自相关诊断）
  - **ARIMA(p, d, q) 时间序列预测**（点预测、95% 置信区间与 Ljung-Box 残差检验）
  - **GARCH(1,1) 波动率建模**（高斯极大似然估计、波动持续性、半衰期与条件波动率曲线）
  - **相关性、Engle-Granger 协整检验与 VAR(p) 正交脉冲响应（IRF）**

---

## 本地开发与验证

```bash
npm install
npm run dev          # 本地开发预览
npx tsc --noEmit     # TypeScript 严格类型检查
npm run test         # Vitest 单元测试（287 项，含金融公式与计量内核 < 1e-4 精度校验）
npm run build        # 静态导出至 out/
```

## 环境变量

复制 `.env.example` 为 `.env.local` 可自定义跨站切换入口地址：

```bash
NEXT_PUBLIC_MICRO_FINANCE_URL=https://micro.zibo-zhou.top
```

## 工程文档

- 架构、视觉规范与计量精度标准：[SPEC.md](./SPEC.md)
- 多轮开发验收与发布台账：[PROGRESS.md](./PROGRESS.md)
