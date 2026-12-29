"use client";

import { useEffect, useMemo, useState } from "react";
import { Activity, CalendarDays, Download, Plus, Search, TriangleAlert, X } from "lucide-react";
import type { EChartsOption } from "echarts";
import { EChartsClient, ink } from "@/components/charts/EChartsClient";
import { seriesColor } from "@/components/charts/macroOptions";
import {
  PrivateApiError, comparePrivateSeries, fetchPrivateCatalog,
} from "@/lib/private/client";
import type {
  PrivateAlignment, PrivateComparisonResult, PrivateSeriesMeta,
} from "@/lib/private/types";
import { alignmentLabels, formatPrivateNumber, frequencyLabels, chartSlots } from "./format";
import { usePrivateDownload } from "./usePrivateDownload";

function buildComparisonOption(result: PrivateComparisonResult): EChartsOption {
  const slots = chartSlots(result.rows);
  const dates = slots.map(row => row?.period ?? "缺期断开");
  const units = [...new Set(result.series.map(item => item.meta.unit || "未标注"))];
  const dualAxis = !result.normalized && units.length === 2;
  return {
    title: {
      subtext: `私人多指标对比 · ${result.normalized ? "基期 = 100" : "原值"} · 事后分析`,
      right: 12,
      top: 0,
      subtextStyle: { color: ink.muted, fontSize: 11 },
    },
    grid: { top: 44, left: 52, right: dualAxis ? 52 : 24, bottom: 58 },
    legend: { top: 4, left: 10, type: "scroll" },
    tooltip: {
      trigger: "axis",
      confine: true,
      backgroundColor: ink.paper,
      borderColor: ink.grid,
      textStyle: { fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 12, color: ink.text },
    },
    xAxis: {
      type: "category",
      data: dates,
      boundaryGap: dates.length <= 1,
      axisLine: { onZero: false },
      axisTick: { show: false },
      axisLabel: { showMinLabel: true, showMaxLabel: true, hideOverlap: true, fontSize: 11 },
    },
    yAxis: dualAxis
      ? [
        { type: "value", scale: true, name: units[0], axisLabel: { fontSize: 11 } },
        { type: "value", scale: true, name: units[1], splitLine: { show: false }, axisLabel: { fontSize: 11 } },
      ]
      : [{ type: "value", scale: true, name: result.normalized ? "基期 = 100" : (units.length > 1 ? "各列原单位" : units[0]), axisLabel: { fontSize: 11 } }],
    dataZoom: [
      {
        type: "slider",
        xAxisIndex: 0,
        bottom: 6,
        height: 20,
        show: dates.length > 2,
        brushSelect: false,
        borderColor: ink.grid,
        backgroundColor: ink.surface,
        fillerColor: "rgba(30, 58, 138, .10)",
      },
    ],
    series: result.series.map((item, idx) => ({
      name: item.meta.name,
      type: "line",
      connectNulls: false,
      color: seriesColor(idx),
      yAxisIndex: dualAxis && (item.meta.unit || "未标注") === units[1] ? 1 : 0,
      lineStyle: { width: 2.1 },
      showSymbol: dates.length <= 24,
      symbolSize: 5,
      data: slots.map(row => row?.values[item.meta.code] ?? null),
    })),
  };
}

function buildOverlayOption(item: PrivateComparisonResult["series"][number], idx: number, normalized: boolean): EChartsOption {
  const slots = chartSlots(item.observations);
  return {
    title: {
      subtext: `${frequencyLabels[item.meta.frequency]} · ${normalized ? "基期 = 100" : item.meta.unit || "原值"} · 独立时间轴`,
      right: 10,
      top: 0,
      subtextStyle: { color: ink.muted, fontSize: 11 },
    },
    grid: { top: 34, left: 48, right: 20, bottom: 32 },
    tooltip: {
      trigger: "axis",
      confine: true,
      backgroundColor: ink.paper,
      borderColor: ink.grid,
      textStyle: { fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 12, color: ink.text },
    },
    xAxis: {
      type: "category",
      data: slots.map(p => p?.period ?? "缺期断开"),
      axisLine: { onZero: false },
      axisTick: { show: false },
      axisLabel: { showMinLabel: true, showMaxLabel: true, hideOverlap: true, fontSize: 11 },
    },
    yAxis: { type: "value", scale: true, axisLabel: { fontSize: 11 } },
    series: [
      {
        name: item.meta.name,
        type: "line",
        connectNulls: false,
        color: seriesColor(idx),
        lineStyle: { width: 2 },
        showSymbol: item.observations.length <= 24,
        symbolSize: 4,
        data: slots.map(p => p?.value ?? null),
      },
    ],
  };
}

export function PrivateComparePanel({
  codes,
  align,
  onChangeCodes,
  onChangeAlign,
  onSendModel,
  onAuthFailure,
  onActivity,
}: {
  codes: string[];
  align: PrivateAlignment;
  onChangeCodes: (next: string[]) => void;
  onChangeAlign: (next: PrivateAlignment) => void;
  onSendModel: (comparison: PrivateComparisonResult, overlayCode?: string) => void;
  onAuthFailure: (message: string) => void;
  onActivity: () => void;
}) {
  const [catalog, setCatalog] = useState<PrivateSeriesMeta[]>([]);
  const [pickerSearch, setPickerSearch] = useState("");
  const [normalize, setNormalize] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [applied, setApplied] = useState<{ start?: string; end?: string }>({});
  const [result, setResult] = useState<PrivateComparisonResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const { exporting, download } = usePrivateDownload(result, onActivity, onAuthFailure, setError);

  useEffect(() => {
    const controller = new AbortController();
    fetchPrivateCatalog({}, controller.signal)
      .then(data => {
        if (controller.signal.aborted) return;
        setCatalog(data.items);
        onActivity();
      })
      .catch(caught => {
        if (controller.signal.aborted) return;
        if (caught instanceof PrivateApiError && (caught.status === 401 || caught.status === 403)) {
          onAuthFailure(caught.message);
        }
      });
    return () => controller.abort();
  }, [onAuthFailure, onActivity]);

  useEffect(() => {
    setResult(null);
    if (!codes.length) {
      setLoading(false);
      setError("");
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    comparePrivateSeries(
      { codes, start: applied.start, end: applied.end, align, normalize },
      controller.signal,
    )
      .then(data => {
        if (controller.signal.aborted) return;
        setResult(data);
        onActivity();
      })
      .catch(caught => {
        if (controller.signal.aborted) return;
        if (caught instanceof PrivateApiError && (caught.status === 401 || caught.status === 403)) {
          onAuthFailure(caught.message);
          return;
        }
        setResult(null);
        setError(caught instanceof Error ? caught.message : "多指标对比加载失败。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [codes, align, normalize, applied.start, applied.end, onAuthFailure, onActivity]);

  const pickerMatches = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase().replace(/\s+/g, "");
    return catalog
      .filter(item => !codes.includes(item.code))
      .filter(item => !q || `${item.code}${item.name}`.toLowerCase().replace(/\s+/g, "").includes(q))
      .slice(0, 12);
  }, [catalog, codes, pickerSearch]);

  const mainOption = useMemo(
    () => (result && result.align !== "raw_overlay" ? buildComparisonOption(result) : null),
    [result],
  );

  function addCode(code: string) {
    if (codes.includes(code) || codes.length >= 8) return;
    onChangeCodes([...codes, code]);
    setPickerSearch("");
  }

  function removeCode(code: string) {
    onChangeCodes(codes.filter(c => c !== code));
  }

  const labelByCode = useMemo(() => new Map(catalog.map(item => [item.code, item])), [catalog]);

  return (
    <div className="private-stack tabular-nums">
      <section className="data-panel">
        <div className="data-heading">
          <div>
            <h2>多指标历史对比（1–8 项）</h2>
            <p className="meta">支持跨原始与派生序列对比，日/周/月/季混频必须显式选择对齐规则，绝不静默插值。</p>
          </div>
          <div className="data-switch" role="group" aria-label="对比显示模式">
            <button type="button" aria-pressed={!normalize} onClick={() => setNormalize(false)}>原值</button>
            <button type="button" aria-pressed={normalize} onClick={() => setNormalize(true)}>基期 = 100</button>
          </div>
        </div>

        <div className="private-selected-chips" aria-label="已选对比指标">
          {codes.map((code, idx) => {
            const info = labelByCode.get(code);
            return (
              <span key={code} className="private-chip">
                <i style={{ background: seriesColor(idx) }} />
                <span>{info ? `${info.name}（${frequencyLabels[info.frequency]}）` : code}</span>
                <button type="button" aria-label={`移除 ${info?.name ?? code}`} onClick={() => removeCode(code)}>
                  <X size={13} strokeWidth={1.75} />
                </button>
              </span>
            );
          })}
          {codes.length === 0 && <span className="meta">请从下方检索添加 1–8 个私人指标，或从概览/专题点击“对比”。</span>}
        </div>

        <div className="private-compare-controls">
          <label className="private-align-field">
            <span>混频对齐规则</span>
            <select
              aria-label="混频对齐规则"
              value={align}
              onChange={event => onChangeAlign(event.target.value as PrivateAlignment)}
            >
              {(Object.entries(alignmentLabels) as [PrivateAlignment, string][]).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </label>
          <form className="private-range-form" onSubmit={event => {
            event.preventDefault();
            setApplied({ start: start.trim() || undefined, end: end.trim() || undefined });
          }}>
            <CalendarDays size={15} strokeWidth={1.65} />
            <input type="text" aria-label="对比起始期" placeholder="起始期如 2020-01" value={start}
              onChange={e => setStart(e.target.value)} />
            <span>至</span>
            <input type="text" aria-label="对比结束期" placeholder="结束期如 2026-12" value={end}
              onChange={e => setEnd(e.target.value)} />
            <button type="submit" className="data-link">应用区间</button>
          </form>
        </div>

        <div className="private-add-box">
          <label className="private-search-field">
            <Search size={15} strokeWidth={1.65} />
            <input
              type="search"
              aria-label="搜索并添加对比指标"
              placeholder={codes.length >= 8 ? "已达上限 8 项，请先移除再添加" : "输入名称或代码添加对比指标…"}
              disabled={codes.length >= 8}
              value={pickerSearch}
              onChange={event => setPickerSearch(event.target.value)}
            />
          </label>
          {pickerMatches.length > 0 && codes.length < 8 && (
            <div className="private-picker-results">
              {pickerMatches.map(item => (
                <button key={item.code} type="button" className="private-picker-item" onClick={() => addCode(item.code)}>
                  <Plus size={13} strokeWidth={1.75} />
                  <span>{item.name}</span>
                  <small>{frequencyLabels[item.frequency]} · {item.recordType === "raw" ? "原始" : "派生"}</small>
                </button>
              ))}
            </div>
          )}
        </div>

        {result && !loading && (
          <div className="private-detail-actions">
            {result.align !== "raw_overlay" && (
              <button type="button" className="data-link" onClick={() => onSendModel(result)}>
                <Activity size={15} strokeWidth={1.65} />将当前对齐数据送入计量分析
              </button>
            )}
            <button type="button" className="data-link" disabled={exporting} onClick={() => void download(
              { codes, ...applied, align }, `private_compare_${align}.csv`,
            )}>
              <Download size={15} strokeWidth={1.65} />{exporting ? "导出中…" : normalize ? "导出原值对比 CSV" : "导出对比 CSV"}
            </button>
          </div>
        )}
      </section>

      {loading && <p className="meta" role="status">正在服务端对齐并计算对比序列…</p>}
      {error && <p className="data-error" role="alert"><TriangleAlert size={15} strokeWidth={1.65} />{error}</p>}

      {result && !loading && (
        <>
          {result.warnings.length > 0 && (
            <aside className="wb-callout-warn" role="note">
              <div className="wb-callout-head">
                <TriangleAlert size={15} strokeWidth={1.65} />
                <strong>混频与口径提醒</strong>
              </div>
              {result.warnings.map(warning => <p key={warning}>{warning}</p>)}
            </aside>
          )}

          {result.align === "raw_overlay" ? (
            <div className="private-overlay-grid">
              {result.series.map((item, idx) => (
                <section key={item.meta.code} className="data-panel">
                  <div className="data-heading">
                    <div>
                      <h3>{item.meta.name}</h3>
                      <p className="meta">{item.meta.code} · {frequencyLabels[item.meta.frequency]} · {item.observations.length} 期</p>
                    </div>
                    <button type="button" className="data-link" onClick={() => onSendModel(result, item.meta.code)}>
                      <Activity size={14} strokeWidth={1.65} />单列送入计量
                    </button>
                  </div>
                  <div className="private-overlay-chart">
                    <EChartsClient label={`${item.meta.name}独立轴走势`} option={buildOverlayOption(item, idx, result.normalized)} />
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <section className="data-panel">
              {mainOption && (
                <div className="series-plot">
                  <EChartsClient label="私人多指标对比图" option={mainOption} />
                </div>
              )}
              <div className="wb-table-head">
                <h3>对齐数据表（最新 36 期预览，共 {result.rows.length} 期）</h3>
                <span className="wb-scroll-hint">← 左右滑动或方向键查看全部列 →</span>
              </div>
              <div className="wb-table" role="region" tabIndex={0} aria-label="多指标对齐明细表">
                <table className="tabular-nums">
                  <thead>
                    <tr>
                      <th scope="col">观察期</th>
                      {result.series.map(item => (
                        <th scope="col" key={item.meta.code}>
                          {item.meta.name}{result.normalized ? " (100)" : item.meta.unit ? ` (${item.meta.unit})` : ""}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {[...result.rows].reverse().slice(0, 36).map(row => (
                      <tr key={row.period}>
                        <th scope="row">{row.period}</th>
                        {result.series.map(item => (
                          <td key={item.meta.code}>{formatPrivateNumber(row.values[item.meta.code])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
