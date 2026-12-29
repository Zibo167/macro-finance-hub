# SPEC.md — Macro-Finance Hub（宏观金融知识库与计量建模平台）

> 本文档为项目最高技术宪章，由技术总监维护。Codex 在任何开发轮次中不得擅自修改本文档锁定的目录结构、视觉 Token、公式精度标准与验收红线。

## 1. 项目定位与学科范围

**Macro-Finance Hub（宏观金融研究库）** 是面向宏观金融学习、政策推演与实证计量分析的一体化静态优先 Web 平台（线上部署域名：`https://macro.zibo-zhou.top`），涵盖两大学科与三大能力域：

- **学科一：货币银行学（`monetary`）**
  1. 货币供给与创造机制
  2. 中央银行与货币政策工具
  3. 利率决定理论与期限结构（收益率曲线）
  4. 商业银行资产负债管理（ALM）
  5. 通货膨胀与金融危机传导
- **学科二：国际金融学（`international`）**
  1. 国际收支平衡表（BoP）
  2. 汇率决定理论（PPP 购买力平价、IRP 利率平价）
  3. 蒙代尔-弗莱明模型与“不可能三角”
  4. 外汇市场与汇率风险对冲
  5. 全球流动性与美元周期
- **三大功能模块**
  1. **体系化知识库（MDX + KaTeX）**：长文排版、多级目录、全文检索、复杂公式推导与结构化研究注释。
  2. **实战操演（交互沙盒 + 宏观情景测验）**：央行政策与利率/收益率曲线模拟器、利率平价与抛补套利计算器、蒙代尔-弗莱明交互图、真实宏观事件传导测验。
  3. **宏观数据看板 & 浏览器端计量工作台（Pyodide）**：CSV 导入与多维宏观对比图；零后端运行 `numpy` / `pandas` / `scipy` / `statsmodels`，支持 ADF、ARIMA、GARCH(1,1)、相关性/协整检验与 VAR 脉冲响应。

---

## 2. 技术栈与静态部署锁定

| 层级 | 选型 | 说明与约束 |
| :--- | :--- | :--- |
| 框架 | Next.js 15 (App Router) + React 19 + TypeScript (`strict: true`) | 开启 `output: "export"`、`trailingSlash: true`、`images: { unoptimized: true }`，生成纯静态 `out/` 供 Cloudflare Workers Static Assets 零后端部署；严禁使用 `any` |
| 样式 | Tailwind CSS + `@tailwindcss/typography` | Light Mode 优先，全部视觉 Token 通过 CSS 变量统一管理 |
| 知识库渲染 | `@mdx-js/mdx` + `gray-matter` + `remark-gfm` + `remark-math` + `rehype-katex` + `rehype-slug` + `katex` | 构建期静态编译 MDX（配合 `generateStaticParams`），确保 KaTeX 样式与公式零闪烁 |
| 图表引擎 | `echarts`（自封装薄 Client Wrapper，统一 `ResizeObserver` 与销毁逻辑） | 第 2–4 轮统一图表引擎，确保 FT + Stripe 视觉一致性 |
| 浏览器端 Python | `pyodide`（独立 Web Worker 懒加载，官方 CDN `https://cdn.jsdelivr.net/pyodide/v0.27.5/full/`） | 第 4 轮接入，零后端算力成本，严禁阻塞主线程 UI |
| 图标 | `lucide-react` | 统一 `strokeWidth={1.65}`，克制专业 |
| 单元测试 | `vitest` + `@vitest/coverage-v8` | 覆盖全部计量/金融公式与内容索引逻辑 |
| 字体加载 | 本地高质量中英混排字体栈 | **严禁在构建时强依赖外网下载 Google Fonts**，确保离线/受限网络下 `npm run build` 100% 通过 |
| 部署托管 | Cloudflare Workers Static Assets（`cloudflare.config.ts` + `cf deploy ./out`） | 自定义子域名 `macro.zibo-zhou.top`，开启 `observability` 日志与链路追踪 |

---

## 3. 锁定目录结构

```text
macro-finance-hub/
├── SPEC.md                          # [锁死] 架构、UI 规范与精度标准
├── PROGRESS.md                      # [锁死] 轮次进度、文件白名单与验收记录
├── cloudflare.config.ts             # Cloudflare Workers Static Assets 部署配置
├── next.config.ts                   # output: "export", trailingSlash: true
├── tsconfig.json
├── vitest.config.ts
├── package.json
├── content/                         # 知识库 MDX 源文件（单一真相来源）
│   ├── monetary/                    # 货币银行学条目 (*.mdx)
│   └── international/               # 国际金融学条目 (*.mdx)
├── public/
│   ├── datasets/                    # 第 3–4 轮内置经典宏观 CSV 数据集
│   └── workers/                     # 第 4 轮 Pyodide Web Worker 脚本
└── src/
    ├── app/
    │   ├── layout.tsx               # 顶栏、全局 SearchModal、KaTeX CSS 引入
    │   ├── globals.css              # 设计 Token、排版细节、tabular-nums、KaTeX 微调
    │   ├── page.tsx                 # 智库级首页（研究概览、双学科导航、核心指标卡、路线状态）
    │   ├── knowledge/
    │   │   ├── page.tsx             # 知识库总目录与学科筛选
    │   │   └── [discipline]/
    │   │       └── [slug]/
    │   │           └── page.tsx     # 三栏研究阅读页（左导航 / 中正文 / 右大纲 TOC）
    │   ├── sandbox/                 # [第 2 轮创建] 交互沙盒与宏观情景测验
    │   ├── data/                    # [第 3 轮创建] 宏观数据看板
    │   └── workbench/               # [第 4 轮创建] Pyodide 计量建模工作台
    ├── components/
    │   ├── layout/                  # TopNav, Sidebar, TableOfContents, SiteSwitcher, Footer
    │   ├── search/                  # GlobalSearchDialog (Cmd/Ctrl+K)
    │   ├── mdx/                     # MdxRenderer, FormulaBlock, MacroCallout, MetricTable
    │   ├── charts/                  # [第 2 轮起] EChartsClient 统一封装与 FT/Stripe 主题配置
    │   ├── sandbox/                 # [第 2 轮起] 央行政策模拟器、IRP 套利器、MF 图、情景测验
    │   ├── data/                    # [第 3 轮起] CSV 上传解析器、指标多维对比看板
    │   ├── workbench/               # [第 4 轮起] Pyodide 计量终端、模型参数面板、结果检验表
    │   └── ui/                      # 轻量基础原语（Badge, Card, Divider 等）
    ├── lib/
    │   ├── content/                 # MDX 读取、Frontmatter 校验、TOC 提取、搜索索引生成
    │   ├── quant/                   # 纯 TypeScript 金融/宏观数值计算内核（零 React 依赖）
    │   │   ├── monetary.ts          # 货币乘数、泰勒规则、Nelson-Siegel 收益率曲线、样条插值
    │   │   ├── international.ts     # CIP/UIP、无套利区间、PPP、蒙代尔-弗莱明均衡求解器
    │   │   ├── scenarios.ts         # [第 2 轮] 宏观情景测验题库与判分逻辑
    │   │   ├── csv.ts               # [第 3 轮] 宏观 CSV 解析、缺失值处理、衍生利差/同比计算
    │   │   └── __tests__/           # Vitest 标准数值校验测试集（误差 < 1e-4）
    │   └── pyodide/                 # [第 4 轮创建] Worker 桥接、Python 计量源码与解析校验
    └── types/
        └── content.ts               # 学科、文章 Frontmatter、目录树与搜索条目类型定义
```

---

## 4. 界面与视觉美学规范（严格执行）

### 4.1 整体气质
对标 **Financial Times 数字化长文编辑排版 + Stripe Docs 精密信息架构**。默认且专注打磨 **Light Mode（清爽纯白 + 柔和暖灰）**，拒绝廉价后台模板、重阴影、霓虹渐变或无意义装饰。

### 4.2 色彩 Token（与“微观金融库”同源而有辨识度）
| 语义角色 | Hex 色值 | CSS 变量 | 使用场景 |
| :--- | :--- | :--- | :--- |
| 页面主背景 | `#FFFFFF` | `--bg-canvas` | 主阅读画布、顶部导航基色 |
| 卡片/侧栏微底色 | `#F8FAFC` | `--bg-surface` | 侧边栏、指标卡片、代码块与公式块底色 |
| 智库批注微暖底 | `#FAF9F6` | `--bg-editorial` | 政策机制批注、经典案例高亮框 |
| 主文字（深炭灰） | `#0F172A` | `--text-primary` | 标题、核心数值、主正文 |
| 次级正文 | `#334155` | `--text-secondary` | 段落正文、释义文本 |
| 辅助元信息 | `#64748B` | `--text-muted` | 标签、阅读时间、坐标轴刻字 |
| 细边框 | `#E2E8F0` | `--border-subtle` | 所有卡片与面板统一 `1px solid` |
| **主点缀：皇家深海蓝** | `#1E3A8A` | `--accent-royal` | 品牌主色、当前导航激活态、核心公式强调、主 CTA（hover `#1D4ED8`，浅底 `#EFF6FF`） |
| **辅点缀：沉稳琥珀金** | `#B45309` | `--accent-amber` | 宏观警示标签、政策转折提示、徽章描边、焦点装饰线（条纹 `#D97706`，浅底 `#FFFBEB`） |
| 紧缩/正向语义色 | `#047857` | `--semantic-positive` | 利差走阔、套利正收益、平稳性通过 |
| 宽松/负向语义色 | `#BE123C` | `--semantic-negative` | 收益率倒挂、资本外流警示、风险提示 |

### 4.3 排版与细节铁律
1. **中英混排**：
   - 文章主标题与首页大标题使用编辑衬线体栈（`Georgia, "Source Serif 4", "Noto Serif SC", "Songti SC", "STSong", serif`），呈现 FT 智库报告质感；
   - 正文与 UI 使用清晰无衬线体栈（`"Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif`）；
   - 代码、Ticker、统计检验值使用等宽字体栈（`"JetBrains Mono", "Cascadia Code", ui-monospace, monospace`）。
2. **强制等宽数字**：所有宏观指标卡、利率/汇率表、公式算例表、计量检验表必须显式启用 `tabular-nums`（`font-variant-numeric: tabular-nums`），禁止数字列错位。
3. **正文度量**：阅读区单栏最大宽 `72ch`（约 `720px–760px`），行高 `1.8`，段落间距充裕；公式块（`.katex-display`）置于独立柔和浅底容器（`#F8FAFC` + `1px solid #E2E8F0` + 左侧 `3px` 皇家深海蓝竖线），移动端支持横向无破坏滚动。
4. **顶部固定导航与跨站切换入口**：
   - `sticky top-0 z-40 h-16 bg-white/92 backdrop-blur-md border-b border-slate-200`；
   - 左侧：品牌标识（`Macro-Finance Hub` / `宏观金融研究库`）+ 主导航；
   - 右侧：全局搜索按钮（显示 `⌘K` / `Ctrl K` 快捷键提示）+ **跨站切换器（Segmented Switcher）**：`微观金融库 ↗` / `宏观金融库（当前）`，链接读取 `NEXT_PUBLIC_MICRO_FINANCE_URL`（默认 `https://micro.zibo-zhou.top`）。页脚预留返回主站 `https://zibo-zhou.top` 的克制署名入口。
5. **未上线轮次模块的呈现纪律**：
   - **严禁创建空壳页面或 `// TODO` 占位路由**。未开发的模块仅以不可点击的状态徽标展示；每一轮上线的路由都必须达到生产交付水准。

---

## 5. 核心金融公式与计量数值精度规范

所有数值内核模块必须置于 `src/lib/quant/`（第 4 轮 Python 内核置于 `src/lib/pyodide/`），必须配套 Vitest 单元测试，**所有标准数值测试误差严格 `< 1e-4`**：

1. **货币乘数（Money Multiplier）**：
   - 基础式：$m = \frac{1 + c}{r_d + e + c}$；含定期存款扩展式：$m = \frac{1 + c}{r_d + r_t \cdot t + e + c}$，货币供给 $M = m \cdot B$。
   - 边界约束：$r_d, r_t, e, c, t \ge 0$ 且分母 $> 0$，非法输入抛出明确 `RangeError`。
2. **泰勒规则（Taylor Rule）**：
   - 目标利率：$i_t^{\text{target}} = r^* + \pi_t + \alpha_\pi (\pi_t - \pi^*) + \alpha_y (y_t - y^*)$；
   - 利率平滑式：$i_t = \rho i_{t-1} + (1 - \rho) i_t^{\text{target}}$（$\rho \in [0, 1)$）。
3. **收益率曲线插值与 Nelson-Siegel 期限结构**：
   - Nelson-Siegel 即期利率：
     $$y(\tau) = \beta_0 + \beta_1 \left(\frac{1 - e^{-\tau/\lambda}}{\tau/\lambda}\right) + \beta_2 \left(\frac{1 - e^{-\tau/\lambda}}{\tau/\lambda} - e^{-\tau/\lambda}\right)$$
   - 瞬时远期利率：$f(\tau) = \beta_0 + \beta_1 e^{-\tau/\lambda} + \beta_2 \left(\frac{\tau}{\lambda}\right) e^{-\tau/\lambda}$；
   - $\tau \to 0^+$ 需做数值稳定处理（返回 $\beta_0 + \beta_1$，禁止出现 `NaN`）；离散点插值支持自然三次样条（Natural Cubic Spline）及 $10\text{Y}-2\text{Y}$ 期限利差计算。
4. **利率平价（CIP / UIP）与抛补套利边界**：
   - 精确理论远期汇率：$F^* = S \cdot \frac{1 + i_d \cdot \Delta t}{1 + i_f \cdot \Delta t}$；
   - 含买卖价差与交易成本 $\tau_c$ 的无套利区间 $[F_{\min}, F_{\max}]$，输出套利方向（`borrow-domestic` / `borrow-foreign` / `no-arbitrage`）及年化净套利收益（bps）。
5. **购买力平价（PPP）与实际汇率**：
   - $S_{\text{PPP}} = P_d / P_f$，相对 PPP $\Delta S / S = \frac{1+\pi_d}{1+\pi_f} - 1$，实际汇率 $q = S \cdot P_f / P_d$。
6. **蒙代尔-弗莱明（IS-LM-BP）线性均衡求解器（第 2 轮）**：
   - 覆盖固定汇率制与浮动汇率制，以及不同资本流动性系数 $\kappa \in [0, \infty)$ 下的均衡产出 $Y^*$、利率 $r^*$ 与汇率 $e^*$。
7. **浏览器端 Pyodide 计量模块（第 4 轮）**：
   - ADF 检验（`statsmodels.tsa.stattools.adfuller`）、ARIMA(p,d,q)（`statsmodels.tsa.arima.model.ARIMA`）、GARCH(1,1)（基于 `scipy.optimize.minimize` 极大似然估计实现，规避浏览器端 C 扩展包缺失风险，约束 $\omega > 0, \alpha \ge 0, \beta \ge 0, \alpha + \beta < 1$）、Engle-Granger 协整检验（`coint`）与 VAR 脉冲响应（`VAR.irf`），全部与标准基准数值误差 `< 1e-4`（并在 TypeScript 侧配套同口径数学参考核 / 测试用例验证）。

---

## 6. 自动化验收与熔断机制

1. **每轮必过四项机器门禁**：
   - `npx tsc --noEmit`（零类型报错）
   - `npm run test`（Vitest 全量通过，数值校验误差 `< 1e-4`）
   - `npm run build`（Next.js 静态导出生产构建零报错）
   - 静态扫描全仓库无 `TODO` / `FIXME` / 空壳占位页面
2. **文件边界约束**：Codex 每轮仅允许修改 `PROGRESS.md` 当轮登记的白名单路径。
3. **熔断红线**：同一轮次中，若 Codex 连续 3 次提交仍无法通过上述机器门禁，立即触发熔断，停止盲目重试，由技术总监汇总完整报错与根因分析向项目负责人汇报。
