"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Activity, CalendarDays, ChevronLeft, ChevronRight, Download, GitCompare, Info, TriangleAlert, X,
} from "lucide-react";
import type { EChartsOption } from "echarts";
import { EChartsClient, ink } from "@/components/charts/EChartsClient";
import { PrivateApiError, fetchPrivateSeries } from "@/lib/private/client";
import type { PrivateCutoffMode, PrivateSeriesDetail } from "@/lib/private/types";
import {
  chartSlots, cutoffModeLabels, formatPercentile, formatPrivateNumber, frequencyLabels, validatePrivateDateRange,
} from "./format";
import { usePrivateDownload } from "./usePrivateDownload";

function buildDetailChartOption(detail: PrivateSeriesDetail): EChartsOption {
  const { meta, observations } = detail;
  const slots = chartSlots(observations);
  const dates = slots.map(item => item?.period ?? "缺期断开");
  const values = slots.map(item => item?.value ?? null);
  const unit = meta.unit || "";
  return {
    title: {
      subtext: `私人研究 · ${meta.recordType === "raw" ? "原始观测" : "派生计算"} · 事后分析`,
      right: 12,
      top: 0,
      subtextStyle: { color: ink.muted, fontSize: 11 },
    },
    grid: { top: 38, left: 54, right: 24, bottom: 58 },
    tooltip: {
      trigger: "axis",
      confine: true,
      backgroundColor: ink.paper,
      borderColor: ink.grid,
      textStyle: { fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 12, color: ink.text },
      valueFormatter: value =>
        typeof value === "number" && Number.isFinite(value)
          ? `${formatPrivateNumber(value, 6)}${unit ? " " + unit : ""}`
          : "—",
    },
    xAxis: {
      type: "category",
      data: dates,
      boundaryGap: dates.length <= 1,
      axisLine: { onZero: false },
      axisTick: { show: false },
      axisLabel: { showMinLabel: true, showMaxLabel: true, hideOverlap: true, fontSize: 11 },
    },
    yAxis: {
      type: "value",
      scale: true,
      name: unit || "原值",
      nameGap: 12,
      axisLabel: { fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 11 },
    },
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
    series: [
      {
        name: meta.name,
        type: "line",
        data: values,
        connectNulls: false,
        color: meta.recordType === "derived" ? ink.amber : ink.royal,
        lineStyle: { width: 2.2 },
        showSymbol: values.length <= 24,
        symbolSize: 5,
      },
    ],
  };
}

export function PrivateSeriesDetailPanel({
  code,
  onClose,
  onAddCompare,
  onSendModel,
  onAuthFailure,
  onActivity,
}: {
  code: string;
  onClose: () => void;
  onAddCompare: (code: string) => void;
  onSendModel: (
    detail: PrivateSeriesDetail,
    range?: { start?: string; end?: string; cutoffMode?: PrivateCutoffMode },
  ) => void;
  onAuthFailure: (message: string) => void;
  onActivity: () => void;
}) {
  const [detail, setDetail] = useState<PrivateSeriesDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [rangeError, setRangeError] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [cutoffMode, setCutoffMode] = useState<PrivateCutoffMode>("strict_obs_date");
  const [applied, setApplied] = useState<{ start?: string; end?: string }>({});
  const [page, setPage] = useState(0);
  const { exporting, download } = usePrivateDownload(detail, onActivity, onAuthFailure, setError);

  useEffect(() => {
    const controller = new AbortController();
    setDetail(null);
    setLoading(true);
    setError("");
    fetchPrivateSeries(
      code,
      {
        start: applied.start,
        end: applied.end,
        ...(cutoffMode !== "strict_obs_date" ? { cutoffMode } : {}),
      },
      controller.signal,
    )
      .then(data => {
        if (controller.signal.aborted) return;
        setDetail(data);
        setPage(0);
        onActivity();
      })
      .catch(caught => {
        if (controller.signal.aborted) return;
        if (caught instanceof PrivateApiError && (caught.status === 401 || caught.status === 403)) {
          onAuthFailure(caught.message);
          return;
        }
        setError(caught instanceof Error ? caught.message : "无法加载指标明细。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [code, applied.start, applied.end, cutoffMode, onAuthFailure, onActivity]);

  const chartOption = useMemo(() => (detail ? buildDetailChartOption(detail) : null), [detail]);

  const pageSize = 15;
  const descRows = useMemo(() => (detail ? [...detail.observations].reverse() : []), [detail]);
  const totalPages = Math.max(1, Math.ceil(descRows.length / pageSize));

  return (
    <section className="private-detail-panel tabular-nums" aria-label="私人指标明细">
      <div className="private-detail-head">
        <div>
          <div className="private-badges">
            <span className="private-pill" data-kind={detail?.meta.recordType ?? "raw"}>
              {detail?.meta.recordType === "derived" ? "私人派生计算" : "私人原始指标"}
            </span>
            {detail && (
              <>
                <span className="private-pill">{frequencyLabels[detail.meta.frequency]}</span>
                <span className="private-pill">单位：{detail.meta.unit || "未标注"}</span>
                <span className="private-pill" data-tone="warn">事后研究（未验证实时可得性）</span>
              </>
            )}
          </div>
          <h2>{detail ? detail.meta.name : code}</h2>
          {detail && (
            <p className="meta">
              代码 <code>{detail.meta.code}</code> · 来源 {detail.meta.publisher || detail.meta.provider} ·
              覆盖 {detail.meta.firstPeriod} 至 {detail.meta.lastPeriod}（有效 {detail.meta.validCount} 期
              {detail.gaps.gapSlots > 0 ? `，日历空档 ${detail.gaps.gapSlots} 期` : "，无月季空档"}）
            </p>
          )}
        </div>
        <button type="button" className="icon-button" aria-label="关闭指标明细" onClick={onClose}>
          <X size={19} strokeWidth={1.75} />
        </button>
      </div>

      {loading && <p className="meta" role="status">正在从私人只读库加载历史观测…</p>}
      {error && <p className="data-error" role="alert"><TriangleAlert size={15} strokeWidth={1.65} />{error}</p>}
      {rangeError && <p className="data-error" role="alert"><TriangleAlert size={15} strokeWidth={1.65} />{rangeError}</p>}

      {!loading && (
        <div className="private-detail-toolbar">
          <form className="private-range-form" onSubmit={event => {
            event.preventDefault();
            const check = validatePrivateDateRange(start, end);
            if (!check.valid) {
              setRangeError(check.error);
              return;
            }
            setRangeError("");
            setApplied({ start: check.start, end: check.end });
          }}>
            <CalendarDays size={15} strokeWidth={1.65} />
            <input
              type="text"
              aria-label="起始观察期"
              placeholder="起始期如 2020-01"
              value={start}
              onChange={event => { setRangeError(""); setStart(event.target.value); }}
            />
            <span>至</span>
            <input
              type="text"
              aria-label="结束观察期"
              placeholder="结束期如 2026-12"
              value={end}
              onChange={event => { setRangeError(""); setEnd(event.target.value); }}
            />
            <button type="submit" className="data-link">筛选区间</button>
            {(applied.start || applied.end) && (
              <button type="button" className="data-link" onClick={() => {
                setRangeError("");
                setStart("");
                setEnd("");
                setApplied({});
              }}>全部区间</button>
            )}
          </form>
          <label className="private-align-field">
            <span>样本截止口径</span>
            <select
              aria-label="明细样本截止口径"
              value={cutoffMode}
              onChange={event => setCutoffMode(event.target.value as PrivateCutoffMode)}
            >
              {(Object.entries(cutoffModeLabels) as [PrivateCutoffMode, string][]).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </label>
          {detail && <div className="private-detail-actions">
            <button type="button" className="data-link" onClick={() => onAddCompare(detail.meta.code)}>
              <GitCompare size={15} strokeWidth={1.65} />加入对比
            </button>
            <button type="button" className="data-link" onClick={() => onSendModel(detail, { ...applied, cutoffMode })}>
              <Activity size={15} strokeWidth={1.65} />送入计量分析
            </button>
            <button
              type="button"
              className="data-link"
              disabled={exporting}
              title="仅限当前已登录本人会话导出 CSV"
              onClick={() => void download(
                {
                  codes: [detail.meta.code],
                  ...applied,
                  align: "exact",
                  ...(cutoffMode !== "strict_obs_date" ? { cutoffMode } : {}),
                },
                `private_${detail.meta.code}.csv`,
              )}
            >
              <Download size={15} strokeWidth={1.65} />{exporting ? "导出中…" : "导出私人 CSV"}
            </button>
          </div>}
        </div>
      )}

      {detail && !loading && (
        <>
          <dl className="private-stat-grid">
            <div>
              <dt>最新值</dt>
              <dd><strong>{formatPrivateNumber(detail.stats.latest)}</strong> <small>{detail.meta.unit}</small></dd>
              <dd className="meta">历史分位 {formatPercentile(detail.stats.latestPercentile)}</dd>
            </div>
            <div>
              <dt>上期有效值</dt>
              <dd><strong>{formatPrivateNumber(detail.stats.prev)}</strong> <small>{detail.meta.unit}</small></dd>
              <dd className="meta">区间有效 {detail.stats.validCount} / {detail.stats.count} 期</dd>
            </div>
            <div>
              <dt>均值 / 标准差</dt>
              <dd><strong>{formatPrivateNumber(detail.stats.mean)}</strong></dd>
              <dd className="meta">标准差 {formatPrivateNumber(detail.stats.stdDev)} · 中位 {formatPrivateNumber(detail.stats.median)}</dd>
            </div>
            <div>
              <dt>极值区间</dt>
              <dd><strong>{formatPrivateNumber(detail.stats.min)}</strong> ~ <strong>{formatPrivateNumber(detail.stats.max)}</strong></dd>
              <dd className="meta">P25 {formatPrivateNumber(detail.stats.p25)} / P75 {formatPrivateNumber(detail.stats.p75)}</dd>
            </div>
          </dl>

          {chartOption && (
            <div className="private-detail-chart">
              <EChartsClient label={`${detail.meta.name}历史走势`} option={chartOption} />
            </div>
          )}

          {(detail.meta.caveats.length > 0 || detail.meta.notes || detail.gaps.gapSlots > 0 || (detail.warnings?.length ?? 0) > 0 || detail.snapshot) && (
            <aside className="private-caveat-box">
              <Info size={15} strokeWidth={1.65} />
              <div>
                <p>
                  <strong>截断与快照口径：</strong>
                  {cutoffModeLabels[detail.cutoffMode ?? cutoffMode]}
                  {detail.cutoffMeta && detail.cutoffMeta.excludedByCutoffCount > 0
                    ? `（已按截止边界排除 ${detail.cutoffMeta.excludedByCutoffCount} 条${detail.cutoffMeta.excludedUnknownObsDateCount > 0 ? `，含 ${detail.cutoffMeta.excludedUnknownObsDateCount} 条观察日未知保守排除` : ""}）`
                    : ""}
                  {detail.snapshot ? ` · 快照 ${detail.snapshot.snapshotId.slice(0, 28)}` : ""}
                  {" · point_in_time_ready = 0"}
                </p>
                {detail.warnings?.map(item => <p key={item}>{item}</p>)}
                {detail.meta.notes && <p><strong>指标备注：</strong>{detail.meta.notes}</p>}
                {detail.meta.caveats.map(item => <p key={item}>{item}</p>)}
                {detail.gaps.gapSlots > 0 && (
                  <p>
                    <strong>日历空档：</strong>首末之间存在 {detail.gaps.gapSlots} 个月/季空档
                    {detail.gaps.missingPeriods.length > 0
                      ? `（如 ${detail.gaps.missingPeriods.slice(0, 6).join("、")}）`
                      : ""}，图表已断开且不自动插值。
                  </p>
                )}
              </div>
            </aside>
          )}

          {detail.observations.some(row => !row.publishDate) && (
            <p className="lab-note">部分观测缺少发布日期，表中以“—”标示。观察期不能代替发布日期。</p>
          )}
          <div className="wb-table-head">
            <h3>逐期观测明细（倒序，按观察期）</h3>
            <span className="wb-scroll-hint">← 左右滑动或方向键查看全部列 →</span>
          </div>
          <div className="wb-table" role="region" tabIndex={0} aria-label={`${detail.meta.name}逐期观测明细`}>
            <table className="tabular-nums">
              <thead>
                <tr>
                  <th scope="col">观察期</th>
                  <th scope="col">原始日期</th>
                  <th scope="col">数值（{detail.meta.unit || "原值"}）</th>
                  <th scope="col">候选发布日期（仅供参考）</th>
                  <th scope="col">质量标记</th>
                </tr>
              </thead>
              <tbody>
                {descRows.slice(page * pageSize, (page + 1) * pageSize).map(row => (
                  <tr key={`${row.period}-${row.obsDate ?? ""}`}>
                    <th scope="row">{row.period}</th>
                    <td>{row.obsDate ?? "—"}</td>
                    <td>{formatPrivateNumber(row.value, 6)}</td>
                    <td>{row.publishDate ?? "—"}</td>
                    <td>{row.flags || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="data-paging">
            <span>共 {descRows.length} 条记录</span>
            <button type="button" disabled={page <= 0} onClick={() => setPage(p => Math.max(0, p - 1))}>
              <ChevronLeft size={14} strokeWidth={1.65} />上一页
            </button>
            <span>{page + 1} / {totalPages}</span>
            <button type="button" disabled={page + 1 >= totalPages} onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}>
              下一页<ChevronRight size={14} strokeWidth={1.65} />
            </button>
          </div>
        </>
      )}
    </section>
  );
}
