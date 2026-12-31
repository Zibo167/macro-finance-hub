import { memo, useEffect, useMemo, useState } from "react";
import {
  Activity, ArrowLeft, ChartNoAxesCombined, GitFork, LoaderCircle, Play, RotateCcw, Scissors, Split,
  TrendingUp, TriangleAlert,
} from "lucide-react";
import { ModelRunError } from "@/lib/pyodide/client";
import type { ModelIssue, ModelRequest, ModelResult, Settings, Task } from "@/lib/pyodide/types";
import { modelData } from "@/lib/pyodide/modelData";
import { periodStart } from "@/lib/quant/csv";
import { prepareTimeSeries, type CalendarOptions, type GapStrategy } from "@/lib/quant/timeIndex";
import { seriesOptions, seriesColor } from "@/components/charts/macroOptions";
import { EChartsClient } from "@/components/charts/EChartsClient";
import { TimeAuditBanner } from "@/components/ui/TimeAuditBanner";
import { Results } from "./Results";
import type { Source } from "./Workbench";

const tasks = {
  adf: { name: "平稳性检验", code: "ADF", icon: Activity, min: 27,
    note: "按未舍入检验统计量与 5% 左尾临界值判定，并排对照多组回归与选阶结果。若序列有确定性趋势，可选择含趋势的回归。" },
  arima: { name: "时间序列预测", code: "ARIMA", icon: TrendingUp, min: 16,
    note: "p、d、q 分别控制自回归、差分与移动平均阶数；d 选自动时沿用当前 ADF 设定（至少 27 期）。预测区间按 95% 置信水平计算。" },
  garch: { name: "波动率建模", code: "GARCH", icon: ChartNoAxesCombined, min: 20,
    note: "利率可用一阶差分，价格与汇率可用对数收益率。以高斯极大似然估计 GARCH(1,1)，按每年期数的平方根折算波动率。" },
  coint_var: { name: "相关性与协整", code: "VAR", icon: GitFork, min: 27,
    note: "先沿用当前 ADF 设定核验两列单整阶数，仅两列均为 I(1) 时作 Engle–Granger 协整推断。VAR 按勾选顺序作 Cholesky 分解。" },
};

type Report = { request: ModelRequest; result: ModelResult };
type SamplePreview = ReturnType<typeof modelData>;
const taskKeys = Object.keys(tasks) as Task[];
const periods = [1, 4, 12, 52, 252, 365];
const transformLabels = { level: "原值", diff: "一阶差分", pct_return: "对数收益率 × 100" } as const;

function annualPeriods({ data, meta }: Source, calendar?: CalendarOptions, target?: string) {
  if (target && calendar?.columnFrequencies?.[target] === "Q") return 4;
  if (target && meta.frequency === "custom" && calendar?.columnFrequencies?.[target] === "W") return 52;
  const hint = calendar?.frequency;
  if (hint === "quarterly") return 4;
  if (hint === "monthly") return 12;
  if (hint === "weekly") return 52;
  if (hint === "market_day") return 252;
  if (hint === "daily") return 365;
  if (hint === "annual") return 1;
  if (meta.frequency !== "custom") return meta.frequency === "monthly" ? 12 : 4;
  const dates = data.rows.slice(0, 32).map(row => Date.parse(periodStart(row.date)));
  const gaps = dates.slice(1).map((time, i) => (time - dates[i]) / 86400000).sort((a, b) => a - b);
  const gap = gaps[Math.floor(gaps.length / 2)] ?? 30;
  return gap < 4 ? 252 : gap < 16 ? 52 : gap < 60 ? 12 : gap < 180 ? 4 : 1;
}

function Field<T extends string | number>({ label, value, options, change, names }: {
  label: string; value: T; options: readonly T[]; change: (value: T) => void; names?: readonly string[];
}) {
  return <label className="wb-field">{label}
    <select value={value} onChange={e => change(options[e.target.selectedIndex])}>
      {options.map((item, i) => <option key={String(item)} value={item}>{names?.[i] ?? item}</option>)}
    </select>
  </label>;
}

function formatMetric(value: number | null, digits: number, unit: string) {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toFixed(digits) + unit;
}

function IssueCard({
  issue, onReturnAdf, onResetEngine,
}: {
  issue: ModelIssue;
  onReturnAdf: () => void;
  onResetEngine?: () => void;
}) {
  const adfEvidence = issue.diagnosticDetails.adfEvidence;
  return (
    <aside className="wb-issue-card" data-kind={issue.kind} role="alert">
      <div className="wb-issue-head">
        <TriangleAlert size={16} strokeWidth={1.65} />
        <strong>{issue.headline}</strong>
      </div>
      <p>{issue.guidance}</p>
      <div className="wb-issue-actions">
        {issue.suggestedAction === "return_adf" && (
          <button type="button" className="data-link" onClick={onReturnAdf}>
            <ArrowLeft size={14} strokeWidth={1.65} />返回 ADF 调整设定
          </button>
        )}
        {issue.suggestedAction === "reset_engine" && onResetEngine && (
          <button type="button" className="data-link" onClick={onResetEngine}>
            <RotateCcw size={14} strokeWidth={1.65} />重置引擎
          </button>
        )}
      </div>
      <details className="wb-issue-details">
        <summary>查看诊断</summary>
        <div className="wb-issue-diag-body">
          {adfEvidence && (
            <div className="wb-issue-adf tabular-nums">
              <p>
                <strong>当前 ADF 判定：</strong>{adfEvidence.orderLabel}（{adfEvidence.regression} +{" "}
                {adfEvidence.autolag === "fixed" ? `固定 ${adfEvidence.lag ?? 0} 阶` : adfEvidence.autolag}，
                样本 {adfEvidence.sampleSize} 期）
              </p>
              <p>
                原序列 t = {adfEvidence.level.statistic.toFixed(4)}，5% 临界值 {adfEvidence.level.criticalValues["5%"].toFixed(4)}，
                近似 p = {adfEvidence.level.pValue.toFixed(4)}（滞后 {adfEvidence.level.usedLag}，nObs = {adfEvidence.level.nObs}）；
                一阶差分 t = {adfEvidence.diff.statistic.toFixed(4)}，5% 临界值 {adfEvidence.diff.criticalValues["5%"].toFixed(4)}，
                近似 p = {adfEvidence.diff.pValue.toFixed(4)}（滞后 {adfEvidence.diff.usedLag}，nObs = {adfEvidence.diff.nObs}）。
              </p>
              {adfEvidence.diff.explanation && <p>{adfEvidence.diff.explanation}</p>}
              {adfEvidence.level.explanation && <p>{adfEvidence.level.explanation}</p>}
            </div>
          )}
          {issue.diagnosticDetails.raw && <pre tabIndex={0}>{issue.diagnosticDetails.raw}</pre>}
        </div>
      </details>
    </aside>
  );
}

const Preview = memo(function Preview({
  source, columns, sampleInfo, strategy, inputTransform,
}: {
  source: Source;
  columns: string[];
  sampleInfo: SamplePreview;
  strategy?: GapStrategy;
  inputTransform?: "raw" | "delta" | "index100";
}) {
  const rows = source.data.rows;
  const selected = columns.map(key => source.meta.columns.find(c => c.key === key)!).filter(Boolean);
  if (!selected.length) return null;
  const primary = selected[0];
  const { rawStats, effectiveStats, segments, blockReason } = sampleInfo;
  const metadata = source.data.metadata;
  const watermark = metadata?.kind === "simulation"
    ? `${metadata.label}（非历史行情）`
    : metadata && metadata.kind !== "upload" ? metadata.label : `本地 CSV · ${source.meta.name}`;

  const levelDisplayLabel = inputTransform === "index100"
    ? "基期指数（=100），未差分"
    : inputTransform === "delta"
      ? "较基期变化，未差分"
      : "原值（未差分）";
  const transformDisplay = (t: "level" | "diff" | "pct_return") =>
    t === "level" ? levelDisplayLabel : transformLabels[t];

  const effectiveUnit = effectiveStats?.transform === "pct_return" ? "%" : primary.unit;
  const formatRaw = (value: number | null) => formatMetric(value, primary.digits, primary.unit);
  const formatEff = (value: number | null) => formatMetric(value, primary.digits, effectiveUnit);
  const hasSeparateSample = strategy === "segmented-diff"
    || !effectiveStats
    || effectiveStats.count !== rawStats.count
    || effectiveStats.start !== rawStats.start
    || effectiveStats.end !== rawStats.end
    || effectiveStats.transform !== "level";

  return <div className="lab-results">
    <section className="lab-chart wb-preview">
      <div className="lab-row">
        <h2>样本概览</h2>
        <span className="meta">
          {strategy === "longest-contiguous" && effectiveStats
            ? `入模区间 ${effectiveStats.start} 至 ${effectiveStats.end}（${effectiveStats.count} 期 · ${transformDisplay(effectiveStats.transform)}）`
            : strategy === "segmented-diff" && segments.length > 0
              ? `分段差分 · ${segments.length} 段（不拼接估计）`
              : effectiveStats && effectiveStats.transform !== "level"
                ? `入模变换 · ${transformDisplay(effectiveStats.transform)}`
                : levelDisplayLabel}
        </span>
      </div>
      <div className="wb-key">{selected.map((column, i) => (
        <span key={column.key}><i style={{ background: seriesColor(i) }} />{column.label}
          {columns.length > 1 && (column.axis === "left" ? "（左轴）" : "（右轴）")}
        </span>
      ))}</div>
      <div className="series-plot">
        <EChartsClient label="建模前的样本时序图" option={seriesOptions(selected, rows, false, watermark)} />
      </div>
      <p className="lab-note">数据仅在本地处理。缩放图表不改变建模区间，建模前按所选变量检查日历连续性，不自动插值。</p>
    </section>

    {columns.length === 1 && (
      <div className="wb-sample-cards">
        {strategy === "segmented-diff" && segments.length > 0 ? (
          <section className="wb-sample-panel" aria-label="分段差分样本统计">
            <div className="wb-sample-head">
              <h3>实际入模样本 · 分段相邻差分（不拼接估计）</h3>
              <span className="meta">共 {segments.length} 段 · {segments.reduce((s, item) => s + item.stats.count, 0)} 个有效相邻差分</span>
            </div>
            <div className="wb-segment-grid">
              {segments.map((seg, idx) => (
                <div key={`${seg.interval.start}-${seg.interval.end}`} className="wb-segment-card">
                  <strong>第 {idx + 1} 段 · 原值 {seg.interval.start} 至 {seg.interval.end}（{seg.interval.count} 期）</strong>
                  <p>
                    相邻差分：{seg.stats.count} 期（{seg.stats.start ?? "—"} 至 {seg.stats.end ?? "—"}） ·
                    均值 {formatRaw(seg.stats.mean)} · 标准差 {formatRaw(seg.stats.stdDev)}
                  </p>
                </div>
              ))}
            </div>
          </section>
        ) : effectiveStats ? (
          <section className="wb-sample-panel" aria-label="实际入模样本统计">
            <div className="wb-sample-head">
              <h3>{hasSeparateSample ? "实际入模样本" : "有效观测与入模样本"}</h3>
              <span className="meta">
                {effectiveStats.start} 至 {effectiveStats.end} · {transformDisplay(effectiveStats.transform)}
              </span>
            </div>
            <dl className="wb-stats">
              {[
                [hasSeparateSample ? "入模期数" : "有效观测", effectiveStats.count + " 期"],
                ["最近有效值", formatEff(effectiveStats.latest)],
                ["样本均值", formatEff(effectiveStats.mean)],
                ["样本标准差", formatEff(effectiveStats.stdDev)],
              ].map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
          </section>
        ) : (
          <section className="wb-sample-panel wb-sample-blocked" role="status" aria-label="入模样本待确认">
            <div className="wb-sample-head">
              <h3>实际入模样本 · 暂未就绪</h3>
            </div>
            <p className="lab-note">{blockReason ?? "请先处理样本断点或调整变量设定。"}</p>
          </section>
        )}

        {hasSeparateSample && (
          <section className="wb-sample-panel wb-sample-raw" aria-label="原始有效观测统计">
            <div className="wb-sample-head">
              <h3>原始有效观测（全区间非空对照）</h3>
              <span className="meta">{rawStats.start ?? "—"} 至 {rawStats.end ?? "—"}</span>
            </div>
            <dl className="wb-stats wb-stats-muted">
              {[
                ["原始有效观测", rawStats.count + " 期"],
                ["原始最近值", formatRaw(rawStats.latest)],
                ["原始均值", formatRaw(rawStats.mean)],
                ["原始标准差", formatRaw(rawStats.stdDev)],
              ].map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
          </section>
        )}
      </div>
    )}

    {columns.length > 1 && (
      <section className="wb-sample-panel" aria-label="多变量联合样本统计">
        <div className="wb-sample-head">
          <h3>{effectiveStats ? "多变量联合有效样本" : "原始联合非空对照"}</h3>
          <span className="meta">
            {effectiveStats
              ? `入模 ${effectiveStats.count} 期（${effectiveStats.start} 至 ${effectiveStats.end}） · 原始联合 ${rawStats.count} 期`
              : `原始联合 ${rawStats.count} 期（${rawStats.start ?? "—"} 至 ${rawStats.end ?? "—"}） · 入模样本待确认`}
          </span>
        </div>
        {blockReason && <p className="lab-note">{blockReason}</p>}
        <div className="wb-table" role="region" tabIndex={0} aria-label="多变量样本对照表">
          <table className="tabular-nums">
            <thead>
              <tr>
                <th scope="col">变量</th>
                <th scope="col">入模期数</th>
                <th scope="col">入模均值</th>
                <th scope="col">入模标准差</th>
                <th scope="col">原始期数</th>
                <th scope="col">原始均值</th>
              </tr>
            </thead>
            <tbody>
              {selected.map(col => {
                const eff = effectiveStats?.byColumn[col.key];
                const raw = rawStats.byColumn[col.key];
                return (
                  <tr key={col.key}>
                    <th scope="row">{col.label}</th>
                    <td>{eff ? `${eff.count} 期` : "—"}</td>
                    <td>{eff ? formatMetric(eff.mean, col.digits, col.unit) : "—"}</td>
                    <td>{eff ? formatMetric(eff.stdDev, col.digits, col.unit) : "—"}</td>
                    <td>{raw ? `${raw.count} 期` : "—"}</td>
                    <td>{raw ? formatMetric(raw.mean, col.digits, col.unit) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    )}
  </div>;
});

function safePrepare(
  rows: Source["data"]["rows"],
  columns: string[],
  strategy?: GapStrategy,
  calendar?: CalendarOptions,
) {
  try {
    return { value: prepareTimeSeries(rows, columns, strategy, calendar), error: "" };
  } catch (caught) {
    return { value: null, error: caught instanceof Error ? caught.message : "样本校验未通过。" };
  }
}

export function ModelPanel({
  source,
  run,
  busy,
  loading,
  requestedTask,
  onResetEngine,
  calendar,
  initialTarget,
  initialGroup,
  targetRemovedNotice,
  inputTransform,
  onTargetChange,
  onGroupChange,
}: {
  source: Source;
  run: (request: ModelRequest) => Promise<ModelResult>;
  busy: boolean;
  loading: boolean;
  requestedTask?: { task: Task; version: number } | null;
  onResetEngine?: () => void;
  calendar?: CalendarOptions;
  initialTarget?: string;
  initialGroup?: string[];
  targetRemovedNotice?: string;
  inputTransform?: "raw" | "delta" | "index100";
  onTargetChange?: (code: string) => void;
  onGroupChange?: (codes: string[]) => void;
}) {
  const { data, meta } = source;
  const derivedCol = data.metadata?.spread?.columnId;
  const derivedIsCustomCrossDimension = Boolean(data.metadata?.spread?.customDefinition);
  const defaultSeries = meta.defaultSeries.filter(key => !derivedIsCustomCrossDimension || key !== derivedCol);
  const defaultTarget = targetRemovedNotice
    ? ""
    : initialTarget && data.columns.includes(initialTarget)
      ? initialTarget
      : source.key === "dashboard" && derivedCol && data.columns.includes(derivedCol) && !derivedIsCustomCrossDimension
        ? derivedCol
        : defaultSeries[0] ?? data.columns.find(key => key !== derivedCol) ?? "";
  const resolvedInitialGroup = (() => {
    const validInitial = (initialGroup ?? []).filter(c => data.columns.includes(c)).slice(0, 4);
    if (validInitial.length >= 2) return validInitial;
    return ["us_10y", "cn_10y", "usdcny"].every(c => data.columns.includes(c))
      ? ["us_10y", "cn_10y", "usdcny"]
      : defaultSeries.slice(0, 4);
  })();
  const [task, setTask] = useState<Task>(requestedTask?.task ?? "adf");
  const [target, setTarget] = useState(defaultTarget);
  const [group, setGroup] = useState(resolvedInitialGroup);
  const [gapStrategy, setGapStrategy] = useState<GapStrategy | undefined>(undefined);
  const [observationOrderOptIn, setObservationOrderOptIn] = useState(false);
  const [quarterlyAggOptIn, setQuarterlyAggOptIn] = useState(false);
  const [settings, setSettings] = useState<Settings>(() => ({
    adf: { regression: "c", autolag: "AIC", lag: 1 },
    arima: { p: 1, d: 1, q: 1, h: 12 },
    garch: { transform: "diff", periodsPerYear: annualPeriods(source, calendar, defaultTarget) },
    coint_var: { y: resolvedInitialGroup[0] ?? "", x: resolvedInitialGroup[1] ?? "", mode: "auto", lag: "auto" },
  }));
  const { adf, arima, garch, coint_var: joint } = settings;
  const [reports, setReports] = useState<Partial<Record<Task, Report>>>({});
  const [runIssue, setRunIssue] = useState<ModelIssue | null>(null);
  const config = tasks[task];
  const report = reports[task];
  const multi = task === "coint_var";
  const activeColumns = useMemo(() => (multi ? group : (target ? [target] : [])), [multi, group, target]);
  const columnLabels = useMemo(() => Object.fromEntries(meta.columns.map(c => [c.key, c.label])), [meta]);

  useEffect(() => {
    if (!requestedTask) return;
    setTask(prev => {
      if ((requestedTask.task === "coint_var") !== (prev === "coint_var")) {
        setGapStrategy(undefined);
        setQuarterlyAggOptIn(false);
          setObservationOrderOptIn(false);
        setReports({});
      }
      return requestedTask.task;
    });
    setRunIssue(null);
  }, [requestedTask]);

  const effectiveCalendar = useMemo<CalendarOptions | undefined>(() => {
    if (!calendar && !observationOrderOptIn && !quarterlyAggOptIn) return undefined;
    return {
      ...calendar,
      ...(observationOrderOptIn ? { observationOrder: true } : {}),
      ...(quarterlyAggOptIn ? { frequency: "quarterly" as const } : {}),
    };
  }, [calendar, observationOrderOptIn, quarterlyAggOptIn]);

  const fallbackCols = useMemo(
    () => (activeColumns.length ? activeColumns : [data.columns[0]]),
    [activeColumns, data.columns],
  );
  const baseAudit = useMemo(
    () => modelData(data, fallbackCols, undefined, { calendar: effectiveCalendar }).audit,
    [data, fallbackCols, effectiveCalendar],
  );
  const hasGaps = baseAudit.after.gapCount > 0;
  const canOptObservationOrder = Boolean(
    baseAudit.frequency === "market_day" && baseAudit.calendarStatus === "unverified",
  );
  const hasMixedQuarterBlock = Boolean(baseAudit.mixedQuarterMonthlyBlock);
  const activeStrategy = hasGaps ? gapStrategy : undefined;
  const previewTransform = task === "garch" ? garch.transform : "level";
  const sampleInfo = useMemo(
    () => modelData(data, fallbackCols, activeStrategy, { transform: previewTransform, calendar: effectiveCalendar }),
    [data, fallbackCols, activeStrategy, previewTransform, effectiveCalendar],
  );
  const { payload: sample, audit } = sampleInfo;

  const { continuous, longest, segmented } = useMemo(() => ({
    continuous: hasGaps ? null : safePrepare(data.rows, fallbackCols, undefined, effectiveCalendar),
    longest: hasGaps ? safePrepare(data.rows, fallbackCols, "longest-contiguous", effectiveCalendar) : null,
    segmented: hasGaps ? safePrepare(data.rows, fallbackCols, "segmented-diff", effectiveCalendar) : null,
  }), [hasGaps, data.rows, fallbackCols, effectiveCalendar]);
  const prepared = activeStrategy === "longest-contiguous" ? longest
    : activeStrategy === "segmented-diff" ? segmented : continuous;

  const modelRows = prepared?.value?.rows ?? [];
  const n = modelRows.length;
  const usesAdf = task === "adf" || multi || (task === "arima" && arima.d === "auto");
  const minRequired = task === "arima" && arima.d === "auto" ? 27 : config.min;
  const maxLag = Math.min(12, Math.floor((n - 1) / 2) - 1 - { c: 1, ct: 2, n: 0 }[adf.regression]);
  const adfTag = adf.autolag === "fixed"
    ? `${adf.regression} + 固定 ${adf.lag} 阶`
    : `${adf.regression} + ${adf.autolag}`;

  function validate() {
    if (data.metadata?.modelBlock) return data.metadata.modelBlock;
    if (!multi && !target) {
      return targetRemovedNotice || "请先明确选择目标变量后再运行模型。";
    }
    if (multi && group.length < 2) return "协整与 VAR 至少需要两个数值列，请更换数据源。";
    if (audit.duplicates.length) return "检测到重复日期冲突，请先修正原始数据后重新导入。";
    if (audit.mixedQuarterMonthlyBlock) return audit.mixedQuarterMonthlyBlock;
    if (hasGaps && !activeStrategy) {
      return `时间缺口始于 ${audit.after.gaps[0]}（共 ${audit.after.gapCount} 期）。请先在上方选择「最长连续区间」或「分段差分」，不自动插值。`;
    }
    if (!prepared?.value) return prepared?.error ?? "请先选择时间缺口处理方式。";
    if (activeStrategy === "segmented-diff") return "";
    if (n < minRequired) {
      return `当前可用连续区间仅 ${n} 期，至少需要 ${minRequired} 期连续观测。`;
    }
    if (activeColumns.some(col => modelRows.every(row => row.values[col] === modelRows[0].values[col]))) {
      return "所选变量在有效区间内为常数序列，请更换变量。";
    }
    if (task === "garch" && garch.transform === "pct_return" && modelRows.some(row => (row.values[activeColumns[0]] ?? 0) <= 0)) {
      return "对数收益率要求正值，请改用一阶差分。";
    }
    if (usesAdf && adf.autolag === "fixed" && adf.lag > maxLag) {
      return `当前有效连续样本下，ADF 固定滞后上限为 ${Math.max(0, maxLag)} 阶。请在平稳性检验中调整。`;
    }
    return "";
  }
  const issue = validate();

  function selectTarget(value: string) {
    if (!value) return;
    if (annualPeriods(source, calendar, target) !== annualPeriods(source, calendar, value)) {
      change("garch", { periodsPerYear: annualPeriods(source, calendar, value) });
    }
    setTarget(value);
    onTargetChange?.(value);
    setGapStrategy(undefined);
    setObservationOrderOptIn(false);
    setReports({});
    setRunIssue(null);
  }

  function change<K extends Task>(key: K, patch: Partial<Settings[K]>) {
    setSettings({ ...settings, [key]: { ...settings[key], ...patch } });
    if (key === "adf") {
      setReports({ ...reports, adf: undefined, arima: arima.d === "auto" ? undefined : reports.arima, coint_var: undefined });
    } else {
      setReports({ ...reports, [key]: undefined });
    }
    setRunIssue(null);
  }

  function selectGapStrategy(next: GapStrategy) {
    if (next === gapStrategy) return;
    setGapStrategy(next);
    setReports({});
    setRunIssue(null);
  }

  function toggle(key: string) {
    const next = group.includes(key) ? group.filter(c => c !== key) : [...group, key];
    const y = next.includes(joint.y) ? joint.y : next.find(c => c !== joint.x)!;
    const x = next.includes(joint.x) ? joint.x : next.find(c => c !== y)!;
    setGroup(next);
    onGroupChange?.(next);
    setGapStrategy(undefined);
    setQuarterlyAggOptIn(false);
    setObservationOrderOptIn(false);
    setSettings({ ...settings, coint_var: { ...joint, y, x } });
    setReports({});
    setRunIssue(null);
  }

  async function estimate(exploratoryOverride = false) {
    const request: ModelRequest = task === "adf"
      ? { task, payload: { ...sample, gapStrategy: activeStrategy, ...adf } }
      : task === "arima"
        ? { task, payload: { ...sample, gapStrategy: activeStrategy, ...arima, ...(arima.d === "auto" ? { adfSettings: adf } : {}) } }
        : task === "garch"
          ? { task, payload: { ...sample, gapStrategy: activeStrategy, ...garch } }
          : {
            task,
            payload: {
              ...sample, gapStrategy: activeStrategy, ...joint, adfSettings: adf,
              ...(exploratoryOverride ? { exploratory: true } : {}),
            },
          };
    setRunIssue(null);
    try {
      const result = await run(request);
      setReports({ ...reports, [task]: { request, result } });
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") return;
      if (caught instanceof ModelRunError) {
        setRunIssue(caught.issue);
      } else {
        setRunIssue({
          kind: "runtime_error",
          code: "execution",
          headline: "模型估计未能完成。",
          guidance: "请检查所选变量与设定，必要时重置引擎后重试。",
          diagnosticDetails: { raw: caught instanceof Error ? caught.message : String(caught) },
          suggestedAction: "reset_engine",
        });
      }
    }
  }

  function selectTask(key: Task) {
    const nextMulti = key === "coint_var";
    if (nextMulti !== multi && (gapStrategy || quarterlyAggOptIn || observationOrderOptIn)) {
      setGapStrategy(undefined);
      setQuarterlyAggOptIn(false);
      setObservationOrderOptIn(false);
      setReports({});
    }
    setTask(key);
    setRunIssue(null);
  }

  const longestSpan = longest?.value?.intervals[0];
  const segmentedPreview = segmented?.value;
  const segmentedTotalDiffs = segmentedPreview?.differenceSegments.reduce((sum, seg) => sum + seg.length, 0) ?? 0;

  return <>
    <div className="wb-tabs" role="tablist" aria-label="计量模型">
      {taskKeys.map((key, index) => {
        const { name, code, icon: Icon } = tasks[key];
        return <button type="button" key={key} role="tab" disabled={busy} id={"tab-" + key}
          aria-selected={key === task} tabIndex={key === task ? 0 : -1} aria-controls="model-panel"
          onKeyDown={event => {
            const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
            if (!step) return;
            event.preventDefault();
            const next = taskKeys[(index + step + taskKeys.length) % taskKeys.length];
            selectTask(next);
            document.getElementById("tab-" + next)?.focus();
          }}
          onClick={() => selectTask(key)}>
          <Icon size={18} strokeWidth={1.65} />{name}<small>{key === "coint_var" ? "VAR · IRF" : code}</small>
        </button>;
      })}
    </div>
    {(hasGaps || audit.before.gapCount > 0 || audit.wasUnsorted || audit.alignmentLoss > 0
      || meta.frequency === "custom" || Boolean(audit.calendarNote) || Boolean(audit.mixedQuarterMonthlyBlock)) && (
      <TimeAuditBanner
        audit={audit}
        columns={fallbackCols}
        columnLabels={columnLabels}
        scopeLabel={multi ? "当前多变量联合样本" : target ? `当前选列 ${columnLabels[target] ?? target}` : "待选目标变量"}
      />
    )}
    {derivedIsCustomCrossDimension && derivedCol && activeColumns.includes(derivedCol) && data.metadata?.spread?.customDefinition && (
      <aside className="wb-callout-warn" role="note">
        <div className="wb-callout-head">
          <TriangleAlert size={15} strokeWidth={1.65} />
          <strong>自定义异量纲派生变量风险标记</strong>
        </div>
        <p>
          当前建模包含异量纲自定义变量 <code>{derivedCol}</code>（单位：{data.metadata.spread.customDefinition.unit}；
          公式：{data.metadata.spread.customDefinition.formula}；风险说明：{data.metadata.spread.customDefinition.riskNote}）。
        </p>
      </aside>
    )}
    <div className="lab-grid" id="model-panel" role="tabpanel" aria-labelledby={"tab-" + task}>
      <div className="lab-controls">
        <h2>{config.code}{task === "garch" ? "(1,1)" : ""} 模型设定</h2>
        <fieldset disabled={busy} className="wb-inputs">
          {!multi && (
            target ? (
              <Field label="目标变量" value={target} options={data.columns}
                names={meta.columns.map(c => c.label === c.key ? c.label : c.label + " · " + c.key)}
                change={selectTarget} />
            ) : (
              <label className="wb-field">目标变量
                <select
                  aria-label="目标变量"
                  value=""
                  onChange={event => selectTarget(event.target.value)}
                >
                  <option value="">请重新选择目标变量…</option>
                  {meta.columns.map(c => (
                    <option key={c.key} value={c.key}>
                      {c.label === c.key ? c.label : `${c.label} · ${c.key}`}
                    </option>
                  ))}
                </select>
              </label>
            )
          )}
          {task === "adf" && <>
            <Field label="回归设定" value={adf.regression} options={["c", "ct", "n"] as const}
              names={["含截距 · c", "含截距与趋势 · ct", "无截距 · n"]} change={regression => change("adf", { regression })} />
            <Field label="滞后准则" value={adf.autolag} options={["AIC", "BIC", "fixed"] as const}
              names={["AIC · 赤池信息准则", "BIC · 贝叶斯信息准则", "固定滞后"]} change={autolag => change("adf", { autolag })} />
            {adf.autolag === "fixed" && <Field label="固定阶数" value={adf.lag}
              options={Array.from({ length: 13 }, (_, i) => i)} change={lag => change("adf", { lag })} />}
          </>}
          {task === "arima" && <>
            <div className="wb-orders">
              <Field label="p" value={arima.p} options={[0, 1, 2, 3] as const} change={p => change("arima", { p })} />
              <Field label="d" value={arima.d} options={["auto", 0, 1, 2] as const}
                names={["自动 · ADF", "0", "1", "2"]} change={d => change("arima", { d })} />
              <Field label="q" value={arima.q} options={[0, 1, 2] as const} change={q => change("arima", { q })} />
            </div>
            {arima.d === "auto" && (
              <p className="wb-adf-sync">自动差分将沿用当前 ADF 设定（{adfTag}），阶数未定时会中止自动选阶。</p>
            )}
            <Field label="预测期数 h" value={arima.h} options={Array.from({ length: 22 }, (_, i) => i + 3)}
              change={h => change("arima", { h })} />
          </>}
          {task === "garch" && <>
            <Field label="序列变换" value={garch.transform} options={["diff", "pct_return"] as const}
              names={["一阶差分", "对数收益率 × 100"]} change={transform => change("garch", { transform })} />
            <Field label="年化基准 · 每年期数" value={garch.periodsPerYear} options={periods}
              names={["1 · 年度", "4 · 季度", "12 · 月度", "52 · 周度", "252 · 交易日", "365 · 自然日"]}
              change={periodsPerYear => change("garch", { periodsPerYear })} />
          </>}
          {multi && <>
            <fieldset className="wb-group"><legend>选择 2–4 个变量</legend>
              {meta.columns.map(c => <label key={c.key} title={c.label}>
                <input type="checkbox" checked={group.includes(c.key)} onChange={() => toggle(c.key)}
                  disabled={group.includes(c.key) ? group.length <= 2 : group.length >= 4} />
                {c.key}
              </label>)}
            </fieldset>
            <p className="lab-note">冲击排序　{group.join(" → ")}</p>
            {group.length >= 2 && <div className="wb-orders">
              <Field label="协整 Y" options={group} value={joint.y}
                change={y => change("coint_var", { y, x: y === joint.x ? joint.y : joint.x })} />
              <Field label="协整 X" options={group} value={joint.x}
                change={x => change("coint_var", { x, y: x === joint.y ? joint.x : joint.y })} />
            </div>}
            <Field label="VAR 滞后阶数" value={joint.lag} options={["auto", 1, 2, 3, 4] as const}
              names={["自动 · AIC 选 1–4 阶"]} change={lag => change("coint_var", { lag })} />
            <Field label="VAR 输入" value={joint.mode} options={["auto", "level", "diff"] as const}
              names={["自动 · ADF 检测", "水平值", "一阶差分"]} change={mode => change("coint_var", { mode })} />
            <p className="wb-adf-sync">协整前提与 VAR 自动变换沿用当前 ADF 设定（{adfTag}）。</p>
          </>}
        </fieldset>
        {canOptObservationOrder && (
          <div className="gap-strategy-box" role="group" aria-label="交易日历选项">
            <h3>交易日历选项（未核对完整法定休市日）</h3>
            <p className="lab-note">
              已排除周末休市日；其余未出现的工作日可能为市场休市日。若已确认数据无真实漏报，可显式按交易日观测顺序处理（不补零、不插值）：
            </p>
            <div className="gap-options">
              <button
                type="button"
                disabled={busy}
                aria-pressed={observationOrderOptIn}
                onClick={() => {
                  setObservationOrderOptIn(prev => !prev);
                  setGapStrategy(undefined);
                  setReports({});
                  setRunIssue(null);
                }}
              >
                <span><strong>{observationOrderOptIn ? "已启用：按交易日观测顺序处理" : "按交易日观测顺序处理（交易日历待核）"}</strong></span>
                <small>{observationOrderOptIn ? "再次点击可恢复工作日缺口核查" : "显式确认后按现有有序交易日连续估计，并标注交易日历待核"}</small>
              </button>
            </div>
          </div>
        )}
        {(hasMixedQuarterBlock || quarterlyAggOptIn) && multi && (
          <div className="gap-strategy-box" role="group" aria-label="月季混频多变量选项">
            <h3>季频与月频混频处理</h3>
            <p className="lab-note">
              {quarterlyAggOptIn
                ? "当前已按季末月显式聚合为季度同频（仅保留 03/06/09/12 月，不插值）。"
                : "季频序列在非季末月为结构性空月，不能直接与月频序列合并做月频 VAR/协整。"}
            </p>
            <div className="gap-options">
              <button
                type="button"
                disabled={busy}
                aria-pressed={quarterlyAggOptIn}
                onClick={() => {
                  setQuarterlyAggOptIn(prev => !prev);
                  setGapStrategy(undefined);
                  setReports({});
                  setRunIssue(null);
                }}
              >
                <span><strong>{quarterlyAggOptIn ? "已启用：按季末聚合为季度同频" : "显式按季末聚合为季度同频"}</strong></span>
                <small>仅保留季末月（Q1–Q4），不补月、不插值</small>
              </button>
            </div>
          </div>
        )}
        {hasGaps && (
          <div className="gap-strategy-box" role="group" aria-label="时间缺口处理策略">
            <h3>时间缺口处理（必选，不自动插值）</h3>
            <p className="lab-note">
              清洗后存在 {audit.after.gapCount} 期中断（如 {audit.after.gaps.slice(0, 3).join("、")}），请选择处理方式：
            </p>
            <div className="gap-options">
              <button
                type="button"
                disabled={busy}
                aria-pressed={activeStrategy === "longest-contiguous"}
                onClick={() => selectGapStrategy("longest-contiguous")}
              >
                <span><Scissors size={14} strokeWidth={1.65} /><strong>最长连续区间</strong></span>
                <small>
                  {longestSpan
                    ? `${longestSpan.start} 至 ${longestSpan.end}（${longestSpan.count} 期），用于单段估计`
                    : "自动取最长连续段"}
                </small>
              </button>
              <button
                type="button"
                disabled={busy}
                aria-pressed={activeStrategy === "segmented-diff"}
                onClick={() => selectGapStrategy("segmented-diff")}
              >
                <span><Split size={14} strokeWidth={1.65} /><strong>分段差分（不拼接建模）</strong></span>
                <small>
                  {segmentedPreview
                    ? `保留 ${segmentedPreview.intervals.length} 段，共 ${segmentedTotalDiffs} 个有效相邻差分`
                    : "各段分别差分，禁止跨缺口相减"}
                </small>
              </button>
            </div>
          </div>
        )}
        <p className="wb-count">
          {activeStrategy === "longest-contiguous" && longestSpan
            ? `已选最长连续区间 ${longestSpan.start}–${longestSpan.end}（${longestSpan.count} 期） · 原始 ${data.rows.length} 行`
            : activeStrategy === "segmented-diff"
              ? `分段差分模式 · 共 ${segmentedPreview?.intervals.length ?? 0} 段 / ${segmentedTotalDiffs} 个相邻差分`
              : `完整样本 ${audit.after.count} 期　剔除缺失 ${audit.alignmentLoss} 期`}
        </p>
        {issue && <p className="data-error" role="alert">{issue}</p>}
        <button className="button-primary" type="button" onClick={() => void estimate()} disabled={busy || !!issue}>
          {busy ? <LoaderCircle size={16} strokeWidth={1.65} className="motion-safe:animate-spin" /> :
            <Play size={16} strokeWidth={1.65} />}
          {busy ? loading ? "正在加载引擎" : "正在计算" : activeStrategy === "segmented-diff" ? "输出分段差分" : "运行模型"}
        </button>
        <p className="lab-note">{config.note}</p>
      </div>
      <div className="wb-right-col">
        {runIssue && (
          <IssueCard
            issue={runIssue}
            onReturnAdf={() => selectTask("adf")}
            onResetEngine={onResetEngine ? () => { onResetEngine(); setRunIssue(null); } : undefined}
          />
        )}
        {report
          ? (
            <Results
              key={task}
              {...report}
              busy={busy}
              onReturnAdf={col => {
                if (col && col !== target && data.columns.includes(col)) selectTarget(col);
                selectTask("adf");
              }}
              onRunExploratoryVar={() => void estimate(true)}
            />
          )
          : target || multi
            ? <Preview source={source} columns={sample.columns} sampleInfo={sampleInfo} strategy={activeStrategy} inputTransform={inputTransform} />
            : (
              <section className="wb-sample-panel wb-sample-blocked" role="status">
                <div className="wb-sample-head"><h3>请先选择目标变量</h3></div>
                <p className="lab-note">{targetRemovedNotice || "原目标变量已移除，请从左侧重新指定目标变量后再运行模型。"}</p>
              </section>
            )}
      </div>
    </div>
  </>;
}
