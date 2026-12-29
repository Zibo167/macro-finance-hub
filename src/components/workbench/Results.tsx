import { useState, type ReactNode } from "react";
import { ArrowRight, Check, Copy } from "lucide-react";
import type { EChartsOption } from "echarts";
import { EChartsClient } from "@/components/charts/EChartsClient";
import {
  adfSeriesOptions, arimaOptions, correlogramOptions, garchOptions, irfOptions, matrixOptions, residualOptions,
} from "@/components/charts/workbenchOptions";
import { reproductionCode } from "@/lib/pyodide/scripts";
import type {
  AdfResult, ArimaResult, CointVarResult, GarchResult, ModelRequest, ModelResult, TestResult,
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

function Finding({ title, children }: { title: string; children: ReactNode }) {
  return <section className="wb-finding" role="status"><h2>{title}</h2><p>{children}</p></section>;
}

function Plot({ title, option, large = false }: { title: string; option: EChartsOption; large?: boolean }) {
  return <figure className="lab-chart">
    <figcaption>{title}</figcaption>
    <div className={large ? "wb-plot wb-wide" : "wb-plot"}><EChartsClient label={title} option={option} /></div>
  </figure>;
}

function Table({ title, headers, children }: { title: string; headers: string[]; children: ReactNode }) {
  return <section className="lab-chart">
    <h3>{title}</h3>
    <div className="wb-table">
      <table className="tabular-nums" aria-label={title}>
        <thead><tr>{headers.map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
    <p className="lab-note">***、**、* 分别表示在 1%、5%、10% 水平上显著。破折号表示无法可靠估计。</p>
  </section>;
}

const testHeaders = ["t 统计量", "p 值", "1% 临界值", "5% 临界值", "10% 临界值"];
function TestCells({ test }: { test: TestResult }) {
  return <>
    <td>{number(test.statistic)}<sup>{stars(test.pValue)}</sup></td>
    <td>{prob(test.pValue)}</td>
    {(["1%", "5%", "10%"] as const).map(key => <td key={key}>{number(test.criticalValues[key])}</td>)}
  </>;
}

function Adf({ result }: { result: AdfResult }) {
  const [form, setForm] = useState<"level" | "diff">("level");
  const { level, diff, integrationOrder } = result;
  return <>
    <Finding title={"单位根检验 · " + integrationOrder}>
      在 5% 显著性水平下，原序列{level.isStationary5pct ? "拒绝" : "不能拒绝"}单位根假设（p {probSign(level.pValue)}），
      一阶差分后{diff.isStationary5pct ? "拒绝" : "不能拒绝"}单位根假设（p {probSign(diff.pValue)}）。
      {integrationOrder === "I(2+)" ? "尚未检出平稳性，需进一步检验更高阶差分或结构突变。" :
        "在当前回归设定下，结果支持 " + integrationOrder + " 判定。"}
    </Finding>
    <Table title="ADF 单位根检验" headers={["序列", ...testHeaders, "滞后", "样本数", "5% 判定"]}>
      {[level, diff].map((test, i) => <tr key={i}>
        <th scope="row">{i ? "一阶差分" : "原序列"}</th><TestCells test={test} />
        <td>{test.usedLag}</td><td>{test.nObs}</td>
        <td data-pass={test.isStationary5pct}>{test.isStationary5pct ? "拒绝" : "不拒绝"}</td>
      </tr>)}
    </Table>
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

function probSign(value: number) {
  return (value < 0.0001 ? "" : "= ") + prob(value);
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
  const { ljungBox: lb, forecast, lower, upper } = result;
  const last = forecast.length - 1;
  return <>
    <Finding title={"未来 " + forecast.length + " 期预测"}>
      第 {forecast.length} 期点预测为 {number(forecast[last])}，95% 预测区间为 [{number(lower[last])}, {number(upper[last])}]。
      Ljung–Box Q({lb.lag}) = {number(lb.statistic)}，在 5% 水平下{lb.pValue < 0.05
        ? "拒绝残差无自相关的原假设，建议调整阶数。" : "不能拒绝残差无自相关的原假设。"}
    </Finding>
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

function Joint({ result, y, x }: { result: CointVarResult; y: string; x: string }) {
  const [impulse, setImpulse] = useState(0);
  const [response, setResponse] = useState(1);
  const { coint, columns, lag } = result;
  const options = columns.map((key, i) => <option key={key} value={i}>{key}</option>);
  return <>
    <Finding title={"Engle–Granger 检验与 VAR(" + lag + ")"}>
      {y} 与 {x} 的协整检验 p {probSign(coint.pValue)}，在 5% 水平下{coint.pValue < 0.05
        ? "拒绝无协整的原假设。请结合两序列是否同为 I(1) 判断长期关系。" : "不能拒绝无协整的原假设，长期均衡关系的证据不足。"}
      VAR 采用{result.mode === "level" ? "水平值" : "一阶差分"}，{result.stable ? "通过稳定性检查。" : "未通过稳定性检查，长期响应需谨慎解读。"}
    </Finding>
    <div className="wb-pair">
      <Plot title="Pearson 线性相关" option={matrixOptions(result, "pearson")} />
      <Plot title="Spearman 秩相关" option={matrixOptions(result, "spearman")} />
    </div>
    <Table title="Engle–Granger 两步协整检验" headers={["回归", ...testHeaders]}>
      <tr><th scope="row">Y 对 X</th><TestCells test={coint} /></tr>
    </Table>
    <p className="wb-equation">{y} = {number(coint.intercept)} {coint.slope < 0 ? "−" : "+"} {number(Math.abs(coint.slope))} × {x} + εₜ　 R² = {number(coint.rSquared)}</p>
    <Plot title="长期回归残差 εₜ" option={residualOptions(result)} />
    <div className="wb-heading">
      <h3>正交脉冲响应 · IRF</h3>
      <div className="wb-path">
        <label>冲击变量<select value={impulse} onChange={e => setImpulse(Number(e.target.value))}>{options}</select></label>
        <ArrowRight size={16} strokeWidth={1.65} />
        <label>响应变量<select value={response} onChange={e => setResponse(Number(e.target.value))}>{options}</select></label>
      </div>
    </div>
    <Plot title={columns[impulse] + " → " + columns[response]} option={irfOptions(result, impulse, response)} large />
    <p className="lab-note">横轴为冲击当期至第 12 期。阴影为 95% 渐近置信带。一个标准差冲击的识别取决于变量排序，不能直接推断因果关系。</p>
  </>;
}

function Code({ request }: { request: ModelRequest }) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const code = open ? reproductionCode(request) : "";
  return <details className="wb-code" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Python 复现代码</summary>
    <div className="wb-heading">
      <p className="lab-note">脚本包含本次参数和所选样本，分享前请核对数据。</p>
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

export function Results({ request, result }: { request: ModelRequest; result: ModelResult }) {
  return <div className="lab-results">
    {"converged" in result && !result.converged &&
      <p className="data-error" role="alert">本次优化未收敛，估计和推断可能不可靠，请更换模型设定后重试。</p>}
    {result.task === "adf" && <Adf result={result} />}
    {result.task === "arima" && <Arima result={result} />}
    {result.task === "garch" && request.task === "garch" &&
      <Garch result={result} periods={request.payload.periodsPerYear} pct={request.payload.transform === "pct_return"} />}
    {result.task === "coint_var" && request.task === "coint_var" &&
      <Joint result={result} y={request.payload.y} x={request.payload.x} />}
    <Code request={request} />
  </div>;
}
