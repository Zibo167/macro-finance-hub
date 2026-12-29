"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Info, TriangleAlert } from "lucide-react";
import type { EChartsOption } from "echarts";
import { EChartsClient, ink } from "@/components/charts/EChartsClient";
import { PrivateApiError, fetchPrivateTopic } from "@/lib/private/client";
import type { PrivateAlignment, PrivateBusinessCycle, PrivateTopicBundle } from "@/lib/private/types";
import { formatPercentile, formatPrivateNumber } from "./format";

function buildQuadrantOption(cycle: PrivateBusinessCycle): EChartsOption {
  const validPoints = cycle.trajectory.filter(
    point => point.growthMomentum !== null && point.inflationMomentum !== null,
  );
  const tail = validPoints.slice(-36);
  const coords = tail.map(point => ({
    name: point.period,
    value: [point.growthMomentum!, point.inflationMomentum!, point.quadrant ?? "—"],
  }));
  const latest = coords.at(-1);
  return {
    title: {
      subtext: "事后经济周期象限轨迹（近 36 个有效月） · 仅作历史复盘",
      right: 12,
      top: 0,
      subtextStyle: { color: ink.muted, fontSize: 11 },
    },
    grid: { top: 44, left: 56, right: 32, bottom: 48 },
    tooltip: {
      trigger: "item",
      confine: true,
      backgroundColor: ink.paper,
      borderColor: ink.grid,
      textStyle: { fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 12, color: ink.text },
      formatter: params => {
        const item = Array.isArray(params) ? params[0] : params;
        const val = (item.value as [number, number, string]) ?? [0, 0, "—"];
        return `${item.name}<br/>增长动量：${formatPrivateNumber(val[0], 3)}<br/>通胀动量：${formatPrivateNumber(val[1], 3)}<br/>象限：${val[2]}`;
      },
    },
    xAxis: {
      type: "value",
      name: "增长动量",
      nameLocation: "middle",
      nameGap: 28,
      splitLine: { lineStyle: { color: ink.grid, type: "dashed" } },
      axisLine: { lineStyle: { color: ink.muted } },
    },
    yAxis: {
      type: "value",
      name: "通胀动量",
      splitLine: { lineStyle: { color: ink.grid, type: "dashed" } },
      axisLine: { lineStyle: { color: ink.muted } },
    },
    series: [
      {
        name: "轨迹",
        type: "line",
        data: coords.map(c => [c.value[0], c.value[1]]),
        showSymbol: false,
        lineStyle: { width: 1.5, color: ink.royal, opacity: 0.45 },
        silent: true,
      },
      {
        name: "周期点",
        type: "scatter",
        data: coords,
        symbolSize: 8,
        itemStyle: { color: ink.royal },
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: ink.amber, type: "dashed", width: 1.3 },
          data: [{ xAxis: 0 }, { yAxis: 0 }],
        },
      },
      ...(latest
        ? [{
          name: "最新一期",
          type: "scatter" as const,
          data: [latest],
          symbolSize: 13,
          itemStyle: { color: ink.red, borderColor: ink.paper, borderWidth: 2 },
          label: { show: true, position: "top" as const, formatter: latest.name, fontSize: 11, color: ink.red },
        }]
        : []),
    ],
  };
}

export function PrivateCyclePanel({
  onSelectSeries,
  onLaunchComparison,
  onAuthFailure,
  onActivity,
}: {
  onSelectSeries: (code: string) => void;
  onLaunchComparison: (codes: string[], align: PrivateAlignment) => void;
  onAuthFailure: (message: string) => void;
  onActivity: () => void;
}) {
  const [bundle, setBundle] = useState<PrivateTopicBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetchPrivateTopic("business_cycle", controller.signal)
      .then(data => {
        if (controller.signal.aborted) return;
        setBundle(data);
        onActivity();
      })
      .catch(caught => {
        if (controller.signal.aborted) return;
        if (caught instanceof PrivateApiError && (caught.status === 401 || caught.status === 403)) {
          onAuthFailure(caught.message);
          return;
        }
        setError(caught instanceof Error ? caught.message : "无法读取经济周期分析数据。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [onAuthFailure, onActivity]);

  const cycle = bundle?.cycle ?? null;
  const quadrantOption = useMemo(() => (cycle ? buildQuadrantOption(cycle) : null), [cycle]);
  const recentRows = useMemo(() => (cycle ? [...cycle.trajectory].reverse().slice(0, 24) : []), [cycle]);
  const latestPoint = recentRows[0] ?? null;

  return (
    <div className="private-stack tabular-nums">
      <section className="data-panel">
        <div className="data-heading">
          <div>
            <p className="eyebrow">Business Cycle · Ex-Post Only</p>
            <h2>经济周期分析</h2>
            <p className="meta">结合增长动量、通胀动量、PMI 订单与库存差、社融与期限利差回看事后宏观周期轨迹。</p>
          </div>
          {latestPoint && (
            <div className="private-badges">
              <span className="private-pill" data-kind="derived">最近象限：{latestPoint.quadrant ?? "待判定"}</span>
              <span className="private-pill">{latestPoint.period}</span>
            </div>
          )}
        </div>

        <aside className="private-caveat-box">
          <Info size={15} strokeWidth={1.65} />
          <div>
            <p><strong>事后复盘声明：</strong><code>point_in_time_ready = 0</code>，存在历史修订与发布滞后，象限划分仅用于事后样本分析，不得视作实时历史可见信号或直接用于实时择时。</p>
            {cycle && <p><strong>计算方法：</strong>{cycle.method}</p>}
            {bundle?.caveats.map(note => <p key={note}>{note}</p>)}
          </div>
        </aside>

        {loading && <p className="meta" role="status">正在加载经济周期轨迹与同步指标…</p>}
        {error && <p className="data-error" role="alert"><TriangleAlert size={15} strokeWidth={1.65} />{error}</p>}

        {bundle && !loading && (
          <>
            {bundle.cards.length > 0 && (
              <div className="private-card-grid">
                {bundle.cards.map(card => (
                  <button key={card.code} type="button" className="private-metric-card"
                    onClick={() => onSelectSeries(card.code)}>
                    <span className="private-card-name">{card.name}</span>
                    <strong>
                      {formatPrivateNumber(card.value)}
                      {card.unit ? <small> {card.unit}</small> : null}
                    </strong>
                    <span className="meta">{card.period ?? "—"} · {formatPercentile(card.latestPercentile)}</span>
                  </button>
                ))}
              </div>
            )}

            {bundle.recommended.length > 0 && (
              <div className="private-rec-bar">
                <span className="meta">一键周期对照：</span>
                <div className="private-rec-list">
                  {bundle.recommended.map(item => (
                    <button key={item.label} type="button" className="private-rec-btn"
                      onClick={() => onLaunchComparison([...item.codes], item.align)}>
                      <span>{item.label}</span>
                      <ArrowRight size={13} strokeWidth={1.65} />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {cycle && !loading && (
        <>
          {quadrantOption && (
            <section className="data-panel">
              <h2>增长—通胀动量象限轨迹</h2>
              <div className="series-plot">
                <EChartsClient label="经济增长与通胀动量象限轨迹图" option={quadrantOption} />
              </div>
              <p className="lab-note">右上象限对应增长与通胀同步上行，右下对应复苏改善，左上对应滞胀压力，左下对应增长与通胀同步走弱；仅描述事后月度变化。</p>
            </section>
          )}

          <section className="data-panel">
            <div className="wb-table-head">
              <h2>近 24 期周期状态与同步信号</h2>
              <span className="wb-scroll-hint">← 左右滑动或方向键查看全部列 →</span>
            </div>
            <div className="wb-table" role="region" tabIndex={0} aria-label="经济周期轨迹表">
              <table className="tabular-nums">
                <thead>
                  <tr>
                    <th scope="col">观察月</th>
                    <th scope="col">事后象限</th>
                    <th scope="col">增长动量</th>
                    <th scope="col">通胀水平</th>
                    <th scope="col">通胀动量</th>
                    <th scope="col">新订单−库存</th>
                    <th scope="col">社融信号</th>
                    <th scope="col">期限利差</th>
                  </tr>
                </thead>
                <tbody>
                  {recentRows.map(row => (
                    <tr key={row.period}>
                      <th scope="row">{row.period}</th>
                      <td>{row.quadrant ?? "—"}</td>
                      <td>{formatPrivateNumber(row.growthMomentum, 3)}</td>
                      <td>{formatPrivateNumber(row.inflation, 3)}</td>
                      <td>{formatPrivateNumber(row.inflationMomentum, 3)}</td>
                      <td>{formatPrivateNumber(row.ordersSpread, 3)}</td>
                      <td>{formatPrivateNumber(row.credit, 2)}</td>
                      <td>{formatPrivateNumber(row.termSpread, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
