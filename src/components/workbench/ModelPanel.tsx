import { memo, useMemo, useState } from "react";
import { Activity, ChartNoAxesCombined, GitFork, LoaderCircle, Play, Scissors, Split, TrendingUp } from "lucide-react";
import type { ModelRequest, ModelResult, Settings, Task } from "@/lib/pyodide/types";
import { modelData } from "@/lib/pyodide/modelData";
import { computeSeriesStats, periodStart } from "@/lib/quant/csv";
import { prepareTimeSeries, type GapStrategy } from "@/lib/quant/timeIndex";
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
const taskKeys = Object.keys(tasks) as Task[];
const periods = [1, 4, 12, 52, 252, 365];

function annualPeriods({ data, meta }: Source) {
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

const Preview = memo(function Preview({ source, columns }: { source: Source; columns: string[] }) {
  const rows = source.data.rows;
  const selected = columns.map(key => source.meta.columns.find(c => c.key === key)!);
  const stats = computeSeriesStats(rows.map(row => row.values[columns[0]]));
  const primary = selected[0];
  const metadata = source.data.metadata;
  const watermark = metadata?.kind === "simulation"
    ? `${metadata.label}（非历史行情）`
    : metadata && metadata.kind !== "upload" ? metadata.label : `本地 CSV · ${source.meta.name}`;
  function format(value: number | null) {
    return value == null ? "—" : value.toFixed(primary.digits) + primary.unit;
  }
  return <div className="lab-results">
    <section className="lab-chart wb-preview">
      <div className="lab-row"><h2>样本概览</h2><span className="meta">原始观测值</span></div>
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
    {columns.length === 1 && <dl className="wb-stats">
      {[["有效观测", stats.count + " 期"], ["最近有效值", format(stats.latest)], ["样本均值", format(stats.mean)],
        ["样本标准差", format(stats.stdDev)]].map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>}
  </div>;
});

function safePrepare(rows: Source["data"]["rows"], columns: string[], strategy?: GapStrategy) {
  try {
    return { value: prepareTimeSeries(rows, columns, strategy), error: "" };
  } catch (caught) {
    return { value: null, error: caught instanceof Error ? caught.message : "样本校验未通过。" };
  }
}

export function ModelPanel({ source, run, busy, loading }: {
  source: Source; run: (request: ModelRequest) => Promise<ModelResult>; busy: boolean; loading: boolean;
}) {
  const { data, meta } = source;
  const [task, setTask] = useState<Task>("adf");
  const [target, setTarget] = useState(meta.defaultSeries[0]);
  const [group, setGroup] = useState(() => ["us_10y", "cn_10y", "usdcny"].every(c => data.columns.includes(c))
    ? ["us_10y", "cn_10y", "usdcny"] : meta.defaultSeries.slice(0, 4));
  const [gapStrategy, setGapStrategy] = useState<GapStrategy | undefined>(undefined);
  const [settings, setSettings] = useState<Settings>(() => ({
    adf: { regression: "c", autolag: "AIC", lag: 1 },
    arima: { p: 1, d: 1, q: 1, h: 12 },
    garch: { transform: "diff", periodsPerYear: annualPeriods(source) },
    coint_var: { y: group[0], x: group[1], mode: "auto", lag: "auto" },
  }));
  const { adf, arima, garch, coint_var: joint } = settings;
  const [reports, setReports] = useState<Partial<Record<Task, Report>>>({});
  const [error, setError] = useState("");
  const config = tasks[task];
  const report = reports[task];
  const multi = task === "coint_var";
  const activeColumns = useMemo(() => (multi ? group : [target]), [multi, group, target]);
  const columnLabels = useMemo(() => Object.fromEntries(meta.columns.map(c => [c.key, c.label])), [meta]);

  const { payload: sample, audit } = useMemo(
    () => modelData(data, activeColumns), [data, activeColumns],
  );
  const hasGaps = audit.after.gapCount > 0;
  const activeStrategy = hasGaps ? gapStrategy : undefined;

  const { continuous, longest, segmented } = useMemo(() => ({
    continuous: hasGaps ? null : safePrepare(data.rows, activeColumns),
    longest: hasGaps ? safePrepare(data.rows, activeColumns, "longest-contiguous") : null,
    segmented: hasGaps ? safePrepare(data.rows, activeColumns, "segmented-diff") : null,
  }), [hasGaps, data.rows, activeColumns]);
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
    if (multi && group.length < 2) return "协整与 VAR 至少需要两个数值列，请更换数据源。";
    if (audit.duplicates.length) return "检测到重复日期冲突，请先修正原始数据后重新导入。";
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

  function change<K extends Task>(key: K, patch: Partial<Settings[K]>) {
    setSettings({ ...settings, [key]: { ...settings[key], ...patch } });
    if (key === "adf") {
      setReports({ ...reports, adf: undefined, arima: arima.d === "auto" ? undefined : reports.arima, coint_var: undefined });
    } else {
      setReports({ ...reports, [key]: undefined });
    }
    setError("");
  }

  function selectGapStrategy(next: GapStrategy) {
    if (next === gapStrategy) return;
    setGapStrategy(next);
    setReports({});
    setError("");
  }

  function toggle(key: string) {
    const next = group.includes(key) ? group.filter(c => c !== key) : [...group, key];
    const y = next.includes(joint.y) ? joint.y : next.find(c => c !== joint.x)!;
    const x = next.includes(joint.x) ? joint.x : next.find(c => c !== y)!;
    setGroup(next);
    setGapStrategy(undefined);
    setSettings({ ...settings, coint_var: { ...joint, y, x } });
    setReports({ ...reports, coint_var: undefined });
    setError("");
  }

  async function estimate() {
    const request: ModelRequest = task === "adf"
      ? { task, payload: { ...sample, gapStrategy: activeStrategy, ...adf } }
      : task === "arima"
        ? { task, payload: { ...sample, gapStrategy: activeStrategy, ...arima, ...(arima.d === "auto" ? { adfSettings: adf } : {}) } }
        : task === "garch"
          ? { task, payload: { ...sample, gapStrategy: activeStrategy, ...garch } }
          : { task, payload: { ...sample, gapStrategy: activeStrategy, ...joint, adfSettings: adf } };
    setError("");
    try {
      const result = await run(request);
      setReports({ ...reports, [task]: { request, result } });
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") return;
      setError(caught instanceof Error ? caught.message : "模型估计失败，请检查数据与参数。");
    }
  }

  function selectTask(key: Task) {
    const nextMulti = key === "coint_var";
    if (nextMulti !== multi && gapStrategy) {
      setGapStrategy(undefined);
      setReports({});
    }
    setTask(key);
    setError("");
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
    {(hasGaps || audit.before.gapCount > 0 || audit.wasUnsorted || audit.alignmentLoss > 0 || meta.frequency === "custom") && (
      <TimeAuditBanner
        audit={audit}
        columns={activeColumns}
        columnLabels={columnLabels}
        scopeLabel={multi ? "当前多变量联合样本" : `当前选列 ${columnLabels[target] ?? target}`}
      />
    )}
    <div className="lab-grid" id="model-panel" role="tabpanel" aria-labelledby={"tab-" + task}>
      <div className="lab-controls">
        <h2>{config.code}{task === "garch" ? "(1,1)" : ""} 模型设定</h2>
        <fieldset disabled={busy} className="wb-inputs">
          {!multi && <Field label="目标变量" value={target} options={data.columns}
            names={meta.columns.map(c => c.label === c.key ? c.label : c.label + " · " + c.key)}
            change={value => {
              setTarget(value);
              setGapStrategy(undefined);
              setReports({ coint_var: reports.coint_var });
              setError("");
            }} />}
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
        {(issue || error) && <p className="data-error" role="alert">{issue || error}</p>}
        <button className="button-primary" type="button" onClick={estimate} disabled={busy || !!issue}>
          {busy ? <LoaderCircle size={16} strokeWidth={1.65} className="motion-safe:animate-spin" /> :
            <Play size={16} strokeWidth={1.65} />}
          {busy ? loading ? "正在加载引擎" : "正在计算" : activeStrategy === "segmented-diff" ? "输出分段差分" : "运行模型"}
        </button>
        <p className="lab-note">{config.note}</p>
      </div>
      {report ? <Results key={task} {...report} /> : <Preview source={source} columns={sample.columns} />}
    </div>
  </>;
}
