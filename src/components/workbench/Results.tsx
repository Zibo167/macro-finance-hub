import { useState, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, Copy, Info, Layers, Play, Split } from "lucide-react";
import type { EChartsOption } from "echarts";
import { EChartsClient } from "@/components/charts/EChartsClient";
import {
  adfSeriesOptions, arimaOptions, correlogramOptions, garchOptions, irfOptions, matrixOptions, residualOptions,
} from "@/components/charts/workbenchOptions";
import { MetadataDrawer } from "@/components/ui/MetadataDrawer";
import { reproductionCode } from "@/lib/pyodide/scripts";
import type {
  AdfEvidence, AdfResult, ArimaResult, CointVarResult, GarchResult, ModelRequest, ModelResult, TestResult,
} from "@/lib/pyodide/types";

function number(value: number | null, digits = 4) {
  if (value == null || !Number.isFinite(value)) return "—";
  return value !== 0 && (Math.abs(value) < 10 ** -digits || Math.abs(value) >= 1e6)
    ? value.toExponential(3) : value.toFixed(digits);
}

function prob(p: number | null) {
  return p != null && p < 0.0001 ? "< 0.0001" : number(p);
}

function stars(p: number | null) {
  return p == null ? "" : p < 0.01 ? "***" : p < 0.05 ? "**" : p < 0.1 ? "*" : "";
}

function probSign(value: number) {
  return (value < 0.0001 ? "" : "= ") + prob(value);
}

const regressionLabels = { c: "含截距 (c)", ct: "截距与趋势 (ct)", n: "无截距 (n)" } as const;

function specLabel(ev: Pick<AdfEvidence, "regression" | "autolag" | "lag">) {
  const reg = regressionLabels[ev.regression];
  const lag = ev.autolag === "fixed" ? `固定 ${ev.lag ?? 0} 阶` : ev.autolag;
  return `${reg} · ${lag}`;
}

function Finding({ title, children, tone = "default" }: {
  title: string;
  children: ReactNode;
  tone?: "default" | "warning";
}) {
  return <section className="wb-finding" data-tone={tone} role="status"><h2>{title}</h2><p>{children}</p></section>;
}

function Plot({ title, option, large = false }: { title: string; option: EChartsOption; large?: boolean }) {
  return <figure className="lab-chart">
    <figcaption>{title}</figcaption>
    <div className={large ? "wb-plot wb-wide" : "wb-plot"}><EChartsClient label={title} option={option} /></div>
  </figure>;
}

function Table({ title, headers, footnote, wide = false, summaryStrip, children }: {
  title: string;
  headers: string[];
  footnote?: string;
  wide?: boolean;
  summaryStrip?: ReactNode;
  children: ReactNode;
}) {
  return <section className="lab-chart">
    <div className="wb-table-head">
      <h3>{title}</h3>
      {wide && <span className="wb-scroll-hint">← 左右滑动或方向键查看全部列 →</span>}
    </div>
    {summaryStrip}
    <div
      className="wb-table"
      data-sticky-end={wide ? "true" : undefined}
      role="region"
      tabIndex={0}
      aria-label={`${title}，可左右滚动查看全部列`}
    >
      <table className="tabular-nums" aria-label={title}>
        <thead><tr>{headers.map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
    <p className="lab-note">
      {footnote ?? "***、**、* 分别表示在 1%、5%、10% 水平上显著。破折号表示无法可靠估计。"}
    </p>
  </section>;
}

const testHeaders = ["t 统计量", "5% 临界值", "近似 p 值", "1% 临界值", "10% 临界值"];
function TestCells({ test }: { test: TestResult }) {
  return <>
    <td>{number(test.statistic)}<sup>{test.stars}</sup></td>
    <td>{number(test.criticalValues["5%"])}</td>
    <td>{prob(test.pValue)}</td>
    <td>{number(test.criticalValues["1%"])}</td>
    <td>{number(test.criticalValues["10%"])}</td>
  </>;
}

function AdfDisagreement({ evidence, context }: { evidence: AdfEvidence; context?: string }) {
  const { level, diff } = evidence;
  if (!level.disagreement && !diff.disagreement) return null;
  return <aside className="wb-callout-warn" role={context ? "note" : "alert"}>
    <div className="wb-callout-head">
      <AlertTriangle size={16} strokeWidth={1.65} />
      <strong>{context && `${context} · `}边界分歧说明（以 5% 临界值为准）</strong>
    </div>
    {[level, diff].map((row, i) => row.disagreement && row.explanation && (
      <p key={i}><strong>{i ? "一阶差分" : "原序列"}（近似 p {probSign(row.pValue)}）</strong> {row.explanation}</p>
    ))}
  </aside>;
}

function Adf({ result }: { result: AdfResult }) {
  const [form, setForm] = useState<"level" | "diff">("level");
  const { level, diff, comparisons } = result;
  const hasDisagreement = level.disagreement || diff.disagreement;
  const undecided = result.integrationOrder === "undetermined";

  return <>
    <Finding title={"单位根检验 · " + result.orderLabel} tone={hasDisagreement || undecided ? "warning" : "default"}>
      当前设定：{specLabel(result)}（连续原序列 {result.sampleSize} 期）。按未舍入统计量与 5% 左尾临界值比较：
      原序列{level.reject5pct ? "拒绝" : "不能拒绝"}单位根（t = {number(level.statistic)}，5% 临界值 {number(level.criticalValues["5%"])}，近似 p {probSign(level.pValue)}）；
      一阶差分{diff.reject5pct ? "拒绝" : "不能拒绝"}单位根（t = {number(diff.statistic)}，5% 临界值 {number(diff.criticalValues["5%"])}，近似 p {probSign(diff.pValue)}）。
    </Finding>

    <AdfDisagreement evidence={result} />

    {result.warning && (
      <aside className="wb-callout-info" role="note">
        <div className="wb-callout-head">
          <Info size={16} strokeWidth={1.65} />
          <strong>单整阶数与设定提醒</strong>
        </div>
        <p>{result.warning}</p>
      </aside>
    )}

    <Table
      title={`ADF 单位根检验 · ${specLabel(result)}`}
      headers={["序列", ...testHeaders, "滞后", "有效 nObs", "5% 判定"]}
      footnote="判定与星号（*** 1%、** 5%、* 10%）严格按未舍入统计量与对应左尾临界值比较（stat < crit），近似 p 值仅供参考。nObs 为剔除滞后后的回归有效样本数。"
      wide
      summaryStrip={
        <div className="wb-decision-strip tabular-nums" aria-label="ADF 5% 判定摘要">
          {[level, diff].map((test, i) => (
            <div key={i} className="wb-decision-chip" data-pass={test.reject5pct}>
              <span>{i ? "一阶差分" : "原序列"}</span>
              <strong>{test.reject5pct ? "拒绝" : "不拒绝"}</strong>
              <small>t = {number(test.statistic)}{test.stars} vs {number(test.criticalValues["5%"])}</small>
            </div>
          ))}
        </div>
      }
    >
      {[level, diff].map((test, i) => <tr key={i} data-disagreement={test.disagreement}>
        <th scope="row">
          {i ? "一阶差分" : "原序列"}
          {test.disagreement && <span className="wb-badge-warn">边界分歧</span>}
        </th>
        <TestCells test={test} />
        <td>{test.usedLag}</td><td>{test.nObs}</td>
        <td data-pass={test.reject5pct}>{test.reject5pct ? "拒绝" : "不拒绝"}</td>
      </tr>)}
    </Table>

    {comparisons.length > 1 && (
      <Table
        title="多设定并排对照（一阶差分行与综合判定）"
        headers={["回归与选阶", "原序列期数", "差分滞后", "估计 nObs", "差分统计量", "5% 临界值", "近似 p 值", "差分 5% 判定", "判定结论"]}
        footnote={result.selectionNote}
        wide
        summaryStrip={
          <div className="wb-decision-strip tabular-nums" aria-label="多设定对照判定摘要">
            {comparisons.map(item => (
              <div
                key={`chip-${item.regression}-${item.autolag}-${item.lag ?? "auto"}`}
                className="wb-decision-chip"
                data-pass={item.integrationOrder === "I(1)" || item.integrationOrder === "I(0)"}
              >
                <span>{specLabel(item)}</span>
                <strong>{item.orderLabel}</strong>
                <small>差分 {item.diff.reject5pct ? "拒绝" : "不拒绝"} · t = {number(item.diff.statistic)}{item.diff.stars}</small>
              </div>
            ))}
          </div>
        }
      >
        {comparisons.map((item, idx) => {
          const isCurrent = idx === 0;
          return (
            <tr key={`${item.regression}-${item.autolag}-${item.lag ?? "auto"}`} data-current={isCurrent}>
              <th scope="row">
                {specLabel(item)}
                {isCurrent && <span className="wb-badge-active">当前</span>}
                {(item.level.disagreement || item.diff.disagreement) && <span className="wb-badge-warn">分歧</span>}
              </th>
              <td>{item.sampleSize}</td>
              <td>{item.diff.usedLag}</td>
              <td>{item.diff.nObs}</td>
              <td>{number(item.diff.statistic)}<sup>{item.diff.stars}</sup></td>
              <td>{number(item.diff.criticalValues["5%"])}</td>
              <td>{prob(item.diff.pValue)}</td>
              <td data-pass={item.diff.reject5pct}>{item.diff.reject5pct ? "拒绝" : "不拒绝"}</td>
              <td data-pass={item.integrationOrder === "I(1)" || item.integrationOrder === "I(0)"}>
                {item.orderLabel}
              </td>
            </tr>
          );
        })}
      </Table>
    )}
    {comparisons.slice(1).map(item =>
      <AdfDisagreement key={specLabel(item)} evidence={item} context={`对照 · ${specLabel(item)}`} />)}

    <div className="wb-pair">
      <Plot title="原序列" option={adfSeriesOptions(result, "level")} />
      <Plot title="一阶差分" option={adfSeriesOptions(result, "diff")} />
    </div>
    <div className="wb-heading">
      <h3>相关性诊断</h3>
      <div className="data-switch" role="group" aria-label="相关性诊断序列">
        {(["level", "diff"] as const).map(key =>
          <button type="button" key={key} aria-pressed={form === key} onClick={() => setForm(key)}>
            {key === "level" ? "原序列" : "一阶差分"}
          </button>)}
      </div>
    </div>
    <div className="wb-pair">
      <Plot title="自相关 · ACF" option={correlogramOptions(result[form], "acf")} />
      <Plot title="偏自相关 · PACF" option={correlogramOptions(result[form], "pacf")} />
    </div>
    <p className="lab-note">虚线为白噪声假设下的 95% 近似置信界限，±1.96 / √N = ±{number(result[form].bound)}。</p>
  </>;
}

function FitTable({ result }: { result: ArimaResult | GarchResult }) {
  const symbols: Record<string, string> = { mu: "μ", omega: "ω", alpha: "α", beta: "β" };
  return <Table title="参数估计" headers={["参数", "估计值", "标准误", result.task === "arima" ? "z 统计量" : "t 统计量", "p 值"]}>
    {result.parameters.map(param => <tr key={param.name}>
      <th scope="row">{symbols[param.name] ?? param.name}</th>
      <td>{number(param.coef, 6)}<sup>{stars(param.pValue)}</sup></td>
      <td>{number(param.stdErr, 6)}</td>
      <td>{number("z" in param ? param.z : param.t)}</td><td>{prob(param.pValue)}</td>
    </tr>)}
  </Table>;
}

function Stats({ items }: { items: [string, string][] }) {
  return <dl className="wb-stats">{items.map(([name, value]) =>
    <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;
}

function Arima({ result }: { result: ArimaResult }) {
  const { ljungBox: lb, forecast, lower, upper, adfEvidence } = result;
  const last = forecast.length - 1;
  return <>
    <Finding title={`未来 ${forecast.length} 期预测（d = ${result.d}）`}>
      第 {forecast.length} 期点预测为 {number(forecast[last])}，95% 预测区间为 [{number(lower[last])}, {number(upper[last])}]。
      Ljung–Box Q({lb.lag}) = {number(lb.statistic)}，在 5% 水平下{lb.pValue < 0.05
        ? "拒绝残差无自相关的原假设，建议调整阶数。" : "不能拒绝残差无自相关的原假设。"}
    </Finding>
    {adfEvidence && (
      <aside className="wb-callout-info" role="note">
        <div className="wb-callout-head">
          <Info size={16} strokeWidth={1.65} />
          <strong>自动差分依据（{specLabel(adfEvidence)}）</strong>
        </div>
        <p>
          按未舍入统计量与 5% 左尾临界值判定该序列为 <strong>{adfEvidence.orderLabel}</strong>（原序列 t = {number(adfEvidence.level.statistic)}，
          5% 临界值 {number(adfEvidence.level.criticalValues["5%"])}；一阶差分 t = {number(adfEvidence.diff.statistic)}，
          5% 临界值 {number(adfEvidence.diff.criticalValues["5%"])}），自动取差分阶数 d = {result.d}。
        </p>
      </aside>
    )}
    {adfEvidence && <AdfDisagreement evidence={adfEvidence} context="自动差分依据" />}
    <Stats items={[["AIC", number(result.aic, 2)], ["BIC", number(result.bic, 2)],
      ["LogLik", number(result.logLikelihood, 2)], ["Ljung–Box p 值", prob(lb.pValue)]]} />
    <Plot title="样本内拟合与样本外预测" option={arimaOptions(result)} large />
    <p className="lab-note">样本内误差　RMSE {number(result.rmse)}　 MAE {number(result.mae)}。T 为最后一个完整观测期。</p>
    <FitTable result={result} />
  </>;
}

function Garch({ result, periods, pct }: { result: GarchResult; periods: number; pct: boolean }) {
  const unit = pct ? "%" : "";
  return <>
    <Finding title="波动率持续性">
      α + β = {number(result.persistence)}，满足协方差平稳约束。条件方差偏离长期水平后，
      {result.persistence > 0 ? "约需 " + number(result.halfLife, 2) + " 期衰减一半。" : "冲击不延续至下一期。"}
      年化值按每年 {periods} 期计算，{pct ? "单位为百分比。" : "单位与原序列的差分一致。"}
    </Finding>
    <Stats items={[["持续性 α + β", number(result.persistence)], ["半衰期", number(result.halfLife, 2) + " 期"],
      ["无条件波动率", number(result.unconditionalVolatility) + unit], ["年化波动率", number(result.annualizedVolatility) + unit]]} />
    <FitTable result={result} />
    <p className="lab-note">LogLik {number(result.logLikelihood)}　 AIC {number(result.aic)}　 BIC {number(result.bic)}。
      标准误按数值 Hessian 近似，处于约束边界时需谨慎解读。</p>
    <Plot title="条件波动率 σₜ" option={garchOptions(result, "volatility")} />
    <Plot title={(pct ? "对数收益率" : "一阶差分") + "与波动通道"} option={garchOptions(result, "returns")} />
  </>;
}

function Joint({
  result, y, x, busy = false, onReturnAdf, onRunExploratoryVar,
}: {
  result: CointVarResult;
  y: string;
  x: string;
  busy?: boolean;
  onReturnAdf?: (column?: string) => void;
  onRunExploratoryVar?: () => void;
}) {
  const [impulse, setImpulse] = useState(0);
  const [response, setResponse] = useState(1);
  const {
    coint, columns, lag, integrationEvidence, cointegrationPrerequisiteMet, cointegrationWarning,
    varTransform, varPaused, exploratory, autoGate, uncertainVariables, irf,
  } = result;
  const options = columns.map((key, i) => <option key={key} value={i}>{key}</option>);
  const evidenceOrder = [y, x, ...columns.filter(col => col !== y && col !== x)];

  return <>
    <Table
      title="前置步骤 1 · 各变量单整阶数证据（按 5% 临界值）"
      headers={["变量", "角色", "原序列 t", "原序列 5% 临界", "一阶差分 t", "差分 5% 临界", "单整判定", "协整前提"]}
      footnote={`ADF 设定为 ${specLabel(integrationEvidence[y])}，按未舍入统计量与对应左尾临界值判断（*** 1%、** 5%、* 10%）。标准 Engle–Granger 协整检验要求 Y 与 X 均为 I(1)。`}
      wide
      summaryStrip={
        <div className="wb-decision-strip tabular-nums" aria-label="各变量单整与协整前提摘要">
          {evidenceOrder.map(col => {
            const ev = integrationEvidence[col];
            if (!ev) return null;
            const isPair = col === y || col === x;
            const ok = ev.integrationOrder === "I(1)";
            return (
              <div key={`chip-${col}`} className="wb-decision-chip" data-pass={isPair ? ok : undefined}>
                <span>{col}</span>
                <strong>{ev.orderLabel}</strong>
                <small>{isPair ? (ok ? "满足协整前提" : "未满足前提") : "仅用于 VAR"}</small>
              </div>
            );
          })}
        </div>
      }
    >
      {evidenceOrder.map(col => {
        const ev = integrationEvidence[col];
        if (!ev) return null;
        const role = col === y ? "协整 Y" : col === x ? "协整 X" : "VAR 变量";
        const isPair = col === y || col === x;
        const ok = ev.integrationOrder === "I(1)";
        return (
          <tr key={col}>
            <th scope="row">{col}</th>
            <td>{role}</td>
            <td>{number(ev.level.statistic)}<sup>{ev.level.stars}</sup></td>
            <td>{number(ev.level.criticalValues["5%"])}</td>
            <td>{number(ev.diff.statistic)}<sup>{ev.diff.stars}</sup></td>
            <td>{number(ev.diff.criticalValues["5%"])}</td>
            <td data-pass={isPair ? ok : undefined}>{ev.orderLabel}</td>
            <td data-pass={isPair ? ok : undefined}>
              {isPair ? (ok ? "满足 I(1)" : "未满足") : "仅用于 VAR"}
            </td>
          </tr>
        );
      })}
    </Table>
    {evidenceOrder.map(col =>
      <AdfDisagreement key={col} evidence={integrationEvidence[col]} context={col} />)}

    {!cointegrationPrerequisiteMet ? (
      <aside className="wb-callout-warn" role="alert">
        <div className="wb-callout-head">
          <AlertTriangle size={16} strokeWidth={1.65} />
          <strong>标准 Engle–Granger 协整检验前提未满足</strong>
        </div>
        <p>{cointegrationWarning}</p>
        <p>下方仅保留描述性水平 OLS 方程与残差图供结构对照，不给出协整 t 统计量或长期均衡显著性结论。</p>
      </aside>
    ) : (
      coint.statistic !== null && (
        <>
          <div className="wb-prereq-ok">
            <CheckCircle2 size={15} strokeWidth={1.65} />
            <span>{y} 与 {x} 在当前设定下均判为 I(1)，满足标准 Engle–Granger 两步协整检验前提。</span>
          </div>
          <Finding title="Engle–Granger 协整检验">
            检验统计量 {number(coint.statistic)}<sup>{coint.stars}</sup>
            （5% 临界值 {number(coint.criticalValues["5%"])}，近似 p {probSign(coint.pValue)}），
            按 5% 临界值{coint.reject5pct ? "拒绝无协整的原假设。" : "不能拒绝无协整的原假设，长期均衡关系证据不足。"}
          </Finding>
          <Table
            title="Engle–Granger 两步协整检验"
            headers={["回归", ...testHeaders, "5% 判定"]}
            footnote="判定与星号严格依据未舍入 Engle–Granger 统计量与左尾临界值比较，近似 p 值仅供参考。"
            wide
            summaryStrip={
              <div className="wb-decision-strip tabular-nums" aria-label="协整检验判定摘要">
                <div className="wb-decision-chip" data-pass={coint.reject5pct}>
                  <span>{y} 对 {x}</span>
                  <strong>{coint.reject5pct ? "拒绝无协整" : "不能拒绝"}</strong>
                  <small>t = {number(coint.statistic)}{coint.stars} vs {number(coint.criticalValues["5%"])}</small>
                </div>
              </div>
            }
          >
            <tr>
              <th scope="row">{y} 对 {x}</th>
              <TestCells test={coint} />
              <td data-pass={coint.reject5pct}>{coint.reject5pct ? "拒绝无协整" : "不能拒绝"}</td>
            </tr>
          </Table>
        </>
      )
    )}

    <p className="wb-equation">
      {cointegrationPrerequisiteMet ? "协整水平回归：" : "描述性水平 OLS（非协整推断）："}
      {y} = {number(coint.intercept)} {coint.slope < 0 ? "−" : "+"} {number(Math.abs(coint.slope))} × {x} + εₜ　 R² = {number(coint.rSquared)}
    </p>
    <Plot title={cointegrationPrerequisiteMet ? "协整回归残差 εₜ" : "描述性水平 OLS 残差 εₜ"} option={residualOptions(result)} />

    <div className="wb-pair">
      <Plot title="Pearson 线性相关" option={matrixOptions(result, "pearson")} />
      <Plot title="Spearman 秩相关" option={matrixOptions(result, "spearman")} />
    </div>

    <section className="wb-transform-card tabular-nums" aria-label="VAR 输入变换与冲击说明">
      <div className="wb-callout-head">
        <Layers size={16} strokeWidth={1.65} />
        <strong>
          {varPaused
            ? "VAR 自动推断已暂停 · 输入序列诊断与冲击排序"
            : `VAR(${lag}) 输入变换、稳定性与识别假设${exploratory ? "（探索模式）" : ""}`}
        </strong>
      </div>
      <dl className="wb-transform-dl">
        <div>
          <dt>① 输入序列单位根诊断</dt>
          <dd data-pass={uncertainVariables.length === 0}>
            {uncertainVariables.length > 0
              ? `${uncertainVariables.join("、")} 单整阶数未定（自动推断暂停）`
              : autoGate === "review_transform"
                ? "I(0) 与 I(1) 混合阶数（建议复核各列变换）"
                : "全部变量已完成阶数判定"}
          </dd>
        </div>
        <div>
          <dt>请求 / 实际变换</dt>
          <dd>
            {varTransform.requested === "auto" ? "自动检测" : varTransform.requested === "level" ? "手动水平" : "手动差分"}
            {" → "}
            <strong>{varTransform.mode === "level" ? "水平值" : "一阶差分"}</strong>
          </dd>
        </div>
        <div>
          <dt>② 拟合后稳定性检验</dt>
          <dd data-pass={result.stable ?? undefined}>
            {varPaused ? "尚未拟合 VAR（等待确认）" : result.stable ? "通过特征根单位圆检查（不替代输入单位根检验）" : "未通过稳定性检查"}
          </dd>
        </div>
        <div>
          <dt>原值连续区间</dt>
          <dd>{varTransform.interval.start} 至 {varTransform.interval.end}（{varTransform.interval.count} 期 · {varTransform.strategy === "longest-contiguous" ? "最长连续区间" : "连续样本"}）</dd>
        </div>
        <div>
          <dt>VAR 实际输入区间</dt>
          <dd>{varTransform.inputInterval.start} 至 {varTransform.inputInterval.end}（{varTransform.inputInterval.count} 期）</dd>
        </div>
        <div className="meta-wide">
          <dt>③ Cholesky 冲击排序（识别假设）</dt>
          <dd>{varTransform.shockOrder.join(" → ")}</dd>
        </div>
      </dl>
      <p className="wb-transform-note">
        {varTransform.requested === "auto" && "仅当所有 VAR 变量的原序列在 5% 水平下均拒绝单位根时使用水平值；存在单整阶数未定变量时自动模式默认暂停。"}
        {varTransform.interpretation}
      </p>
      {varTransform.warning && <p className="wb-transform-warn">{varTransform.warning}</p>}
    </section>

    {varPaused ? (
      <aside className="wb-callout-warn wb-var-gate" role="alert">
        <div className="wb-callout-head">
          <AlertTriangle size={16} strokeWidth={1.65} />
          <strong>自动 VAR 推断已暂停：存在单整阶数未定变量（{uncertainVariables.join("、")}）</strong>
        </div>
        <p>
          当前设定（{specLabel(integrationEvidence[uncertainVariables[0] ?? y])}）下，
          {uncertainVariables.map(col => {
            const ev = integrationEvidence[col];
            return `${col}（原序列 t = ${number(ev.level.statistic)} vs 5% 临界 ${number(ev.level.criticalValues["5%"])}；一阶差分 t = ${number(ev.diff.statistic)} vs 5% 临界 ${number(ev.diff.criticalValues["5%"])}，近似 p ${probSign(ev.diff.pValue)}）`;
          }).join("；")}
          判为单整阶数未定。为避免将拟合后特征根稳定误读为输入序列平稳，系统默认不展示脉冲响应（IRF）与 95% 置信区间，且不声称协整成立。
        </p>
        <div className="wb-issue-actions">
          {onReturnAdf && (
            <button type="button" className="data-link" disabled={busy} onClick={() => onReturnAdf(uncertainVariables[0])}>
              <ArrowLeft size={14} strokeWidth={1.65} />返回 ADF 调整设定
            </button>
          )}
          {onRunExploratoryVar && (
            <button type="button" className="data-link" disabled={busy} onClick={onRunExploratoryVar}>
              <Play size={14} strokeWidth={1.65} />继续运行探索性 VAR（仅作描述）
            </button>
          )}
        </div>
      </aside>
    ) : irf ? (
      <>
        {exploratory && (
          <aside className="wb-callout-warn wb-exploratory-warn" role="alert">
            <div className="wb-callout-head">
              <AlertTriangle size={16} strokeWidth={1.65} />
              <strong>探索性 VAR 模式（仅作描述 · 非正式统计推断）</strong>
            </div>
            <p>
              已由用户显式确认在存在单整阶数未定变量（{uncertainVariables.join("、")}）的条件下继续估计 VAR({lag})。
              拟合后特征根稳定检查不代表输入序列已通过单位根检验，亦不能声称协整或因果关系成立。
            </p>
          </aside>
        )}
        <div className="wb-heading">
          <h3>正交脉冲响应 · IRF{exploratory ? "（探索模式）" : ""}</h3>
          <div className="wb-path">
            <label>冲击变量<select value={impulse} onChange={e => setImpulse(Number(e.target.value))}>{options}</select></label>
            <ArrowRight size={16} strokeWidth={1.65} />
            <label>响应变量<select value={response} onChange={e => setResponse(Number(e.target.value))}>{options}</select></label>
          </div>
        </div>
        <Plot title={columns[impulse] + " → " + columns[response]} option={irfOptions(result as CointVarResult & { irf: NonNullable<CointVarResult["irf"]> }, impulse, response)} large />
        <p className="lab-note">
          横轴为冲击当期至第 12 期。阴影为 95% 渐近置信带。{varTransform.interpretation}
          {exploratory && " 当前处于探索性模式，结果仅供描述性参考。"}
        </p>
      </>
    ) : null}
  </>;
}

function SegmentedDiffView({ result, request }: { result: Extract<ModelResult, { kind: "segmented-diff" }>; request: ModelRequest }) {
  const { sample } = result;
  const totalLevels = sample.intervals.reduce((sum, item) => sum + item.count, 0);
  const totalDiffs = sample.differenceSegments.reduce((sum, seg) => sum + seg.length, 0);
  const cols = request.payload.columns;

  return <div className="lab-results">
    <Finding title="分段差分完成（未跨缺口拼接建模）" tone="warning">
      检测到 {sample.audit.after.gapCount} 期中间时间断点（如 {sample.audit.after.gaps.slice(0, 4).join("、")}）。
      已按 {sample.intervals.length} 段连续区间分别计算相邻一期差分，共保留 {totalLevels} 期原值与 {totalDiffs} 个有效相邻差分，
      未跨缺口相减、未自动插值，也未把断点两侧直接拼成单段序列入模。如需运行参数估计，请切回左侧改选「最长连续区间」。
    </Finding>
    <Stats items={[
      ["连续区间段数", `${sample.intervals.length} 段`],
      ["保留原值期数", `${totalLevels} 期`],
      ["有效相邻差分", `${totalDiffs} 个`],
      ["中间缺口期数", `${sample.audit.after.gapCount} 期`],
    ]} />
    <Table
      title="各连续分段与有效差分范围"
      headers={["分段", "原值连续区间", "原值期数", "有效相邻差分", "首个差分日期", "末个差分日期"]}
      footnote="每段仅在段内计算相邻两期之差，断点之后的首期不与断点前一期相减。"
    >
      {sample.intervals.map((interval, idx) => {
        const diffs = sample.differenceSegments[idx] ?? [];
        return (
          <tr key={`${interval.start}-${interval.end}`}>
            <th scope="row"><Split size={13} strokeWidth={1.65} className="inline mr-1" />第 {idx + 1} 段</th>
            <td>{interval.start} 至 {interval.end}</td>
            <td>{interval.count}</td>
            <td>{diffs.length}</td>
            <td>{diffs[0]?.date ?? "—"}</td>
            <td>{diffs.at(-1)?.date ?? "—"}</td>
          </tr>
        );
      })}
    </Table>
    {sample.differenceSegments.map((diffs, idx) => {
      const preview = diffs.length <= 8 ? diffs : [...diffs.slice(0, 4), ...diffs.slice(-3)];
      return (
        <details className="meta-drawer" key={idx} open={idx === 1}>
          <summary>第 {idx + 1} 段相邻差分抽样（共 {diffs.length} 期，起自 {diffs[0]?.date ?? "—"}）</summary>
          <div className="meta-body">
            <div className="wb-table">
              <table className="tabular-nums">
                <thead>
                  <tr>
                    <th scope="col">差分日期</th>
                    {cols.map(c => <th scope="col" key={c}>Δ {c}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {preview.map(row => (
                    <tr key={row.date}>
                      <th scope="row">{row.date}</th>
                      {cols.map(c => <td key={c}>{number(row.values[c])}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </details>
      );
    })}
    <MetadataDrawer
      metadata={result.metadata ?? result.sourceMetadata}
      summary="展开数据口径与处理策略说明"
      compact
    />
    <Code request={request} />
  </div>;
}

function Code({ request }: { request: ModelRequest }) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const code = open ? reproductionCode(request) : "";
  return <details className="wb-code" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Python 复现代码</summary>
    <div className="wb-heading">
      <p className="lab-note">脚本包含本次参数、处理策略、口径说明与所选样本，分享前请核对数据。</p>
      <button type="button" className="data-link" onClick={async () => {
        try {
          await navigator.clipboard.writeText(code);
          setFeedback("已复制");
        } catch { setFeedback("请手动复制"); }
      }}>
        {feedback === "已复制" ? <Check size={15} strokeWidth={1.65} /> : <Copy size={15} strokeWidth={1.65} />}
        {feedback || "复制代码"}
      </button>
    </div>
    <pre tabIndex={0}><code>{code}</code></pre>
  </details>;
}

export function Results({
  request, result, busy = false, onReturnAdf, onRunExploratoryVar,
}: {
  request: ModelRequest;
  result: ModelResult;
  busy?: boolean;
  onReturnAdf?: (column?: string) => void;
  onRunExploratoryVar?: () => void;
}) {
  if (result.kind === "segmented-diff") {
    return <SegmentedDiffView result={result} request={request} />;
  }
  return <div className="lab-results">
    {"converged" in result && !result.converged &&
      <p className="data-error" role="alert">本次优化未收敛，估计和推断可能不可靠，请更换模型设定后重试。</p>}
    {result.task === "adf" && <Adf result={result} />}
    {result.task === "arima" && <Arima result={result} />}
    {result.task === "garch" && request.task === "garch" &&
      <Garch result={result} periods={request.payload.periodsPerYear} pct={request.payload.transform === "pct_return"} />}
    {result.task === "coint_var" && request.task === "coint_var" && (
      <Joint
        result={result}
        y={request.payload.y}
        x={request.payload.x}
        busy={busy}
        onReturnAdf={onReturnAdf}
        onRunExploratoryVar={onRunExploratoryVar}
      />
    )}
    <MetadataDrawer
      metadata={result.metadata ?? result.sourceMetadata}
      summary="展开本次建模口径、参数、区间与数据来源"
      compact
    />
    <Code request={request} />
  </div>;
}
