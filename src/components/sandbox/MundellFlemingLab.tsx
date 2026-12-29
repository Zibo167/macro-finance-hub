import { useState } from "react";
import type { EChartsOption, LineSeriesOption } from "echarts";
import { EChartsClient, ink } from "@/components/charts/EChartsClient";
import { solveMundellFleming, type MundellFlemingInput, type MundellFlemingState } from "@/lib/quant/international";
import { LabHeading, percent, ResetButton, signed, Slider } from "./Controls";

const initial: Required<MundellFlemingInput> = {
  regime: "floating", capitalMobility: "moderate", fiscalShock: 5, monetaryShock: 0, foreignRateShock: 0,
};
const regimes = [["floating", "浮动"], ["fixed", "固定"]] as const;
const mobility = [["low", "低"], ["moderate", "中"], ["perfect", "完全"]] as const;
const seriesColors = { IS: ink.royal, LM: ink.amber, BP: ink.green };
const variables = [["Y", "产出 Y"], ["r", "利率 r"], ["e", "汇率 e"], ["M", "货币供给 M"]] as const;

function equilibriumPlot(start: MundellFlemingState, end: MundellFlemingState): EChartsOption {
  function lines(state: MundellFlemingState, dashed: boolean): LineSeriesOption[] {
    return (["IS", "LM", "BP"] as const).map(name => ({
      name: dashed ? "基线 " + name : name, type: "line", color: seriesColors[name], showSymbol: false,
      data: state.lines[name].map(([Y, r]) => [Y, 100 * r]),
      lineStyle: { type: dashed ? "dashed" : "solid", opacity: dashed ? 0.5 : 1, width: dashed ? 1.6 : 2.4 },
      silent: true,
    }));
  }
  const moved = Math.abs(start.Y - end.Y) > 1e-8 || Math.abs(start.r - end.r) > 1e-8;
  const from = [start.Y, start.r * 100], to = [end.Y, end.r * 100];
  const [left, right] = start.lines.IS;
  return {
    grid: { left: 51, right: 29, top: 55, bottom: 49 },
    legend: { data: ["IS", "LM", "BP"], top: 0, selectedMode: false },
    tooltip: { trigger: "item", confine: true, formatter: "{b}" },
    xAxis: {
      type: "value", name: "产出 Y", nameLocation: "middle", nameGap: 28,
      min: left[0], max: right[0], splitNumber: 5,
      axisLine: { onZero: false }, axisLabel: { hideOverlap: true, formatter: (n: number) => n.toFixed(1) },
    },
    yAxis: {
      type: "value", name: "利率 r", nameGap: 14, splitNumber: 5, axisLabel: { formatter: "{value}%" },
      min: Math.floor(Math.min(from[1], to[1]) - 1), max: Math.ceil(Math.max(from[1], to[1]) + 1),
    },
    series: [
      ...lines(start, true), ...lines(end, false),
      {
        type: "scatter", z: 6, symbolSize: 12, color: ink.red,
        itemStyle: { borderColor: "#fff", borderWidth: 1.5, opacity: 1 },
        data: [start, end].map(({ Y, r }, index) => ({
          name: `${index ? "冲击后" : "基线"} · Y = ${Y.toFixed(2)}，r = ${percent(r, 3)}`,
          value: [Y, r * 100],
          itemStyle: { color: index ? ink.red : ink.muted },
          label: {
            show: moved || index === 1, position: index ? "top" : "bottom",
            formatter: moved ? (index ? "E₁" : "E₀") : "E₀ = E₁", fontWeight: "bold",
            color: index ? ink.red : ink.muted, backgroundColor: "#fff", padding: [2, 4],
          },
        })),
        markLine: moved ? {
          symbol: ["none", "arrow"], symbolSize: 9,
          silent: true, label: { show: false }, lineStyle: { width: 2, type: "solid", color: ink.red },
          data: [[{ coord: from }, { coord: to.map((n, i) => from[i] + (n - from[i]) * 0.82) }]],
        } : undefined,
      },
    ],
  };
}

export function MundellFlemingLab() {
  const [input, setInput] = useState(initial);
  const { baseline, shocked, parameters, intervention, summary } = solveMundellFleming(input);
  return (
    <section className="mf-lab">
      <LabHeading title="蒙代尔-弗莱明模型" reading="开放经济与不可能三角" href="/knowledge/international/mundell-fleming-and-trilemma/" />
      <div className="lab-grid">
        <div className="lab-controls">
          <div className="lab-row"><h3>汇率制度</h3><ResetButton onClick={() => setInput(initial)} /></div>
          <div className="lab-choices" role="group" aria-label="汇率制度">
            {regimes.map(([regime, label]) => (
              <button type="button" key={regime} aria-pressed={input.regime === regime}
                onClick={() => setInput({ ...input, regime })}>{label}</button>
            ))}
          </div>
          <h3>资本流动性</h3>
          <div className="lab-choices mobility" role="group" aria-label="资本流动性">
            {mobility.map(([capitalMobility, label]) => (
              <button type="button" key={capitalMobility} aria-pressed={input.capitalMobility === capitalMobility}
                onClick={() => setInput({ ...input, capitalMobility })}>{label}</button>
            ))}
          </div>
          <div className="lab-sliders">
            <Slider label="财政冲击 ΔG" min={-10} max={10} step={0.5} value={input.fiscalShock}
              display={signed(input.fiscalShock, 1)} onChange={fiscalShock => setInput({ ...input, fiscalShock })} />
            <Slider label="货币冲击 ΔM" min={-10} max={10} step={0.5} value={input.monetaryShock}
              display={signed(input.monetaryShock, 1)} onChange={monetaryShock => setInput({ ...input, monetaryShock })} />
            <Slider label="海外利率冲击 Δr*" min={-200} max={200} step={25} value={input.foreignRateShock * 10000}
              display={signed(input.foreignRateShock * 10000, 0) + " bp"}
              onChange={bps => setInput({ ...input, foreignRateShock: bps / 10000 })} />
          </div>
          <p className="lab-note">财政与货币冲击均为指数点。海外利率基线为 3%，汇率 e 上升表示本币贬值。</p>
          <details className="lab-method">
            <summary>模型参数</summary>
            <p>开放乘数 {parameters.openMultiplier}，价格 P = {parameters.P}，资本流动系数 κ = {parameters.kappa ?? "∞"}。</p>
            <p>b = {parameters.b}，ν = {parameters.nu}，k = {parameters.k}，h = {parameters.h}，m = {parameters.m}，NX₀ = {parameters.NX0}。利率在方程中按小数计。</p>
          </details>
        </div>
        <div className="lab-results">
          <figure className="lab-chart">
            <figcaption className="lab-row"><h3>开放经济均衡</h3><span>IS–LM–BP</span></figcaption>
            <div className="lab-plot mf-plot"><EChartsClient label="IS、LM、BP 三线及均衡点从基线到冲击后的移动" option={equilibriumPlot(baseline, shocked)} /></div>
            <p className="lab-note">虚线为基线，实线为冲击后。未移动的曲线会重合，E₀ 与 E₁ 分别标示两次均衡。</p>
          </figure>
          <div className="lab-table" role="region" tabIndex={0} aria-label="开放经济均衡对照">
            <table className="tabular-nums">
              <caption>均衡数值变化</caption>
              <thead><tr><th scope="col">变量</th><th scope="col">基线 E₀</th><th scope="col">冲击后 E₁</th><th scope="col">变化</th></tr></thead>
              <tbody>{variables.map(([key, name]) => (
                <tr key={key}>
                  <th scope="row">{name}</th>
                  {[baseline, shocked].map((state, index) => (
                    <td key={index}>{key === "r" ? percent(state.r, 3) : state[key].toFixed(key === "e" ? 4 : 2)}</td>
                  ))}
                  <td>{key === "r" ? signed((shocked.r - baseline.r) * 10000) + " bp" : signed(shocked[key] - baseline[key], key === "e" ? 4 : 2)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="lab-comment" aria-live="polite">
            <h3>不可能三角与政策有效性</h3>
            <p>{summary}</p>
            <p>{input.regime === "fixed" ? `本次外汇干预使货币供给变化 ${signed(intervention)}，与主动货币冲击 ${signed(input.monetaryShock)} 合计，净变动为 ${signed(shocked.M - baseline.M)}。` :
              `本次货币供给由央行给定，汇率从 ${baseline.e.toFixed(4)} 调整为 ${shocked.e.toFixed(4)}，产出变化为 ${signed(shocked.Y - baseline.Y)}。`}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
