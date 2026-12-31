import { useMemo, useState } from "react";
import { ArrowDownRight, ArrowLeftRight, Check, ChevronDown, CircleCheck, TriangleAlert } from "lucide-react";
import { EChartsClient } from "@/components/charts/EChartsClient";
import { seriesColor, seriesOptions, spreadOptions } from "@/components/charts/macroOptions";
import { MetadataDrawer, ScopeTag } from "@/components/ui/MetadataDrawer";
import {
  computeCorrelationDetails, computeSeriesStats, prepareWorkbenchDataset, type MacroDataset, type MacroRow,
} from "@/lib/quant/csv";
import {
  areUnitsCompatible, dashboardSpread, isCrossCountryRateSpread, isSameCountryTermSpread,
  spreadDefinition, spreadReproductionCode, type DatasetMeta, type MacroColumn,
} from "@/lib/quant/datasets";
import { compareCurveSlope } from "@/lib/quant/monetary";
import { isBlockedSpread, matchesSpreadFormula, type MetricMetadata, type SpreadDefinition } from "@/lib/quant/metadata";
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

function insertVisualBreaks(
  rows: MacroRow[],
  columns: MacroColumn[],
  breakBeforeDates?: ReadonlySet<string>,
): { chartRows: MacroRow[]; breakIndices: Set<number> } {
  if (!breakBeforeDates?.size) return { chartRows: rows, breakIndices: new Set() };
  const emptyValues = Object.fromEntries(columns.map(c => [c.key, null]));
  const chartRows: MacroRow[] = [];
  const breakIndices = new Set<number>();
  for (const row of rows) {
    if (breakBeforeDates.has(row.date) && chartRows.length > 0) {
      breakIndices.add(chartRows.length);
      chartRows.push({ date: "中断（非连续）", values: emptyValues });
    }
    chartRows.push(row);
  }
  return { chartRows, breakIndices };
}

function Comparison({ meta, rows, selected, onChange, watermark, breakBeforeDates }: Inputs & {
  selected: MacroColumn[];
  onChange: (columns: MacroColumn[]) => void;
  watermark: string;
  breakBeforeDates?: ReadonlySet<string>;
}) {
  const [normalized, setNormalized] = useState(false);
  const { chartRows } = useMemo(
    () => insertVisualBreaks(rows, meta.columns, breakBeforeDates),
    [rows, meta.columns, breakBeforeDates],
  );
  const option = useMemo(
    () => seriesOptions(selected, chartRows, normalized, watermark),
    [selected, chartRows, normalized, watermark],
  );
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
        {breakBeforeDates?.size
          ? "存在非连续观察月中断，图表已在断点处断开折线，不补中间月份。"
          : normalized ? "各指标以区间内首个非空、非零值为 100。" :
            rows.length > 1 ? "拖动下方滑块缩放主图，区间统计保持不变。" : "当前区间仅含一期观测。"}
        {missingBase.length > 0 && <span className="data-warning">
          {missingBase.map(c => c.label).join("、")}{normalized ? "没有可用基期。" : "在本区间内无有效值。"}
        </span>}
      </p>
    </section>
  );
}

export function Analysis({
  meta, rows, metadata, dataset, onSpreadChange, includeSpread = false, breakBeforeDates,
}: Inputs & {
  metadata?: MetricMetadata;
  dataset?: MacroDataset;
  onSpreadChange?: (spread: SpreadDefinition) => void;
  includeSpread?: boolean;
  breakBeforeDates?: ReadonlySet<string>;
}) {
  const columns = useMemo(() => meta.columns.map(c => {
    const unit = metadata?.units[c.key];
    return unit && unit !== c.unit ? { ...c, unit } : c;
  }), [meta.columns, metadata?.units]);
  function lookup(key: string) {
    const column = columns.find(c => c.key === key);
    if (!column) throw new Error(`未找到指标 ${key}`);
    return column;
  }
  const [selectedKeys, setSelectedKeys] = useState(meta.defaultSeries);
  const [benchmarkKey, setBenchmarkKey] = useState<string | null>(selectedKeys[1] ?? null);
  const selected = selectedKeys.map(lookup);
  const benchmark = benchmarkKey ? lookup(benchmarkKey) : null;
  const primary = selected[0];
  // Read the same selection as CSV and workbench. A previous URL cannot override a newly uploaded file.
  const [localSpread, setLocalSpread] = useState(() => {
    const pair = meta.defaultSpread;
    return pair ? spreadDefinition(lookup(pair[0]), lookup(pair[1])) : undefined;
  });
  const [customUnit, setCustomUnit] = useState("");
  const [customFormula, setCustomFormula] = useState("");
  const [customTransform, setCustomTransform] = useState("");
  const [customRisk, setCustomRisk] = useState("");
  const [customFormError, setCustomFormError] = useState("");
  const definition = metadata?.spread ?? localSpread;
  const a = definition ? lookup(definition.left) : primary;
  const b = definition ? lookup(definition.right) : null;
  const unitsCompatible = !b || areUnitsCompatible(a, b);
  const rawDiffBlocked = Boolean(b && definition && isBlockedSpread(definition, { [a.key]: a.unit, [b.key]: b.unit }));
  const customSpreadActive = !rawDiffBlocked && Boolean(definition?.customDefinition);
  const pairColumns = customSpreadActive ? columns.filter(c => c.key !== definition?.columnId) : columns;
  const stats = useMemo(() => columns.map(c =>
    computeSeriesStats(rows.map(row => row.values[c.key]))), [columns, rows]);
  // Keep calendar gaps even when the last observation is not yet published.
  const calendarGaps = dataset?.audit.before.gapCount ?? 0;
  const visibleBreak = breakBeforeDates && rows.some((row, i) => i > 0 && breakBeforeDates.has(row.date));
  const contiguous = !visibleBreak && !calendarGaps && !dataset?.audit.after.gapCount;
  const gapMonths = dataset?.audit.frequency === "monthly" ? calendarGaps : 0;
  const corrDetails = useMemo(
    () => computeCorrelationDetails(columns.map(c => c.key), rows, contiguous),
    [columns, rows, contiguous],
  );
  const matrix = useMemo(
    () => corrDetails.map((row, i) => row.map((cell, j) => (i === j ? 1 : cell.show ? cell.r : null))),
    [corrDetails],
  );
  const current = stats[columns.indexOf(primary)];
  const missing = stats.reduce((sum, stat) => sum + stat.missingCount, 0);
  const pairCorr = benchmark ? corrDetails[columns.indexOf(primary)][columns.indexOf(benchmark)] : null;
  const r = pairCorr?.show ? pairCorr.r : null;
  const bothPercent = a.unit === "%" && b?.unit === "%";
  const isGrowthSpread = Boolean(b && [a, b].every(c => /^(?:cn_)?m[12]_yoy$/.test(c.key)));
  const inBps = definition?.multiplier === 100;
  const unit = definition?.unit ?? "原值";
  const spread = useMemo(() => (definition && !rawDiffBlocked) ? dashboardSpread(rows, definition, metadata) :
    { values: [], latest: null, negativeRatio: null, mean: null, min: null, max: null, metadata },
  [definition, rawDiffBlocked, rows, metadata]);
  const effectiveMetadata = spread.metadata ?? metadata;
  const firstValidIndex = spread.values.findIndex(v => v !== null);
  const lastValidIndex = spread.values.findLastIndex(v => v !== null);
  const spreadEnd = effectiveMetadata?.spread?.sample?.end ?? rows[lastValidIndex]?.date ?? "无成对有效值";
  const spreadKind: MetricMetadata["kind"] = effectiveMetadata?.kind ?? (meta.frequency === "custom" ? "upload" : "simulation");
  const isTreasurySlope = ((a.key === "us_10y" && b?.key === "us_2y") || (a.key === "ust_10y_pct" && b?.key === "ust_2y_pct")) && inBps;
  const isOfficialTreasury = effectiveMetadata?.seriesId === "us_treasury_par_yield";
  const sourceLabel = spreadKind === "upload" ? `本地 CSV · ${meta.name}`
    : spreadKind === "history"
      ? (isOfficialTreasury
        ? `历史观测 · 美债${effectiveMetadata?.aggregation === "mean" ? "月均" : "月末"}`
        : `历史观测 · ${effectiveMetadata?.label ?? meta.name}`)
      : effectiveMetadata?.label ?? `教学模拟 · ${meta.name}`;
  const spreadScopeLabel = (isTreasurySlope && spreadKind === "simulation" ? "教学模拟 · 美债" : sourceLabel)
    + " · " + spreadEnd;
  const chartWatermark = spreadKind === "history"
    ? `历史观测 · ${effectiveMetadata?.source ?? meta.name}`
    : spreadKind === "upload"
      ? `本地上传 CSV · ${meta.name}（${metadata?.verifiedAgainstSnapshot ? "已核对快照" : "未核实历史出处"}）`
      : `${sourceLabel}（非历史行情）`;

  const { spreadDates, spreadChartValues } = useMemo(() => {
    if (!breakBeforeDates?.size) {
      return { spreadDates: rows.map(row => row.date), spreadChartValues: spread.values };
    }
    const dates: string[] = [];
    const values: (number | null)[] = [];
    rows.forEach((row, index) => {
      if (breakBeforeDates.has(row.date) && dates.length > 0) {
        dates.push("中断（非连续）");
        values.push(null);
      }
      dates.push(row.date);
      values.push(spread.values[index] ?? null);
    });
    return { spreadDates: dates, spreadChartValues: values };
  }, [rows, spread.values, breakBeforeDates]);

  const spreadOption = useMemo(
    () => spreadOptions(spreadDates, spreadChartValues, unit, chartWatermark),
    [spreadDates, spreadChartValues, unit, chartWatermark],
  );
  const spreadDigits = unit === "bp"
    ? (spreadKind === "history" || metadata?.verifiedAgainstSnapshot ? 2 : isGrowthSpread ? 0 : 1)
    : Math.max(a.digits, b?.digits ?? 0);
  const invertLabel = b && isSameCountryTermSpread(a, b)
    ? "倒挂占比"
    : b && isCrossCountryRateSpread(a, b)
      ? `负利差占比（${a.label} < ${b.label}）`
      : "负值占比";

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
    : numberText(changeBps, spreadKind === "history" ? 2 : 1, true);

  const spreadCode = useMemo(() => {
    if (!dataset || !effectiveMetadata?.spread || rawDiffBlocked) return undefined;
    try {
      const targetData = includeSpread && definition
        ? prepareWorkbenchDataset({ ...dataset, metadata: effectiveMetadata }, { includeSpread: true, spread: definition })
        : { ...dataset, metadata: effectiveMetadata };
      return spreadReproductionCode(targetData);
    } catch {
      return undefined;
    }
  }, [dataset, effectiveMetadata, includeSpread, definition, rawDiffBlocked]);

  function changeSeries(next: MacroColumn[]) {
    if (benchmark === next[0]) setBenchmarkKey(primary.key);
    setSelectedKeys(next.map(c => c.key));
  }

  function changePair(
    left: MacroColumn,
    right: MacroColumn,
    scale?: boolean,
    customDef?: SpreadDefinition["customDefinition"],
  ) {
    const swapped = left === right && Boolean(b);
    const next: [MacroColumn, MacroColumn] = swapped ? [b!, a] : [left, right];
    const nextGrowth = [next[0], next[1]].every(c => /^(?:cn_)?m[12]_yoy$/.test(c.key));
    const nextScale = scale !== undefined
      ? scale
      : swapped ? inBps
      : nextGrowth ? false : (next[0].unit === "%" && next[1].unit === "%");
    setCustomFormError("");
    const nextDef = spreadDefinition(next[0], next[1], nextScale, customDef);
    (onSpreadChange ?? setLocalSpread)(metadata?.aggregation ? { ...nextDef, aggregation: metadata.aggregation } : nextDef);
  }

  function applyCustomCrossDimension() {
    if (!b) return;
    if (!customUnit.trim() || !customFormula.trim() || !customTransform.trim() || !customRisk.trim()) {
      setCustomFormError("启用异量纲自定义组合必须完整填写显式单位、经济公式、变换说明与风险标记。");
      return;
    }
    if (!matchesSpreadFormula(customFormula, a.key, b.key)) {
      setCustomFormError(`当前仅计算 ${a.key} - ${b.key}，不执行其他公式或额外变换。`);
      return;
    }
    changePair(a, b, false, {
      unit: customUnit.trim(),
      formula: customFormula.trim(),
      transformation: customTransform.trim(),
      riskNote: customRisk.trim(),
    });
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
          <dd data-negative={!rawDiffBlocked && spread.latest !== null && spread.latest < 0}>
            {rawDiffBlocked ? (
              <strong>已阻止（异量纲）</strong>
            ) : (
              <><strong>{numberText(spread.latest, spreadDigits, true)}</strong> {b && unit}</>
            )}
          </dd>
          <dd>
            {rawDiffBlocked ? (
              <span className="card-meta-stack">
                <span>{a.unit || "未标注"} 与 {b?.unit || "未标注"} 不可直接原值相减</span>
                <ScopeTag label="默认阻断 · 禁入模型" kind="upload" />
              </span>
            ) : b ? (
              <span className="card-meta-stack">
                <span>{invertLabel}　{ratioText(spread.negativeRatio)}</span>
                <ScopeTag label={customSpreadActive ? `自定义异量纲（含风险标记） · ${spreadEnd}` : spreadScopeLabel} kind={spreadKind} />
              </span>
            ) : "需至少两个指标"}
          </dd>
        </div>
        <div>
          <dt>相关系数 <i>r</i></dt>
          <dd>
            {pairCorr && !pairCorr.show ? (
              <strong>{pairCorr.label}</strong>
            ) : (
              <strong>{numberText(r, 3, true)}</strong>
            )}
            {pairCorr && !pairCorr.show && (
              <span className="corr-badge">n = {pairCorr.n} 对</span>
            )}
            {pairCorr?.status === "descriptive" && (
              <span className="corr-badge" data-tone="warn">
                {pairCorr.label} · n = {pairCorr.n} 对{!contiguous ? " · 非连续" : ""}
              </span>
            )}
          </dd>
          <dd>{benchmark ? <>
            {primary.label} × <Indicator label="相关性对标指标" column={benchmark}
              columns={columns.filter(c => c !== primary)} onSelect={item => setBenchmarkKey(item.key)} />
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
      <Comparison
        meta={{ ...meta, columns }}
        rows={rows}
        selected={selected}
        onChange={changeSeries}
        watermark={chartWatermark}
        breakBeforeDates={breakBeforeDates}
      />
      {b && (
        <section id="spread" className="data-panel">
          <div className="data-heading">
            <div className="heading-with-tag">
              <h2>{definition?.title ?? "利差与倒挂区间"}</h2>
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
              <Indicator label="指标 A" column={a} columns={pairColumns} onSelect={item => changePair(item, b)} />
              <span>−</span>
              <Indicator label="指标 B" column={b} columns={pairColumns} onSelect={item => changePair(a, item)} />
              <button type="button" aria-label="交换指标 A 和 B" title="交换指标" onClick={() => changePair(b, a, inBps)}>
                <ArrowLeftRight size={16} strokeWidth={1.65} />
              </button>
              {isGrowthSpread && (
                <div className="data-switch data-unit-switch" role="group" aria-label="增速差显示单位">
                  <button type="button" aria-pressed={!inBps} onClick={() => changePair(a, b, false)}>百分点</button>
                  <button type="button" aria-pressed={inBps} onClick={() => changePair(a, b, true)}>bp</button>
                </div>
              )}
            </div>
          </div>
          {rawDiffBlocked ? (
            <div className="wb-callout-warn" role="alert">
              <div className="wb-callout-head">
                <TriangleAlert size={15} strokeWidth={1.65} />
                <strong>异量纲原值相减已默认阻止（不可直接送入计量建模）</strong>
              </div>
              <p>
                <strong>{a.label}</strong>（单位：{a.unit || "未标注"}）与 <strong>{b.label}</strong>（单位：{b.unit || "未标注"}）量纲不同，
                直接原值相减缺少明确经济学单位与解释。请改选同量纲指标；如确有特定自定义经济定义，须在下方显式声明单位、公式、变换与风险标记。
              </p>
              <details className="wb-issue-details">
                <summary>高级：为特殊自定义指标显式声明单位、变换与公式（附带风险标记）</summary>
                <div className="private-stack" style={{ marginTop: 10 }}>
                  <label className="wb-field">
                    显式输出单位
                    <input type="text" aria-label="自定义输出单位" placeholder="如：自定义组合点数"
                      value={customUnit} onChange={e => setCustomUnit(e.target.value)} />
                  </label>
                  <label className="wb-field">
                    经济公式定义（仅支持 {a.key} - {b.key}，不执行其他变换）
                    <input type="text" aria-label="自定义经济公式" placeholder={`如：${a.key} - ${b.key}`}
                      value={customFormula} onChange={e => setCustomFormula(e.target.value)} />
                  </label>
                  <label className="wb-field">
                    变换与经济含义说明
                    <input type="text" aria-label="自定义变换说明" placeholder="说明为何在当前口径下可作差及用途"
                      value={customTransform} onChange={e => setCustomTransform(e.target.value)} />
                  </label>
                  <label className="wb-field">
                    风险标记说明
                    <input type="text" aria-label="自定义风险标记" placeholder="如：异量纲组合，仅作探索性对照，不代表同单位利差"
                      value={customRisk} onChange={e => setCustomRisk(e.target.value)} />
                  </label>
                  {customFormError && <p className="data-error" role="alert">{customFormError}</p>}
                  <div>
                    <button type="button" className="data-link" onClick={applyCustomCrossDimension}>
                      确认启用显式自定义组合（保留风险标记）
                    </button>
                  </div>
                </div>
              </details>
            </div>
          ) : (
            <>
              {customSpreadActive && definition?.customDefinition && (
                <aside className="wb-callout-warn" role="note">
                  <div className="wb-callout-head">
                    <TriangleAlert size={15} strokeWidth={1.65} />
                    <strong>异量纲自定义组合（保留风险标记）</strong>
                  </div>
                  <p>
                    公式：{definition.customDefinition.formula} · 单位：{definition.customDefinition.unit} ·
                    变换：{definition.customDefinition.transformation} · 风险：{definition.customDefinition.riskNote}
                  </p>
                  <button type="button" className="data-link" onClick={() => changePair(a, b, false)}>
                    撤销自定义定义并恢复默认阻止
                  </button>
                </aside>
              )}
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
                  inBps ? "两列按原始百分数相减并一次性乘以 100 换算为 bp（切换单位始终从原始两列重算，不重复乘 100）。占比只计两列均有效的期数。" :
                  isGrowthSpread ? "按原始百分数逐期相减，单位为个百分点（可切换 bp 查看 ×100 等价表达）。占比只计两列均有效的期数。" :
                  customSpreadActive ? "按显式自定义异量纲公式逐期计算，已保留风险标记。占比只计两列均有效的期数。" :
                  "按同单位原值逐期相减，占比只计两列均有效的期数。"}
                {meta.frequency === "custom" && !bothPercent && unitsCompatible && (
                  <label><input type="checkbox" checked={inBps} onChange={event => changePair(a, b, event.target.checked)} /> 两列均为百分数，换算为 bp</label>
                )}
              </div>
              <MetadataDrawer
                metadata={effectiveMetadata}
                summary="展开口径参数、生成假设与 Python 复现脚本"
                code={spreadCode}
                compact
              />
            </>
          )}
        </section>
      )}
      <Correlation
        columns={columns}
        matrix={matrix}
        primary={primary}
        details={corrDetails}
        contiguous={contiguous}
        gapMonths={gapMonths}
        rowCount={rows.length}
      />
      <DataTables columns={columns} rows={rows} stats={stats} />
    </>
  );
}
