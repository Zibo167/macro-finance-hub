"use client";

import { useEffect, useState } from "react";
import { Activity, ArrowRight, GitCompare, Info, TriangleAlert } from "lucide-react";
import { PrivateApiError, fetchPrivateTopic } from "@/lib/private/client";
import { privateTopics } from "@/lib/private/topics";
import type { PrivateAlignment, PrivateSeriesMeta, PrivateTopicBundle, PrivateTopicId } from "@/lib/private/types";
import { alignmentLabels, formatPercentile, formatPrivateNumber, frequencyLabels } from "./format";

function TopicSeriesTable({
  title,
  items,
  onSelectSeries,
  onAddCompare,
  onQuickModel,
}: {
  title: string;
  items: PrivateSeriesMeta[];
  onSelectSeries: (code: string) => void;
  onAddCompare: (code: string) => void;
  onQuickModel: (code: string) => void;
}) {
  if (!items.length) return null;
  return (
    <section className="data-panel">
      <div className="wb-table-head">
        <h2>{title}（{items.length} 项）</h2>
        <span className="wb-scroll-hint">← 左右滑动或方向键查看全部列 →</span>
      </div>
      <div className="wb-table" role="region" tabIndex={0} aria-label={title}>
        <table className="tabular-nums">
          <thead>
            <tr>
              <th scope="col">指标</th>
              <th scope="col">频率</th>
              <th scope="col">单位</th>
              <th scope="col">覆盖区间</th>
              <th scope="col">有效观测</th>
              <th scope="col">月季空档</th>
              <th scope="col">来源机构</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map(item => (
              <tr key={item.code}>
                <th scope="row">
                  <button type="button" className="private-link-btn" onClick={() => onSelectSeries(item.code)}>
                    {item.name}
                  </button>
                  <small className="private-code-sub">{item.code}</small>
                </th>
                <td>{frequencyLabels[item.frequency]}</td>
                <td>{item.unit || "未标注"}</td>
                <td>{item.firstPeriod} 至 {item.lastPeriod}</td>
                <td>{item.validCount}</td>
                <td data-warn={item.gapSlots > 0 || undefined}>{item.gapSlots}</td>
                <td>{item.publisher || item.provider}</td>
                <td>
                  <div className="private-row-actions">
                    <button type="button" className="private-mini-btn" onClick={() => onAddCompare(item.code)}>
                      <GitCompare size={13} strokeWidth={1.65} />对比
                    </button>
                    <button type="button" className="private-mini-btn" onClick={() => onQuickModel(item.code)}>
                      <Activity size={13} strokeWidth={1.65} />建模
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function PrivateTopicPanel({
  topicId,
  onSelectSeries,
  onAddCompare,
  onLaunchComparison,
  onQuickModel,
  onAuthFailure,
  onActivity,
}: {
  topicId: PrivateTopicId;
  onSelectSeries: (code: string) => void;
  onAddCompare: (code: string) => void;
  onLaunchComparison: (codes: string[], align: PrivateAlignment) => void;
  onQuickModel: (code: string) => void;
  onAuthFailure: (message: string) => void;
  onActivity: () => void;
}) {
  const [bundle, setBundle] = useState<PrivateTopicBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const topicMeta = privateTopics.find(t => t.id === topicId)!;

  useEffect(() => {
    const controller = new AbortController();
    setBundle(null);
    setLoading(true);
    setError("");
    fetchPrivateTopic(topicId, controller.signal)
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
        setError(caught instanceof Error ? caught.message : "无法读取专题数据。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [topicId, onAuthFailure, onActivity]);

  return (
    <div className="private-stack tabular-nums">
      <section className="data-panel">
        <div className="data-heading">
          <div>
            <p className="eyebrow">{topicMeta.group}</p>
            <h2>{topicMeta.title}</h2>
            <p className="meta">{topicMeta.description}</p>
          </div>
          {bundle && (
            <div className="private-badges">
              <span className="private-pill" data-kind="raw">原始 {bundle.raw.length} 项</span>
              <span className="private-pill" data-kind="derived">派生 {bundle.derived.length} 项</span>
            </div>
          )}
        </div>

        <aside className="private-caveat-box">
          <Info size={15} strokeWidth={1.65} />
          <div>
            <p><strong>口径与边界提醒：</strong>{topicMeta.caveat}</p>
            {bundle?.caveats.map(note => <p key={note}>{note}</p>)}
          </div>
        </aside>

        {loading && <p className="meta" role="status">正在加载专题最新快照与计算序列…</p>}
        {error && <p className="data-error" role="alert"><TriangleAlert size={15} strokeWidth={1.65} />{error}</p>}

        {bundle && !loading && (
          <>
            {bundle.sections.length > 0 ? (
              <div className="private-sections-list">
                {bundle.sections.map(section => (
                  <div key={section.key} className="private-topic-section">
                    <h3>{section.title}</h3>
                    <div className="private-card-grid">
                      {section.cards.map(card => (
                        <button
                          key={card.code}
                          type="button"
                          className="private-metric-card"
                          onClick={() => onSelectSeries(card.code)}
                        >
                          <span className="private-card-name">{card.name}</span>
                          <strong>
                            {formatPrivateNumber(card.value)}
                            {card.unit ? <small> {card.unit}</small> : null}
                          </strong>
                          <span className="meta">
                            {card.period ?? "无观测"} · {formatPercentile(card.latestPercentile)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : bundle.cards.length > 0 ? (
              <div className="private-card-grid">
                {bundle.cards.map(card => (
                  <button
                    key={card.code}
                    type="button"
                    className="private-metric-card"
                    onClick={() => onSelectSeries(card.code)}
                  >
                    <span className="private-card-name">{card.name}</span>
                    <strong>
                      {formatPrivateNumber(card.value)}
                      {card.unit ? <small> {card.unit}</small> : null}
                    </strong>
                    <span className="meta">
                      {card.period ?? "无观测"} · {formatPercentile(card.latestPercentile)}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}

            {bundle.recommended.length > 0 && (
              <div className="private-rec-bar">
                <span className="meta">一键专题对比：</span>
                <div className="private-rec-list">
                  {bundle.recommended.map(item => (
                    <button
                      key={item.label}
                      type="button"
                      className="private-rec-btn"
                      title={`${item.codes.join("、")}（${alignmentLabels[item.align]}）`}
                      onClick={() => onLaunchComparison([...item.codes], item.align)}
                    >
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

      {bundle && !loading && (
        <>
          <TopicSeriesTable
            title="本专题原始指标"
            items={bundle.raw}
            onSelectSeries={onSelectSeries}
            onAddCompare={onAddCompare}
            onQuickModel={onQuickModel}
          />
          <TopicSeriesTable
            title="本专题派生计算指标"
            items={bundle.derived}
            onSelectSeries={onSelectSeries}
            onAddCompare={onAddCompare}
            onQuickModel={onQuickModel}
          />
        </>
      )}
    </div>
  );
}
