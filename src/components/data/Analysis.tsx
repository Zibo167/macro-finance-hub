import { useMemo, useState } from "react";
import { ArrowDownRight, ArrowLeftRight, Check, ChevronDown, CircleCheck, TriangleAlert } from "lucide-react";
import { EChartsClient } from "@/components/charts/EChartsClient";
import { seriesColor, seriesOptions, spreadOptions } from "@/components/charts/macroOptions";
import { MetadataDrawer, ScopeTag } from "@/components/ui/MetadataDrawer";
import {
  computeCorrelationMatrix, computeSeriesStats, type MacroDataset, type MacroRow,
} from "@/lib/quant/csv";
import {
  dashboardSpread, spreadDefinition, spreadReproductionCode, type DatasetMeta, type MacroColumn,
} from "@/lib/quant/datasets";
import { compareCurveSlope } from "@/lib/quant/monetary";
import type { MetricMetadata, SpreadDefinition } from "@/lib/quant/metadata";
import { Correlation, DataTables } from "./DataTables";
import { numberText, ratioText } from "./format";

type SelectProps = {
  label: string;
  column: MacroColumn;
  columns: MacroColumn[];
  onSelect: (column: MacroColumn) => void;
};

function Indicator({ label, column, columns, onSelect }: SelectProps) {
  return (
    <label className="data-indicator">
      <span>{column.label}</span><ChevronDown size={14} strokeWidth={1.65} />
      <select aria-label={label} value={column.key} onChange={event => onSelect(columns[event.target.selectedIndex])}>
        {columns.map(item => (
          <option key={item.key} value={item.key}>{item.label}{item.unit && ` (${item.unit})`}</option>
        ))}
      </select>
    </label>
  );
}

type Inputs = { meta: DatasetMeta; rows: MacroRow[] };

function Comparison({ meta, rows, selected, onChange, watermark }: Inputs & {
  selected: MacroColumn[];
  onChange: (columns: MacroColumn[]) => void;
  watermark: string;
}) {
  const [normalized, setNormalized] = useState(false);
  const option = useMemo(() => seriesOptions(selected, rows, normalized, watermark), [selected, rows, normalized, watermark]);
  const missingBase = selected.filter(c => !rows.some(row => {
    const value = row.values[c.key];
    return value !== null && (!normalized || value !== 0);
  }));
  return (
    <section className="data-panel">
      <div className="data-heading">
        <h2>宏观序列对比</h2>
        <div className="data-switch" role="group" aria-label="序列对比模式">
          <button type="button" aria-pressed={!normalized} onClick={() => setNormalized(false)}>双轴原值</button>
          <button type="button" aria-pressed={normalized} onClick={() => setNormalized(true)}>基期 = 100</button>
        </div>
      </div>
      <fieldset className="data-legend">
        <legend className="sr-only">对比指标，至少保留一项</legend>
        {meta.columns.map(column => {
          const index = selected.indexOf(column);
          const checked = index !== -1;
          return (
            <label key={column.key} title={`${column.key} · ${column.unit || "原值"}`}>
              <input className="sr-only" type="checkbox" checked={checked} disabled={checked && selected.length === 1}
                onChange={() => onChange(checked ? selected.filter(c => c !== column) : [...selected, column])} />
              <span style={checked ? { background: seriesColor(index), borderColor: seriesColor(index) } : undefined}>
                {checked && <Check size={12} strokeWidth={1.65} />}
              </span>
              {column.label}
              {!normalized && checked && <small>{column.axis === "left" ? "左" : "右"}</small>}
            </label>
          );
        })}
      </fieldset>
      <div className="series-plot">
        <EChartsClient label={selected.map(c => c.label).join("、") + (normalized ? "基期标准化走势" : "原值走势")}
          option={option} />
      </div>
      <p className="lab-note">
        {normalized ? "各指标以区间内首个非空、非零值为 100。" :
          rows.length > 1 ? "拖动下方滑块缩放主图，区间统计保持不变。" : "当前区间仅含一期观测。"}
        {missingBase.length > 0 && <span className="data-warning">
          {missingBase.map(c => c.label).join("、")}{normalized ? "没有可用基期。" : "在本区间内无有效值。"}
        </span>}
      </p>
    </section>
  );
}

export function Analysis({ meta, rows, metadata, dataset, onSpreadChange }: Inputs & {
  metadata?: MetricMetadata;
  dataset?: MacroDataset;
  onSpreadChange?: (spread: SpreadDefinition) => void;
}) {
  const { columns } = meta;
  function lookup(key: string) {
    const column = columns.find(c => c.key === key);
    if (!column) throw new Error(`未找到指标 ${key}`);
    return column;
  }
  const [selected, setSelected] = useState(() => meta.defaultSeries.map(lookup));
  const [benchmark, setBenchmark] = useState<MacroColumn | null>(selected[1] ?? null);
  const [pair, setPair] = useState<[MacroColumn, MacroColumn] | null>(() =>
    meta.defaultSpread && [lookup(meta.defaultSpread[0]), lookup(meta.defaultSpread[1])]);
  const [convert, setConvert] = useState(metadata?.spread?.multiplier === 100);
  const primary = selected[0];
  const [a, b] = pair ?? [primary, null];
  const stats = useMemo(() => columns.map(c =>
    computeSeriesStats(rows.map(row => row.values[c.key]))), [columns, rows]);
  const matrix = useMemo(() => computeCorrelationMatrix(columns.map(c => c.key), rows), [columns, rows]);
  const current = stats[columns.indexOf(primary)];
  const missing = stats.reduce((sum, stat) => sum + stat.missingCount, 0);
  const r = benchmark ? matrix[columns.indexOf(primary)][columns.indexOf(benchmark)] : null;
  const bothPercent = a.unit === "%" && b?.unit === "%";
  const definition = useMemo(() => b && spreadDefinition(a, b, convert), [a, b, convert]);
  const inBps = definition?.multiplier === 100;
  const unit = definition?.unit ?? "原值";
  const spread = useMemo(() => definition ? dashboardSpread(rows, definition, metadata) :
    { values: [], latest: null, negativeRatio: null, mean: null, min: null, max: null, metadata },
  [definition, rows, metadata]);
  const effectiveMetadata = spread.metadata ?? metadata;
  const firstValidIndex = spread.values.findIndex(v => v !== null);
  const lastValidIndex = spread.values.findLastIndex(v => v !== null);
  const spreadEnd = effectiveMetadata?.spread?.sample?.end ?? rows[lastValidIndex]?.date ?? "无成对有效值";
  const spreadKind: MetricMetadata["kind"] = effectiveMetadata?.kind ?? (meta.frequency === "custom" ? "upload" : "simulation");
  const isTreasurySlope = a.key === "us_10y" && b?.key === "us_2y" && inBps;
  const sourceLabel = spreadKind === "upload" ? `本地 CSV · ${meta.name}`
    : spreadKind === "history" ? `历史观测 · ${effectiveMetadata?.label ?? meta.name}`
    : effectiveMetadata?.label ?? `教学模拟 · ${meta.name}`;
  const spreadScopeLabel = (isTreasurySlope && spreadKind === "simulation" ? "教学模拟 · 美债" : sourceLabel)
    + " · " + spreadEnd;
  const chartWatermark = spreadKind === "history"
    ? `历史观测 · ${effectiveMetadata?.source ?? meta.name}`
    : spreadKind === "upload"
      ? `本地上传 CSV · ${meta.name}（未核实历史出处）`
      : `${sourceLabel}（非历史行情）`;

  const spreadOption = useMemo(() => spreadOptions(rows.map(row => row.date), spread.values, unit, chartWatermark),
    [rows, spread, unit, chartWatermark]);
  const spreadDigits = unit === "bp" ? 1 : Math.max(a.digits, b?.digits ?? 0);
  const reversedTreasuries = a.key === "us_2y" && b?.key === "us_10y";
  const invertLabel = a.isRate && b?.isRate && !reversedTreasuries ? "倒挂占比" : "负值占比";

  // The inverse pair and cross-country spreads do not measure the long-minus-short curve slope.
  const rangeSlopeDelta = isTreasurySlope && firstValidIndex >= 0 && lastValidIndex > firstValidIndex
    && Number.isFinite(spread.values[lastValidIndex]! - spread.values[firstValidIndex]!)
    ? compareCurveSlope(spread.values[lastValidIndex]!, {
      label: rows[firstValidIndex].date,
      spreadBps: spread.values[firstValidIndex]!,
    })
    : null;
  const changeBps = rangeSlopeDelta?.changeBps ?? 0;
  const changeText = changeBps !== 0 && Math.abs(changeBps) < 0.05
    ? (changeBps < 0 ? "−" : "+") + Number(Math.abs(changeBps).toPrecision(3))
    : numberText(changeBps, 1, true);

  const spreadCode = useMemo(() => {
    if (!dataset || !effectiveMetadata?.spread) return undefined;
    try {
      return spreadReproductionCode({ ...dataset, metadata: effectiveMetadata });
    } catch {
      return undefined;
    }
  }, [dataset, effectiveMetadata]);

  function changeSeries(next: MacroColumn[]) {
    if (benchmark === next[0]) setBenchmark(primary);
    setSelected(next);
  }

  function changePair(left: MacroColumn, right: MacroColumn, scale = left === right && convert) {
    const next: [MacroColumn, MacroColumn] = left === right && b ? [b, a] : [left, right];
    setPair(next);
    setConvert(scale);
    onSpreadChange?.(spreadDefinition(next[0], next[1], scale));
  }

  return (
    <>
      <dl className="data-cards tabular-nums" aria-live="polite">
        <div>
          <dt><Indicator label="主指标" column={primary} columns={columns}
            onSelect={item => changeSeries([item, ...selected.filter(c => c !== item)])} /></dt>
          <dd><strong>{numberText(current.latest, primary.digits)}</strong> {primary.unit}</dd>
          <dd>区间变动　{numberText(current.change, primary.digits, true)} {primary.unit === "%" ? "个百分点" : primary.unit}</dd>
        </div>
        <div>
          <dt>{b ? <a href="#spread">{a.label} − {b.label}<ArrowDownRight size={15} strokeWidth={1.65} /></a> : "双变量利差"}</dt>
          <dd data-negative={spread.latest !== null && spread.latest < 0}>
            <strong>{numberText(spread.latest, spreadDigits, true)}</strong> {b && unit}
          </dd>
          <dd>
            {b ? (
              <span className="card-meta-stack">
                <span>{invertLabel}　{ratioText(spread.negativeRatio)}</span>
                <ScopeTag label={spreadScopeLabel} kind={spreadKind} />
              </span>
            ) : "需至少两个指标"}
          </dd>
        </div>
        <div>
          <dt>相关系数 <i>r</i></dt>
          <dd><strong>{numberText(r, 3, true)}</strong></dd>
          <dd>{benchmark ? <>
            {primary.label} × <Indicator label="相关性对标指标" column={benchmark}
              columns={columns.filter(c => c !== primary)} onSelect={setBenchmark} />
          </> : "需至少两个指标"}</dd>
        </div>
        <div>
          <dt>主指标有效样本</dt>
          <dd><strong>{current.count}</strong> / {rows.length} 期</dd>
          <dd className={missing ? "data-warning" : "data-valid"}>
            {missing ? <><TriangleAlert size={15} strokeWidth={1.65} />全表缺失 {missing} 个单元格</> :
              <><CircleCheck size={15} strokeWidth={1.65} />未发现空单元格</>}
          </dd>
        </div>
      </dl>
      <Comparison meta={meta} rows={rows} selected={selected} onChange={changeSeries} watermark={chartWatermark} />
      {b && (
        <section id="spread" className="data-panel">
          <div className="data-heading">
            <div className="heading-with-tag">
              <h2>利差与倒挂区间</h2>
              <ScopeTag label={spreadScopeLabel} kind={spreadKind} />
            </div>
            {meta.defaultSpread && meta.alternativeSpread && (
              <div className="data-presets" role="group" aria-label="常用利差">
                {[meta.defaultSpread, meta.alternativeSpread].map(([x, y]) => (
                  <button key={x + y} type="button" aria-pressed={a.key === x && b.key === y}
                    onClick={() => changePair(lookup(x), lookup(y))}>
                    {lookup(x).label} − {lookup(y).label}
                  </button>
                ))}
              </div>
            )}
            <div className="data-pair">
              <Indicator label="指标 A" column={a} columns={columns} onSelect={item => changePair(item, b)} />
              <span>−</span>
              <Indicator label="指标 B" column={b} columns={columns} onSelect={item => changePair(a, item)} />
              <button type="button" aria-label="交换指标 A 和 B" title="交换指标" onClick={() => changePair(b, a, convert)}>
                <ArrowLeftRight size={16} strokeWidth={1.65} />
              </button>
            </div>
          </div>
          <div className="data-spread">
            <span>区间均值 <b>{numberText(spread.mean, spreadDigits)} {unit}</b></span>
            <span>最低 <b>{numberText(spread.min, spreadDigits)} {unit}</b></span>
            <span>最高 <b>{numberText(spread.max, spreadDigits)} {unit}</b></span>
            <span>{invertLabel} <b>{ratioText(spread.negativeRatio)}</b></span>
            {rangeSlopeDelta && (
              <span>
                {spreadEnd} 较 {rangeSlopeDelta.baseline.label} <b>{changeText} bp（{rangeSlopeDelta.direction}）</b>
              </span>
            )}
          </div>
          <div className="spread-plot">
            <EChartsClient label={`${a.label}减${b.label}，蓝色为正，红色为负`} option={spreadOption} />
          </div>
          <div className="lab-note">
            {spread.latest === null ? "所选区间没有两列同时有效的观测。" :
              inBps ? "两列按百分数相减，差值乘以 100 换算为 bp。占比只计两列均有效的期数。" :
              "按原值逐期相减。不同单位的差值仅供对照，占比只计两列均有效的期数。"}
            {meta.frequency === "custom" && !bothPercent && (
              <label><input type="checkbox" checked={convert} onChange={event => changePair(a, b, event.target.checked)} /> 两列均为百分数，换算为 bp</label>
            )}
          </div>
          <MetadataDrawer
            metadata={effectiveMetadata}
            summary="展开口径参数、生成假设与 Python 复现脚本"
            code={spreadCode}
            compact
          />
        </section>
      )}
      <Correlation columns={columns} matrix={matrix} primary={primary} />
      <DataTables columns={columns} rows={rows} stats={stats} />
    </>
  );
}
