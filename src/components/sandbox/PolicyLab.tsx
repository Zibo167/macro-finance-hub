import { useState } from "react";
import type { EChartsOption, LineSeriesOption } from "echarts";
import { EChartsClient, ink } from "@/components/charts/EChartsClient";
import { simulateCentralBankPolicy, type CentralBankPolicyInput, type NelsonSiegelPoint } from "@/lib/quant/monetary";
import { LabHeading, percent, ResetButton, signed, Slider, Stat } from "./Controls";

const steady = {
  demandReserveRatio: 0.1, policyRate: 0.0275, inflationExpectation: 0.02, outputGap: 0,
  currencyRatio: 0.12, excessReserveRatio: 0.015, monetaryBase: 40,
} satisfies CentralBankPolicyInput;

const presets = [
  ["基准稳健", steady],
  ["激进加息抗通胀", { ...steady, policyRate: 0.065, inflationExpectation: 0.03, outputGap: 0.01 }],
  ["全面降准稳增长", { ...steady, demandReserveRatio: 0.095 }],
  ["滞胀冲击", { ...steady, policyRate: 0.045, inflationExpectation: 0.06, outputGap: -0.035 }],
] as const;
const controls = [
  ["demandReserveRatio", "存款准备金率", 1, 20, 0.5],
  ["policyRate", "央行政策利率", -1, 10, 0.05],
  ["inflationExpectation", "通胀预期", -2, 10, 0.1],
  ["outputGap", "产出缺口", -6, 6, 0.1],
  ["currencyRatio", "现金漏损率", 0, 40, 0.5],
  ["excessReserveRatio", "超额准备金率", 0, 6, 0.1],
  ["monetaryBase", "基础货币", 10, 80, 1],
] as const;
const baseline = simulateCentralBankPolicy(steady);
const tenors = [0.25, 0.5, 1, 2, 3, 5, 7, 10, 20, 30];

function curveOptions(curve: NelsonSiegelPoint[]): EChartsOption {
  function line(name: string, data: NelsonSiegelPoint[], key: "yield" | "forward", color: string, dashed = false): LineSeriesOption {
    return {
      name, type: "line", showSymbol: false, symbol: "circle", symbolSize: 7, color,
      encode: { x: 0, y: 1, tooltip: 1 },
      lineStyle: { width: dashed ? 1.8 : 2.6, type: dashed ? "dashed" : "solid" },
      data: data.map(point => [point.tau, 100 * point[key]]),
    };
  }
  return {
    grid: { left: 52, right: 20, top: 45, bottom: 30 },
    legend: { top: 0, left: "center" },
    tooltip: {
      trigger: "axis", confine: true,
      valueFormatter: value => Number(Array.isArray(value) ? value.at(-1) : value).toFixed(3) + "%",
    },
    xAxis: {
      type: "value", min: 0, max: 30, interval: 5, axisLine: { onZero: false },
      axisLabel: { formatter: "{value}Y" }, splitLine: { show: false },
      axisPointer: { label: { formatter: "{value} 年", precision: 2 } },
    },
    yAxis: { type: "value", scale: true, splitNumber: 5, axisLabel: { formatter: "{value}%" } },
    series: [
      line("基准即期", baseline.curve, "yield", ink.muted, true),
      line("情景即期", curve, "yield", ink.royal),
      line("瞬时远期", curve, "forward", ink.amber),
    ],
  };
}

export function PolicyLab() {
  const [input, setInput] = useState<typeof steady>(presets[1][1]);
  const result = simulateCentralBankPolicy(input);
  const { multiplier, moneySupply, policyDeviationBps, taylorTargetRate, spreadBps, curveShape, curve } = result;
  const coincident = curve.every((point, i) => point.yield === baseline.curve[i].yield);
  return (
    <section>
      <LabHeading title="央行政策与利率模拟器" reading="利率与期限结构" href="/knowledge/monetary/interest-rates-and-yield-curve/" />
      <div className="lab-grid">
        <div className="lab-controls">
          <div className="lab-row">
            <h3>政策情景</h3><ResetButton label="回到基准" onClick={() => setInput(steady)} />
          </div>
          <div role="group" aria-label="经典政策情景" className="lab-choices">
            {presets.map(([title, preset]) => (
              <button type="button" key={title}
                aria-pressed={controls.every(([key]) => Math.abs(input[key] - preset[key]) < 1e-10)}
                onClick={() => setInput(preset)}>{title}</button>
            ))}
          </div>
          <div className="lab-sliders">
            {controls.map(([key, label, min, max, step]) => {
              const scale = key === "monetaryBase" ? 1 : 100;
              return <Slider key={key} label={label} min={min} max={max} step={step}
                value={Number((input[key] * scale).toFixed(2))}
                display={key === "monetaryBase" ? input[key] + " 万亿元" : percent(input[key])}
                onChange={value => setInput({ ...input, [key]: value / scale })} />;
            })}
          </div>
          <p className="lab-note">利率与数量分别建模。单独降准会提高货币乘数，收益率曲线保持不变。</p>
        </div>
        <div className="lab-results">
          <dl className="lab-stats" aria-live="polite">
            <Stat label="货币乘数" value={multiplier.toFixed(4)} unit="倍"
              note={`较基准 ${signed(multiplier - baseline.multiplier, 4)}`} />
            <Stat label="广义货币供给" value={moneySupply.toFixed(2)} unit="万亿元"
              note={`较基准 ${signed(moneySupply - baseline.moneySupply)} 万亿`} />
            <Stat label="泰勒规则目标利率" value={(taylorTargetRate * 100).toFixed(2)} unit="%"
              note={`政策偏离 ${signed(policyDeviationBps, 1)} bp`} />
            <Stat label="10Y−2Y 利差" value={signed(spreadBps, 1)} unit="bp"
              tone={spreadBps < 0 ? "negative" : "positive"}
              note={<span className="shape-label" data-inverted={spreadBps < 0}>{curveShape}</span>} />
          </dl>
          <figure className="lab-chart">
            <figcaption className="lab-row">
              <h3>国债收益率曲线</h3><span>Nelson–Siegel</span>
            </figcaption>
            <div className="lab-plot"><EChartsClient label="基准即期、当前即期与瞬时远期利率随期限变化" option={curveOptions(curve)} /></div>
            <p className="lab-note">{coincident ? "情景即期与基准线重合。" : "虚线为基准稳健情景。"}横轴为剩余期限，悬停或点按曲线可查看各季度利率。</p>
          </figure>
          <div className="lab-table" role="region" tabIndex={0} aria-label="关键期限数值对照">
            <table className="tabular-nums">
              <caption>关键期限对照</caption>
              <thead><tr><th scope="col">期限</th><th scope="col">基准即期</th><th scope="col">情景即期</th><th scope="col">瞬时远期</th><th scope="col">即期变化 (bp)</th></tr></thead>
              <tbody>{curve.map(({ tau, yield: spot, forward }, i) => tenors.includes(tau) && (
                <tr key={tau}>
                  <th scope="row">{tau < 1 ? tau * 12 + "M" : tau + "Y"}</th>
                  <td>{percent(baseline.curve[i].yield, 3)}</td><td>{percent(spot, 3)}</td><td>{percent(forward, 3)}</td>
                  <td>{signed((spot - baseline.curve[i].yield) * 10000)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <details className="lab-method">
            <summary>模型假设与利差分档</summary>
            <p>中性实际利率为 1.5%，目标通胀为 2%，通胀与产出缺口权重均为 0.5。政策偏离等于政策利率减去泰勒目标，1 bp 等于 0.01 个百分点。</p>
            <p>短端锚定政策利率，长端为中性实际利率加预期通胀与 0.8% 期限溢价。曲率为政策偏离的 0.6 倍，衰减尺度为 1.8 年。利差按 0、25、100 bp 分为倒挂、平坦化、正常与陡峭化，仅表示当前斜率分档。</p>
            <p>供给采用基础货币乘以模型乘数，现金与超额准备金均相对活期存款计量，未单列定期存款。各项数值为教学情景。</p>
          </details>
        </div>
      </div>
    </section>
  );
}
