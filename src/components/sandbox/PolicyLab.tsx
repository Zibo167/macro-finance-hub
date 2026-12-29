import { useEffect, useState } from "react";
import { BookOpen, Check, Link2, SlidersHorizontal, TriangleAlert } from "lucide-react";
import type { EChartsOption, LineSeriesOption } from "echarts";
import { EChartsClient, ink } from "@/components/charts/EChartsClient";
import {
  compareCurveSlope, policyPresets as presets, type NelsonSiegelPoint,
} from "@/lib/quant/monetary";
import {
  articleCurvePreset, curveCsv, curveReproductionCode, parseCurveState, policyControls as controls,
  resolveCurveState, sliderScale, type CurveSelection, type CurveState,
} from "@/lib/quant/curvePresets";
import { MetadataDrawer, ScopeTag } from "@/components/ui/MetadataDrawer";
import { LabHeading, percent, ResetButton, signed, Slider, Stat } from "./Controls";

const baseline = resolveCurveState({ preset: "steady" }).policyResult;
const staticState = parseCurveState("");
const articleSpread = signed(articleCurvePreset.spreadBps, 2);
const baselineSpread = signed(baseline.spreadBps, 1);
const tenors = [0.25, 0.5, 1, 2, 3, 5, 7, 10, 20, 30];

function curveOptions(curve: NelsonSiegelPoint[], activeName: string, watermark: string): EChartsOption {
  function line(name: string, data: NelsonSiegelPoint[], key: "yield" | "forward", color: string, dashed = false): LineSeriesOption {
    return {
      name, type: "line", showSymbol: false, symbol: "circle", symbolSize: 7, color,
      encode: { x: 0, y: 1, tooltip: 1 },
      lineStyle: { width: dashed ? 1.8 : 2.6, type: dashed ? "dashed" : "solid" },
      data: data.map(point => [point.tau, 100 * point[key]]),
    };
  }
  return {
    title: {
      subtext: watermark,
      right: 14,
      bottom: 0,
      subtextStyle: { color: ink.muted, fontSize: 11 },
    },
    grid: { left: 52, right: 20, top: 45, bottom: 44 },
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
      line(activeName, curve, "yield", ink.royal),
      line("瞬时远期", curve, "forward", ink.amber),
    ],
  };
}

export function PolicyLab() {
  const [state, setState] = useState<CurveState | null>(null);
  const [copiedQuery, setCopiedQuery] = useState<string | null>(null);
  const linkCopied = copiedQuery === state?.query;

  useEffect(() => {
    const restore = () => setState(parseCurveState(window.location.search));
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ search?: string }>).detail;
      const search = detail?.search ?? window.location.search;
      if (new URLSearchParams(search).get("tab") === "quiz") return;
      setState(parseCurveState(search));
    };
    restore();
    window.addEventListener("popstate", restore);
    window.addEventListener("macro:navigate", onNavigate);
    return () => {
      window.removeEventListener("popstate", restore);
      window.removeEventListener("macro:navigate", onNavigate);
    };
  }, []);

  useEffect(() => {
    if (!copiedQuery) return;
    const timer = setTimeout(() => setCopiedQuery(null), 1800);
    return () => clearTimeout(timer);
  }, [copiedQuery]);

  const { preset, input, activeCurve, policyResult, guidance } = state ?? staticState;
  const articleMode = preset === articleCurvePreset.id;
  const { multiplier, moneySupply, policyDeviationBps, taylorTargetRate } = policyResult;
  const { spreadBps, curveShape, curve, params, metadata } = activeCurve;
  const coincident = !articleMode && curve.every((point, i) => point.yield === baseline.curve[i].yield);
  const slopeComparison = !articleMode && !coincident
    ? compareCurveSlope(spreadBps, { label: "基准稳健", spreadBps: baseline.spreadBps })
    : null;

  function choose(selection: CurveSelection) {
    const next = resolveCurveState(selection);
    if (window.location.search !== next.query) {
      if (preset === null && next.preset === null) window.history.replaceState(null, "", next.query);
      else window.history.pushState(null, "", next.query);
    }
    setCopiedQuery(null);
    setState(next);
  }

  async function copyShareUrl() {
    if (!state) return;
    try {
      const url = new URL(state.query, window.location.href);
      await navigator.clipboard.writeText(url.toString());
      setCopiedQuery(state.query);
    } catch {
      setCopiedQuery(null);
    }
  }

  return (
    <section style={state === null ? { visibility: "hidden" } : undefined}>
      <LabHeading title="央行政策与利率模拟器" reading="利率与期限结构" href="/knowledge/monetary/interest-rates-and-yield-curve/" />
      {guidance && (
        <aside className="policy-guidance-banner" role="status">
          <TriangleAlert size={16} strokeWidth={1.65} />
          <span>{guidance}</span>
        </aside>
      )}
      {articleMode && (
        <div className="article-preset-banner tabular-nums" role="status">
          <div>
            <div className="banner-title">
              <BookOpen size={16} strokeWidth={1.65} />
              <strong>正在复现利率文章表 1 固定曲线</strong>
              <ScopeTag label={metadata.label} kind={metadata.kind} />
            </div>
            <p>
              固定参数 β₀ = {(params.beta0 * 100).toFixed(2)}%、β₁ = {(params.beta1 * 100).toFixed(2)}%、
              β₂ = {(params.beta2 * 100).toFixed(2)}%、λ = {params.lambda.toFixed(2)} 年，
              复现 10Y−2Y = {articleSpread} bp（与政策「基准稳健」{baselineSpread} bp 相互独立）。
            </p>
          </div>
          <button type="button" className="data-link" onClick={() => choose({ preset: "steady" })}>
            <SlidersHorizontal size={15} strokeWidth={1.65} />切换至政策「基准稳健」
          </button>
        </div>
      )}
      <div className="lab-grid">
        <div className="lab-controls">
          <div className="lab-row">
            <h3>政策情景</h3>
            <div className="policy-control-actions">
              <button type="button" className="reset-lab" onClick={() => void copyShareUrl()}
                title="复制当前预设或自定义参数的分享地址">
                {linkCopied ? <Check size={14} strokeWidth={1.65} /> : <Link2 size={14} strokeWidth={1.65} />}
                {linkCopied ? "已复制链接" : "复制分享地址"}
              </button>
              <ResetButton label="回到基准" onClick={() => choose({ preset: "steady" })} />
            </div>
          </div>
          <div role="group" aria-label="经典政策情景" className="lab-choices">
            {presets.map(([title, , id]) => (
              <button type="button" key={title}
                aria-pressed={preset === id}
                onClick={() => choose({ preset: id })}>{title}</button>
            ))}
            <button type="button" className="preset-article-btn"
              aria-pressed={articleMode}
              onClick={() => choose({ preset: articleCurvePreset.id })}>
              <BookOpen size={14} strokeWidth={1.65} />文章表 1 固定曲线（{articleSpread} bp）
            </button>
          </div>
          <div className="lab-sliders" data-dimmed={articleMode}>
            {controls.map(([key, label, min, max, step]) => {
              const scale = sliderScale(key);
              return <Slider key={key} label={label} min={min} max={max} step={step}
                value={Number((input[key] * scale).toFixed(2))}
                display={key === "monetaryBase" ? input[key] + " 万亿元" : percent(input[key])}
                onChange={value => choose({ preset: null, input: { ...input, [key]: value / scale } })} />;
            })}
          </div>
          <p className="lab-note">
            {articleMode
              ? "当前为文章表 1 固定参数截面，不经政策滑块推导；拖动任意滑块或点击上方政策情景即可切换回政策模拟。"
              : "利率与数量分别建模。单独降准会提高货币乘数，收益率曲线保持不变。"}
          </p>
        </div>
        <div className="lab-results">
          {articleMode ? (
            <dl className="lab-stats" aria-live="polite">
              <Stat label="长期水平 β₀" value={(params.beta0 * 100).toFixed(2)} unit="%"
                note={`衰减尺度 λ = ${params.lambda.toFixed(2)} 年`} />
              <Stat label="斜率因子 β₁" value={signed(params.beta1 * 100, 2)} unit="%"
                note={`短端极限 ${((params.beta0 + params.beta1) * 100).toFixed(2)}%`} />
              <Stat label="曲率因子 β₂" value={signed(params.beta2 * 100, 2)} unit="%"
                note="文章表 1 固定截面系数" />
              <Stat label="10Y−2Y 利差" value={signed(spreadBps, 2)} unit="bp"
                tone={spreadBps < 0 ? "negative" : "positive"}
                note={<span className="stat-notes">
                  <span className="shape-label" data-inverted={spreadBps < 0}>{curveShape}</span>
                  <ScopeTag label={metadata.label} kind={metadata.kind} />
                </span>} />
            </dl>
          ) : (
            <dl className="lab-stats" aria-live="polite">
              <Stat label="货币乘数" value={multiplier.toFixed(4)} unit="倍"
                note={`较基准 ${signed(multiplier - baseline.multiplier, 4)}`} />
              <Stat label="广义货币供给" value={moneySupply.toFixed(2)} unit="万亿元"
                note={`较基准 ${signed(moneySupply - baseline.moneySupply)} 万亿`} />
              <Stat label="泰勒规则目标利率" value={(taylorTargetRate * 100).toFixed(2)} unit="%"
                note={`政策偏离 ${signed(policyDeviationBps, 1)} bp`} />
              <Stat label="10Y−2Y 利差" value={signed(spreadBps, 1)} unit="bp"
                tone={spreadBps < 0 ? "negative" : "positive"}
                note={<span className="stat-notes">
                  <span className="shape-label" data-inverted={spreadBps < 0}>{curveShape}</span>
                  <ScopeTag label={metadata.label} kind={metadata.kind} />
                  {slopeComparison && (
                    <span className="slope-delta">
                      较{slopeComparison.baseline.label} {signed(slopeComparison.changeBps,
                        slopeComparison.changeBps !== 0 && Math.abs(slopeComparison.changeBps) < 0.05 ? 4 : 1)} bp（{slopeComparison.direction}）
                    </span>
                  )}
                </span>} />
            </dl>
          )}
          <figure className="lab-chart">
            <figcaption className="lab-row">
              <h3>国债收益率曲线</h3>
              <ScopeTag label={metadata.label} kind={metadata.kind} />
            </figcaption>
            <div className="lab-plot">
              <EChartsClient
                label="基准即期、当前即期与瞬时远期利率随期限变化"
                option={curveOptions(
                  curve,
                  articleMode ? "文章表 1 即期" : "情景即期",
                  articleMode
                    ? "文章模型 · 固定参数 · 非市场行情"
                    : `${metadata.label} · 教学模拟，非市场行情`,
                )}
              />
            </div>
            <p className="lab-note">
              {articleMode
                ? `实线为利率文章表 1 固定系数曲线（${articleSpread} bp），虚线为政策基准稳健情景（${baselineSpread} bp），两套模型参数独立。`
                : coincident ? "情景即期与基准线重合。" : "虚线为基准稳健情景。"}
              横轴为剩余期限，悬停或点按曲线可查看各季度利率。
            </p>
          </figure>
          <div className="lab-table" role="region" tabIndex={0} aria-label="关键期限数值对照">
            <table className="tabular-nums">
              <caption>关键期限对照{articleMode ? "（复现表 1 零息即期与远期）" : ""}</caption>
              <thead>
                <tr>
                  <th scope="col">期限</th>
                  <th scope="col">政策基准即期</th>
                  <th scope="col">{articleMode ? "表 1 固定即期" : "情景即期"}</th>
                  <th scope="col">瞬时远期</th>
                  <th scope="col">{articleMode ? "较政策基准 (bp)" : "即期变化 (bp)"}</th>
                </tr>
              </thead>
              <tbody>{curve.map(({ tau, yield: spot, forward }, i) => tenors.includes(tau) && (
                <tr key={tau}>
                  <th scope="row">{tau < 1 ? tau * 12 + "M" : tau + "Y"}</th>
                  <td>{percent(baseline.curve[i].yield, 3)}</td>
                  <td>{percent(spot, articleMode ? 6 : 3)}</td>
                  <td>{percent(forward, articleMode ? 6 : 3)}</td>
                  <td>{signed((spot - baseline.curve[i].yield) * 10000)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <MetadataDrawer
            metadata={metadata}
            summary="展开口径参数、CSV 导出与 Python 复现脚本"
            code={curveReproductionCode(activeCurve)}
            csv={curveCsv(activeCurve)}
            csvFilename={articleMode ? "article_table1_nelson_siegel.csv" : "policy_scenario_curve.csv"}
          />
          <details className="lab-method">
            <summary>模型假设与利差分档</summary>
            <p>中性实际利率为 1.5%，目标通胀为 2%，通胀与产出缺口权重均为 0.5。政策偏离等于政策利率减去泰勒目标，1 bp 等于 0.01 个百分点。</p>
            <p>政策情景的短端锚定政策利率，长端为中性实际利率加预期通胀与 0.8% 期限溢价。曲率为政策偏离的 0.6 倍，衰减尺度为 1.8 年。利差按 0、25、100 bp 分为倒挂、较平坦、正常与较陡峭。变化方向只在与基准稳健情景对比时展示。</p>
            <p>文章表 1 固定预设直接采用 β₀ = {percent(articleCurvePreset.params.beta0)}、β₁ = {percent(articleCurvePreset.params.beta1)}、β₂ = {percent(articleCurvePreset.params.beta2)}、λ = {articleCurvePreset.params.lambda.toFixed(2)} 年，不经由政策滑块反推，保留与政策情景的差异。</p>
          </details>
        </div>
      </div>
    </section>
  );
}
