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
  PrivateAlignment, PrivateBaseMode, PrivateComparisonResult, PrivateCutoffMode, PrivateEomMode,
  PrivateSeriesMeta, PrivateTransformMode,
} from "@/lib/private/types";
import type { PrivateWorkbenchOrigin } from "@/lib/private/workbenchAdapter";
import {
  alignmentLabels, chartSlots, cutoffModeLabels, formatPrivateNumber, frequencyLabels, transformLabels,
  isPrivatePeriod, validatePrivateDateRange,
} from "./format";
import { usePrivateDownload } from "./usePrivateDownload";

export type PrivateCompareState = {
  codes: string[];
  align: PrivateAlignment;
  cutoffMode: PrivateCutoffMode;
  transform: PrivateTransformMode;
  baseMode: PrivateBaseMode;
  basePeriod: string;
  eomMode: PrivateEomMode;
  excludeIncompleteMonth: boolean;
  draftStart: string;
  draftEnd: string;
  appliedStart?: string;
  appliedEnd?: string;
};

function buildComparisonOption(result: PrivateComparisonResult): EChartsOption {
  const slots = chartSlots(result.rows);
  const dates = slots.map(row => row?.period ?? "缺期断开");
  const effTransform: PrivateTransformMode = result.transform ?? (result.normalized ? "index100" : "raw");
  const units = [...new Set(result.series.map(item =>
    result.columnMeta?.[item.meta.code]?.displayUnit || item.meta.unit || "未标注",
  ))];
  const dualAxis = effTransform !== "index100" && units.length === 2;
  const subLabel = effTransform === "index100"
    ? "基期 = 100（比值指数）"
    : effTransform === "delta"
      ? "较基期变化（保留原单位）"
      : "原值";

  return {
    title: {
      subtext: `私人多指标对比 · ${subLabel} · 事后分析`,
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
      : [{
        type: "value",
        scale: true,
        name: effTransform === "index100" ? "基期 = 100" : (units.length > 1 ? "各列原单位" : units[0]),
        axisLabel: { fontSize: 11 },
      }],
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
    series: result.series.map((item, idx) => {
      const colUnit = result.columnMeta?.[item.meta.code]?.displayUnit || item.meta.unit || "未标注";
      return {
        name: item.meta.name,
        type: "line",
        connectNulls: false,
        color: seriesColor(idx),
        yAxisIndex: dualAxis && colUnit === units[1] ? 1 : 0,
        lineStyle: { width: 2.1 },
        showSymbol: dates.length <= 24,
        symbolSize: 5,
        data: slots.map(row => row?.values[item.meta.code] ?? null),
      };
    }),
  };
}

function buildOverlayOption(
  item: PrivateComparisonResult["series"][number],
  idx: number,
  transform: PrivateTransformMode,
): EChartsOption {
  const slots = chartSlots(item.observations);
  const unitTag = transform === "index100" ? "基期 = 100" : transform === "delta" ? "较基期变化" : (item.meta.unit || "原值");
  return {
    title: {
      subtext: `${frequencyLabels[item.meta.frequency]} · ${unitTag} · 独立时间轴`,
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
  state,
  onChangeState,
  onSendModel,
  onAuthFailure,
  onActivity,
}: {
  state: PrivateCompareState;
  onChangeState: (next: PrivateCompareState | ((prev: PrivateCompareState) => PrivateCompareState)) => void;
  onSendModel: (
    comparison: PrivateComparisonResult,
    overlayCode?: string,
    context?: Partial<Pick<
      PrivateWorkbenchOrigin,
      "cutoffMode" | "start" | "end" | "baseMode" | "basePeriod" | "eomMode" | "excludeIncompleteMonth"
    >>,
  ) => void;
  onAuthFailure: (message: string) => void;
  onActivity: () => void;
}) {
  const {
    codes, align, cutoffMode, transform, baseMode, basePeriod, eomMode, excludeIncompleteMonth,
    draftStart, draftEnd, appliedStart, appliedEnd,
  } = state;

  const [catalog, setCatalog] = useState<PrivateSeriesMeta[]>([]);
  const [pickerSearch, setPickerSearch] = useState("");
  const [basePeriodDraft, setBasePeriodDraft] = useState(basePeriod);
  const [baseError, setBaseError] = useState("");
  const [rangeError, setRangeError] = useState("");
  const [result, setResult] = useState<PrivateComparisonResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const { exporting, download } = usePrivateDownload(result, onActivity, onAuthFailure, setError);

  useEffect(() => {
    setBasePeriodDraft(basePeriod);
  }, [basePeriod]);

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
    if (!codes.length || (transform !== "raw" && baseMode === "custom" && !basePeriod)) {
      setLoading(false);
      setError("");
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const req = {
      codes,
      start: appliedStart,
      end: appliedEnd,
      align,
      ...(cutoffMode !== "strict_obs_date" ? { cutoffMode } : {}),
      normalize: transform === "index100",
      ...(transform !== "raw" ? { transform, baseMode } : {}),
      ...(transform !== "raw" && baseMode === "custom" && basePeriod ? { basePeriod } : {}),
      ...(align === "monthly_eom" && eomMode !== "independent_eom" ? { eomMode } : {}),
      ...(align === "monthly_eom" && excludeIncompleteMonth ? { excludeIncompleteMonth: true } : {}),
    };
    comparePrivateSeries(req, controller.signal)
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
  }, [
    codes, align, cutoffMode, transform, baseMode, basePeriod, eomMode, excludeIncompleteMonth,
    appliedStart, appliedEnd, onAuthFailure, onActivity,
  ]);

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
    onChangeState(prev => ({ ...prev, codes: [...prev.codes, code] }));
    setPickerSearch("");
  }

  function removeCode(code: string) {
    onChangeState(prev => ({ ...prev, codes: prev.codes.filter(c => c !== code) }));
  }

  const labelByCode = useMemo(() => new Map(catalog.map(item => [item.code, item])), [catalog]);

  const effTransform: PrivateTransformMode = result?.transform ?? transform;
  const colMetaEntries = useMemo(() => {
    if (!result?.columnMeta) return [];
    return result.series
      .map(item => ({ item, meta: result.columnMeta?.[item.meta.code] }))
      .filter((entry): entry is { item: PrivateComparisonResult["series"][number]; meta: NonNullable<typeof entry.meta> } => Boolean(entry.meta));
  }, [result]);

  const zeroBaseEntries = colMetaEntries.filter(e => e.meta.status === "zero_base");
  const negBaseEntries = colMetaEntries.filter(e => e.meta.status === "negative_base");
  const hasObsDates = Boolean(
    result?.rows.some(row => row.obsDates && Object.values(row.obsDates).some(Boolean)),
  );
  const partialRows = useMemo(() => result?.rows.filter(r => r.partial) ?? [], [result]);
  const mismatchRows = useMemo(() => result?.rows.filter(r => r.dateMismatch) ?? [], [result]);

  const sendContext = {
    cutoffMode,
    start: appliedStart,
    end: appliedEnd,
    baseMode: transform === "raw" ? undefined : baseMode,
    basePeriod: transform !== "raw" && baseMode === "custom" ? basePeriod || undefined : undefined,
    eomMode,
    excludeIncompleteMonth,
  };

  return (
    <div className="private-stack tabular-nums">
      <section className="data-panel">
        <div className="data-heading">
          <div>
            <h2>多指标历史对比（1–8 项）</h2>
            <p className="meta">支持跨原始与派生序列对比，日/周/月/季混频必须显式选择对齐规则，绝不静默插值。</p>
          </div>
          <div className="data-switch" role="group" aria-label="对比显示模式">
            <button type="button" aria-pressed={transform === "raw"}
              onClick={() => onChangeState(prev => ({ ...prev, transform: "raw" }))}>原值</button>
            <button type="button" aria-pressed={transform === "delta"}
              onClick={() => onChangeState(prev => ({ ...prev, transform: "delta" }))}>较基期变化</button>
            <button type="button" aria-pressed={transform === "index100"}
              onClick={() => onChangeState(prev => ({ ...prev, transform: "index100" }))}>基期 = 100</button>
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
              onChange={event => onChangeState(prev => ({ ...prev, align: event.target.value as PrivateAlignment }))}
            >
              {(Object.entries(alignmentLabels) as [PrivateAlignment, string][]).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </label>

          <label className="private-align-field">
            <span>样本截止口径</span>
            <select
              aria-label="对比样本截止口径"
              value={cutoffMode}
              onChange={event => onChangeState(prev => ({ ...prev, cutoffMode: event.target.value as PrivateCutoffMode }))}
            >
              {(Object.entries(cutoffModeLabels) as [PrivateCutoffMode, string][]).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </label>

          {align === "monthly_eom" && (
            <label className="private-align-field">
              <span>跨市场月末取样口径</span>
              <select
                aria-label="跨市场月末取样口径"
                value={eomMode}
                onChange={event => onChangeState(prev => ({ ...prev, eomMode: event.target.value as PrivateEomMode }))}
              >
                <option value="independent_eom">各自末值（标注各列实际日期）</option>
                <option value="last_common_date">最后共同日（跨市场同日对齐）</option>
              </select>
            </label>
          )}

          {transform !== "raw" && (
            <label className="private-align-field">
              <span>基准期规则</span>
              <select
                aria-label="基准期规则"
                value={baseMode}
                onChange={event => onChangeState(prev => ({ ...prev, baseMode: event.target.value as PrivateBaseMode }))}
              >
                <option value="first_valid">逐列首个有效观测期</option>
                <option value="common_first">跨列共同有效基期</option>
                <option value="custom">自定义指定基准期</option>
              </select>
            </label>
          )}

          {transform !== "raw" && baseMode === "custom" && (
            <form className="private-range-form" onSubmit={event => {
              event.preventDefault();
              if (!isPrivatePeriod(basePeriodDraft.trim())) {
                setBaseError("请指定有效基准期，格式为 YYYY、YYYY-MM、YYYY-Q1 或 YYYY-MM-DD。");
                return;
              }
              setBaseError("");
              onChangeState(prev => ({ ...prev, basePeriod: basePeriodDraft.trim() }));
            }}>
              <input
                type="text"
                aria-label="指定基准期"
                placeholder="基准期如 2024-05"
                value={basePeriodDraft}
                onChange={e => { setBaseError(""); setBasePeriodDraft(e.target.value); }}
              />
              <button type="submit" className="data-link">设基准</button>
              {baseError && <span role="alert">{baseError}</span>}
            </form>
          )}

          <form className="private-range-form" onSubmit={event => {
            event.preventDefault();
            const check = validatePrivateDateRange(draftStart, draftEnd);
            if (!check.valid) {
              setRangeError(check.error);
              return;
            }
            setRangeError("");
            onChangeState(prev => ({ ...prev, appliedStart: check.start, appliedEnd: check.end }));
          }}>
            <CalendarDays size={15} strokeWidth={1.65} />
            <input type="text" aria-label="对比起始期" placeholder="起始期如 2020-01" value={draftStart}
              onChange={e => {
                setRangeError("");
                onChangeState(prev => ({ ...prev, draftStart: e.target.value }));
              }} />
            <span>至</span>
            <input type="text" aria-label="对比结束期" placeholder="结束期如 2026-12" value={draftEnd}
              onChange={e => {
                setRangeError("");
                onChangeState(prev => ({ ...prev, draftEnd: e.target.value }));
              }} />
            <button type="submit" className="data-link">应用区间</button>
            {(appliedStart || appliedEnd) && (
              <button type="button" className="data-link" onClick={() => {
                setRangeError("");
                onChangeState(prev => ({
                  ...prev, draftStart: "", draftEnd: "", appliedStart: undefined, appliedEnd: undefined,
                }));
              }}>清空区间</button>
            )}
          </form>

          {align === "monthly_eom" && (
            <label className="private-inline-check">
              <input
                type="checkbox"
                checked={excludeIncompleteMonth}
                onChange={e => onChangeState(prev => ({ ...prev, excludeIncompleteMonth: e.target.checked }))}
              />
              <span>排除未完整月</span>
            </label>
          )}
        </div>

        {rangeError && (
          <p className="data-error" role="alert"><TriangleAlert size={15} strokeWidth={1.65} />{rangeError}</p>
        )}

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
              <button type="button" className="data-link" onClick={() => onSendModel(result, undefined, sendContext)}>
                <Activity size={15} strokeWidth={1.65} />将当前对齐数据送入计量分析
              </button>
            )}
            <button
              type="button"
              className="data-link"
              disabled={exporting}
              title="仅限当前已登录本人会话导出原始对比 CSV（含逐列观察日与口径元数据），不对外公开"
              onClick={() => void download(
                {
                  codes,
                  start: appliedStart,
                  end: appliedEnd,
                  align,
                  ...(cutoffMode !== "strict_obs_date" ? { cutoffMode } : {}),
                  eomMode: align === "monthly_eom" ? eomMode : undefined,
                  excludeIncompleteMonth: align === "monthly_eom" ? excludeIncompleteMonth : undefined,
                },
                `private_compare_${align}.csv`,
              )}
            >
              <Download size={15} strokeWidth={1.65} />
              {exporting ? "导出中…" : transform !== "raw" ? "导出原值对比 CSV" : "导出对比 CSV"}
            </button>
            {transform !== "raw" && (
              <button
                type="button"
                className="data-link"
                disabled={exporting}
                title="导出当前变换结果 CSV（含逐列基准期、单位及观察日元数据），不影响默认原值导出"
                onClick={() => void download(
                  {
                    codes,
                    start: appliedStart,
                    end: appliedEnd,
                    align,
                    ...(cutoffMode !== "strict_obs_date" ? { cutoffMode } : {}),
                    normalize: transform === "index100",
                    transform,
                    baseMode,
                    ...(baseMode === "custom" && basePeriod ? { basePeriod } : {}),
                    eomMode: align === "monthly_eom" ? eomMode : undefined,
                    excludeIncompleteMonth: align === "monthly_eom" ? excludeIncompleteMonth : undefined,
                  },
                  `private_compare_${align}_${transform}.csv`,
                )}
              >
                <Download size={15} strokeWidth={1.65} />
                {exporting ? "导出中…" : `导出当前变换 CSV（${transformLabels[transform]}）`}
              </button>
            )}
          </div>
        )}
      </section>

      {loading && <p className="meta" role="status">正在服务端对齐并计算对比序列…</p>}
      {error && <p className="data-error" role="alert"><TriangleAlert size={15} strokeWidth={1.65} />{error}</p>}

      {result && !loading && (
        <>
          {(zeroBaseEntries.length > 0 || negBaseEntries.length > 0) && (
            <aside className="wb-callout-warn" role="alert">
              <div className="wb-callout-head">
                <TriangleAlert size={15} strokeWidth={1.65} />
                <strong>{zeroBaseEntries.length > 0 ? "零基期不可作比值分母" : "负基期方向翻转提醒"}</strong>
              </div>
              {zeroBaseEntries.map(({ item, meta }) => (
                <p key={item.meta.code}>
                  <strong>{item.meta.name}</strong> 在基准期 {meta.requestedBasePeriod} 为 0，不能作为「基期 = 100」分母（已禁止静默更换基期）。
                  {meta.suggestedBasePeriod && ` 可显式改选 ${meta.suggestedBasePeriod} 或改用「较基期变化」。`}
                </p>
              ))}
              {negBaseEntries.map(({ item, meta }) => (
                <p key={item.meta.code}>
                  <strong>{item.meta.name}</strong> 基准期 {meta.basePeriod} 为负值（{formatPrivateNumber(meta.baseValue)}），
                  按比值换算为「基期 = 100」会翻转全部相邻变化方向。对利差与增速建议改用「较基期变化」（保留 {meta.originalUnit || "原单位"}）。
                </p>
              ))}
              <div className="private-detail-actions">
                <button
                  type="button"
                  className="data-link"
                  onClick={() => onChangeState(prev => ({ ...prev, transform: "delta" }))}
                >
                  切换为「较基期变化」（保留方向与原单位）
                </button>
                {zeroBaseEntries[0]?.meta.suggestedBasePeriod && (
                  <button
                    type="button"
                    className="data-link"
                    onClick={() => {
                      const nextBase = zeroBaseEntries[0].meta.suggestedBasePeriod!;
                      onChangeState(prev => ({ ...prev, baseMode: "custom", basePeriod: nextBase }));
                    }}
                  >
                    显式改选非零基期 {zeroBaseEntries[0].meta.suggestedBasePeriod}
                  </button>
                )}
              </div>
            </aside>
          )}

          {result.warnings.length > 0 && (
            <aside className="wb-callout-warn" role="note">
              <div className="wb-callout-head">
                <TriangleAlert size={15} strokeWidth={1.65} />
                <strong>混频与口径提醒</strong>
              </div>
              {result.warnings.map(warning => <p key={warning}>{warning}</p>)}
            </aside>
          )}

          {colMetaEntries.length > 0 && effTransform !== "raw" && (
            <section className="data-panel" aria-label="逐列变换与基准期说明">
              <div className="wb-table-head">
                <h3>逐列变换与基准期说明（{transformLabels[effTransform]}）</h3>
              </div>
              <div className="wb-table" role="region" tabIndex={0}>
                <table className="tabular-nums">
                  <thead>
                    <tr>
                      <th scope="col">指标</th>
                      <th scope="col">原始单位</th>
                      <th scope="col">展示口径</th>
                      <th scope="col">基准期</th>
                      <th scope="col">基期原值</th>
                      <th scope="col">状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {colMetaEntries.map(({ item, meta }) => (
                      <tr key={item.meta.code}>
                        <th scope="row">{item.meta.name}</th>
                        <td>{meta.originalUnit || "未标注"}</td>
                        <td>{meta.displayUnit || "—"}</td>
                        <td>{meta.basePeriod ?? (meta.requestedBasePeriod ? `${meta.requestedBasePeriod}（不可用）` : "—")}</td>
                        <td>{formatPrivateNumber(meta.baseValue)}</td>
                        <td>
                          {meta.status === "zero_base"
                            ? "零基期（未静默改期）"
                            : meta.status === "negative_base"
                              ? "负基期（方向已翻转）"
                              : meta.status === "missing_base"
                                ? "基期无观测"
                                : "正常"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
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
                    <button
                      type="button"
                      className="data-link"
                      onClick={() => onSendModel(result, item.meta.code, sendContext)}
                    >
                      <Activity size={14} strokeWidth={1.65} />单列送入计量
                    </button>
                  </div>
                  <div className="private-overlay-chart">
                    <EChartsClient label={`${item.meta.name}独立轴走势`} option={buildOverlayOption(item, idx, effTransform)} />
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
                <div>
                  <h3>
                    对齐数据表（最新 36 期预览，共 {result.rows.length} 期
                    {partialRows.length > 0 ? ` · 含 ${partialRows.length} 个未完整月` : ""}
                    {mismatchRows.length > 0 ? ` · ${mismatchRows.length} 个月各列观测日不同` : ""}）
                  </h3>
                  <p className="meta">
                    截止口径：{cutoffModeLabels[result.cutoffMode ?? cutoffMode]}
                    {result.cutoffMeta && result.cutoffMeta.excludedByCutoffCount > 0
                      ? `（已排除 ${result.cutoffMeta.excludedByCutoffCount} 条越界观测）`
                      : ""}
                    {result.snapshot ? ` · 快照 ${result.snapshot.snapshotId.slice(0, 28)}` : ""}
                    {" · point_in_time_ready = 0"}
                  </p>
                </div>
                <span className="wb-scroll-hint">← 左右滑动或方向键查看全部列 →</span>
              </div>
              <div className="wb-table" role="region" tabIndex={0} aria-label="多指标对齐明细表">
                <table className="tabular-nums">
                  <thead>
                    <tr>
                      <th scope="col">观察期</th>
                      {result.series.map(item => {
                        const unitText = result.columnMeta?.[item.meta.code]?.displayUnit
                          ?? (effTransform === "index100" ? "100" : item.meta.unit);
                        return (
                          <th scope="col" key={item.meta.code}>
                            {item.meta.name}{unitText ? ` (${unitText})` : ""}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {[...result.rows].reverse().slice(0, 36).map(row => (
                      <tr key={row.period}>
                        <th scope="row">
                          {row.period}
                          {row.partial && (
                            <small className="private-code-sub">
                              未完整月{row.asOf ? ` · 截至 ${row.asOf}` : ""}
                            </small>
                          )}
                        </th>
                        {result.series.map(item => {
                          const code = item.meta.code;
                          const obsDay = row.obsDates?.[code];
                          const showDate = Boolean(
                            hasObsDates && align === "monthly_eom" && obsDay && (row.dateMismatch || row.partial || obsDay.length === 10),
                          );
                          return (
                            <td key={code}>
                              {formatPrivateNumber(row.values[code])}
                              {showDate && row.values[code] !== null && (
                                <small className="private-code-sub">{obsDay}</small>
                              )}
                            </td>
                          );
                        })}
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
