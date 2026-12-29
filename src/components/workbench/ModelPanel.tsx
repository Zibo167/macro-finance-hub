import { memo, useMemo, useState } from "react";
import { Activity, ChartNoAxesCombined, GitFork, LoaderCircle, Play, TrendingUp } from "lucide-react";
import type { ModelData, ModelRequest, ModelResult, Settings, Task } from "@/lib/pyodide/types";
import { computeSeriesStats, periodStart } from "@/lib/quant/csv";
import { seriesOptions, seriesColor } from "@/components/charts/macroOptions";
import { EChartsClient } from "@/components/charts/EChartsClient";
import { Results } from "./Results";
import type { Source } from "./Workbench";

const tasks = {
  adf: { name: "平稳性检验", code: "ADF", icon: Activity, min: 27,
    note: "同时检验原序列与一阶差分的单位根，并查看前 12 阶自相关和偏自相关。若序列有确定性趋势，可选择含趋势的回归。" },
  arima: { name: "时间序列预测", code: "ARIMA", icon: TrendingUp, min: 16,
    note: "p、d、q 分别控制自回归、差分与移动平均阶数。每一步对应一个观测期，预测区间按 95% 置信水平计算。" },
  garch: { name: "波动率建模", code: "GARCH", icon: ChartNoAxesCombined, min: 20,
    note: "利率可用一阶差分，价格与汇率可用对数收益率。以高斯极大似然估计 GARCH(1,1)，按每年期数的平方根折算波动率。" },
  coint_var: { name: "相关性与协整", code: "VAR", icon: GitFork, min: 27,
    note: "按勾选顺序做 Cholesky 分解。自动模式下，若任一变量在 5% 水平不能拒绝单位根，VAR 将对全部变量取一阶差分。协整检验始终使用水平值。" },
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
      {options.map((item, i) => <option key={item} value={item}>{names?.[i] ?? item}</option>)}
    </select>
  </label>;
}

const Preview = memo(function Preview({ source, columns }: { source: Source; columns: string[] }) {
  const rows = source.data.rows;
  const selected = columns.map(key => source.meta.columns.find(c => c.key === key)!);
  const stats = computeSeriesStats(rows.map(row => row.values[columns[0]]));
  const primary = selected[0];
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
        <EChartsClient label="建模前的样本时序图" option={seriesOptions(selected, rows, false)} />
      </div>
      <p className="lab-note">数据仅在本地处理。缩放图表不改变建模区间，所选变量的完整观测按日期顺序视为等间隔样本。</p>
    </section>
    {columns.length === 1 && <dl className="wb-stats">
      {[["有效观测", stats.count + " 期"], ["最近有效值", format(stats.latest)], ["样本均值", format(stats.mean)],
        ["样本标准差", format(stats.stdDev)]].map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>}
  </div>;
});

export function ModelPanel({ source, run, busy, loading }: {
  source: Source; run: (request: ModelRequest) => Promise<ModelResult>; busy: boolean; loading: boolean;
}) {
  const { data, meta } = source;
  const [task, setTask] = useState<Task>("adf");
  const [target, setTarget] = useState(meta.defaultSeries[0]);
  const [group, setGroup] = useState(() => ["us_10y", "cn_10y", "usdcny"].every(c => data.columns.includes(c))
    ? ["us_10y", "cn_10y", "usdcny"] : meta.defaultSeries.slice(0, 4));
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
  const sample = useMemo<ModelData>(() => {
    const columns = multi ? group : [target];
    return {
      columns, dates: data.rows.map(r => r.date),
      values: data.rows.map(r => columns.map(key => r.values[key])),
    };
  }, [multi, group, target, data]);
  const complete = useMemo(() => sample.values.filter(row => row.every(value => value !== null)), [sample]);
  const n = complete.length;
  const maxLag = Math.min(12, Math.floor((n - 1) / 2) - 1 - { c: 1, ct: 2, n: 0 }[adf.regression]);
  function validate() {
    if (multi && group.length < 2) return "协整与 VAR 至少需要两个数值列，请更换数据源。";
    if (n < config.min) return "当前模型至少需要 " + config.min + " 期完整观测，请扩大样本。";
    if (sample.columns.some((_, i) => complete.every(row => row[i] === complete[0][i]))) {
      return "所选变量含常数序列，请更换变量。";
    }
    if (task === "garch" && garch.transform === "pct_return" && complete.some(row => row[0]! <= 0)) {
      return "对数收益率要求正值，请改用一阶差分。";
    }
    if (task === "adf" && adf.autolag === "fixed" && adf.lag > maxLag) return "当前固定滞后上限为 " + maxLag + " 阶。";
    return "";
  }
  const issue = validate();

  function change<K extends Task>(key: K, patch: Partial<Settings[K]>) {
    setSettings({ ...settings, [key]: { ...settings[key], ...patch } });
    setReports({ ...reports, [key]: undefined });
    setError("");
  }
  function toggle(key: string) {
    const next = group.includes(key) ? group.filter(c => c !== key) : [...group, key];
    const y = next.includes(joint.y) ? joint.y : next.find(c => c !== joint.x)!;
    const x = next.includes(joint.x) ? joint.x : next.find(c => c !== y)!;
    setGroup(next);
    change("coint_var", { y, x });
  }
  async function estimate() {
    const request: ModelRequest = task === "adf" ? { task, payload: { ...sample, ...adf } }
      : task === "arima" ? { task, payload: { ...sample, ...arima } }
      : task === "garch" ? { task, payload: { ...sample, ...garch } }
      : { task, payload: { ...sample, ...joint } };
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
    setTask(key);
    setError("");
  }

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
    <div className="lab-grid" id="model-panel" role="tabpanel" aria-labelledby={"tab-" + task}>
      <div className="lab-controls">
        <h2>{config.code}{task === "garch" ? "(1,1)" : ""} 模型设定</h2>
        <fieldset disabled={busy} className="wb-inputs">
          {!multi && <Field label="目标变量" value={target} options={data.columns}
            names={meta.columns.map(c => c.label === c.key ? c.label : c.label + " · " + c.key)}
            change={value => {
              setTarget(value);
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
              <Field label="d" value={arima.d} options={[0, 1, 2] as const} change={d => change("arima", { d })} />
              <Field label="q" value={arima.q} options={[0, 1, 2] as const} change={q => change("arima", { q })} />
            </div>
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
          </>}
        </fieldset>
        <p className="wb-count">完整样本 {n} 期　剔除缺失 {data.rows.length - n} 期</p>
        {(issue || error) && <p className="data-error" role="alert">{issue || error}</p>}
        <button className="button-primary" type="button" onClick={estimate} disabled={busy || !!issue}>
          {busy ? <LoaderCircle size={16} strokeWidth={1.65} className="motion-safe:animate-spin" /> :
            <Play size={16} strokeWidth={1.65} />}
          {busy ? loading ? "正在加载引擎" : "正在计算" : "运行模型"}
        </button>
        <p className="lab-note">{config.note}</p>
      </div>
      {report ? <Results key={task} {...report} /> : <Preview source={source} columns={sample.columns} />}
    </div>
  </>;
}
