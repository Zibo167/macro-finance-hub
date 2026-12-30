"use client";

import { useEffect, useMemo, useState } from "react";
import { Activity, CalendarDays, GitCompare, Search, TriangleAlert } from "lucide-react";
import { PrivateApiError, fetchPrivateCatalog, fetchPrivateOverview } from "@/lib/private/client";
import { privateTopics } from "@/lib/private/topics";
import type {
  PrivateFrequency, PrivateOverview, PrivateSeriesMeta, PrivateTopicId,
} from "@/lib/private/types";
import { formatPrivateNumber, frequencyLabels } from "./format";

export function PrivateOverviewPanel({
  onSelectSeries,
  onAddCompare,
  onQuickModel,
  onAuthFailure,
  onActivity,
}: {
  onSelectSeries: (code: string) => void;
  onAddCompare: (code: string) => void;
  onQuickModel: (code: string) => void;
  onAuthFailure: (message: string) => void;
  onActivity: () => void;
}) {
  const [selectedMonth, setSelectedMonth] = useState("");
  const [monthDraft, setMonthDraft] = useState("");
  const [monthInputError, setMonthInputError] = useState("");
  const [overview, setOverview] = useState<PrivateOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState("");

  const [catalog, setCatalog] = useState<PrivateSeriesMeta[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [recordKind, setRecordKind] = useState<"all" | "raw" | "derived">("all");
  const [freqFilter, setFreqFilter] = useState<"" | PrivateFrequency>("");
  const [topicFilter, setTopicFilter] = useState<"" | PrivateTopicId>("");
  const [searchText, setSearchText] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setOverviewLoading(true);
    setOverviewError("");
    fetchPrivateOverview(selectedMonth || undefined, controller.signal)
      .then(data => {
        if (controller.signal.aborted) return;
        if (data.month !== (selectedMonth || null) ||
            (selectedMonth && data.items.some(item => item.period !== selectedMonth))) {
          throw new PrivateApiError(502);
        }
        setOverview(data);
        onActivity();
      })
      .catch(caught => {
        if (controller.signal.aborted) return;
        if (caught instanceof PrivateApiError && (caught.status === 401 || caught.status === 403)) {
          onAuthFailure(caught.message);
          return;
        }
        setOverviewError(caught instanceof Error ? caught.message : "无法读取 16 项月度概览。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setOverviewLoading(false);
      });
    return () => controller.abort();
  }, [selectedMonth, onAuthFailure, onActivity]);

  useEffect(() => {
    const controller = new AbortController();
    setCatalogLoading(true);
    setCatalogError("");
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
          return;
        }
        setCatalogError(caught instanceof Error ? caught.message : "无法读取私人指标目录。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setCatalogLoading(false);
      });
    return () => controller.abort();
  }, [onAuthFailure, onActivity]);

  const rawCount = useMemo(() => catalog.filter(item => item.recordType === "raw").length, [catalog]);
  const derivedCount = useMemo(() => catalog.filter(item => item.recordType === "derived").length, [catalog]);

  const filteredCatalog = useMemo(() => {
    const q = searchText.trim().toLowerCase().replace(/\s+/g, "");
    return catalog.filter(item => {
      if (recordKind !== "all" && item.recordType !== recordKind) return false;
      if (freqFilter && item.frequency !== freqFilter) return false;
      if (topicFilter && !item.topics.includes(topicFilter)) return false;
      if (q) {
        const hay = `${item.code}${item.name}${item.publisher}${item.notes}`.toLowerCase().replace(/\s+/g, "");
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catalog, recordKind, freqFilter, topicFilter, searchText]);

  const latestAvailableMonth = overview?.availableMonths[0] ?? "";
  const yearAgoMonth = useMemo(() => {
    const anchor = selectedMonth || latestAvailableMonth;
    if (!/^\d{4}-\d{2}$/.test(anchor)) return "";
    const target = `${String(Number(anchor.slice(0, 4)) - 1).padStart(4, "0")}-${anchor.slice(5, 7)}`;
    return overview?.availableMonths.includes(target) ? target : "";
  }, [selectedMonth, latestAvailableMonth, overview]);
  const recentMonths = useMemo(() => (overview?.availableMonths ?? []).slice(0, 12), [overview]);

  function jumpToMonth(next: string) {
    setMonthInputError("");
    setSelectedMonth(next);
    setMonthDraft(next);
  }

  return (
    <div className="private-stack tabular-nums">
      <section className="data-panel">
        <div className="data-heading">
          <div>
            <h2>16 项核心月度概览</h2>
            <p className="meta">
              {selectedMonth
                ? `统一观察月 ${selectedMonth} 横向切片：前月严格取上一个日历月，缺项留空，不借用其他月份。`
                : "默认逐项展示各自最新观察月及上一个日历月值（不同指标最新月份可能不同）；横向比较请切换上方统一观察月。"}
            </p>
          </div>
          <div className="private-compare-controls">
            <label className="private-month-picker">
              <CalendarDays size={15} strokeWidth={1.65} />
              <span>观察月模式</span>
              <select
                aria-label="月度概览观察月选择"
                value={selectedMonth}
                onChange={event => jumpToMonth(event.target.value)}
              >
                <option value="">各自最新观察月（默认）</option>
                {(overview?.availableMonths ?? []).map(month => (
                  <option key={month} value={month}>统一月份 · {month}</option>
                ))}
              </select>
            </label>
            <form
              className="private-range-form"
              onSubmit={event => {
                event.preventDefault();
                const text = monthDraft.trim();
                if (!text) {
                  jumpToMonth("");
                  return;
                }
                if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(text) || text === "0001-01") {
                  setMonthInputError("请输入合法的 YYYY-MM 年月，例如 2025-12。");
                  return;
                }
                jumpToMonth(text);
              }}
            >
              <input
                type="text"
                aria-label="直接输入观察年月"
                placeholder="键入年月如 2025-12"
                value={monthDraft}
                onChange={e => { setMonthInputError(""); setMonthDraft(e.target.value); }}
              />
              <button type="submit" className="data-link">跳转</button>
            </form>
            <div className="private-row-actions" role="group" aria-label="观察月快捷切换">
              <button type="button" className="private-mini-btn" disabled={!selectedMonth} onClick={() => jumpToMonth("")}>
                返回最新期
              </button>
              {yearAgoMonth && (
                <button type="button" className="private-mini-btn" onClick={() => jumpToMonth(yearAgoMonth)}>
                  上年同期 ({yearAgoMonth})
                </button>
              )}
              {recentMonths.length > 1 && (
                <button
                  type="button"
                  className="private-mini-btn"
                  onClick={() => jumpToMonth(recentMonths[recentMonths.length - 1])}
                >
                  近一年起点 ({recentMonths[recentMonths.length - 1]})
                </button>
              )}
            </div>
          </div>
        </div>
        {monthInputError && (
          <p className="data-error" role="alert"><TriangleAlert size={15} strokeWidth={1.65} />{monthInputError}</p>
        )}

        {overviewError && (
          <p className="data-error" role="alert"><TriangleAlert size={15} strokeWidth={1.65} />{overviewError}</p>
        )}
        {overviewLoading && <p className="meta" role="status">正在加载 16 项核心月度概览…</p>}

        {overview && overview.month === (selectedMonth || null) && !overviewLoading && !overviewError && (
          <>
            <div className="wb-table-head">
              <span className="meta">共 {overview.items.length} 项核心月度指标 · 点击指标名查看历史图表与明细</span>
              <span className="wb-scroll-hint">← 左右滑动或方向键查看全部列 →</span>
            </div>
            <div className="wb-table" role="region" tabIndex={0} aria-label="16 项核心月度指标概览表">
              <table className="tabular-nums">
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">市场</th>
                    <th scope="col">核心指标</th>
                    <th scope="col">观察月</th>
                    <th scope="col">当月值</th>
                    <th scope="col">前一日历月</th>
                    <th scope="col">前月值</th>
                    <th scope="col">单位</th>
                    <th scope="col">研究操作</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.items.map(item => (
                    <tr key={item.code}>
                      <td>{String(item.position).padStart(2, "0")}</td>
                      <td><span className="private-market-tag">{item.market}</span></td>
                      <th scope="row">
                        <button type="button" className="private-link-btn" onClick={() => onSelectSeries(item.code)}>
                          {item.label}
                        </button>
                      </th>
                      <td>{item.period}</td>
                      <td className="private-val-cell">{formatPrivateNumber(item.value)}</td>
                      <td>{item.previousPeriod}</td>
                      <td>{formatPrivateNumber(item.previousCalendarMonth)}</td>
                      <td>{item.displayUnit || "—"}</td>
                      <td>
                        <div className="private-row-actions">
                          <button type="button" className="private-mini-btn" onClick={() => onAddCompare(item.code)}
                            title="加入多指标对比">
                            <GitCompare size={13} strokeWidth={1.65} />对比
                          </button>
                          <button type="button" className="private-mini-btn" onClick={() => onQuickModel(item.code)}
                            title="送入本地计量分析">
                            <Activity size={13} strokeWidth={1.65} />建模
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="lab-note">
              私人只读快照的 <code>point_in_time_ready = 0</code>，仅供事后分析。前一日历月缺失时显示“—”。累计同比不能相减推算单月同比。部分观测缺少发布日期，观察月不代表可得时间。
            </p>
          </>
        )}
      </section>

      <section className="data-panel">
        <div className="data-heading">
          <div>
            <h2>完整私人指标目录（原始与派生严格分列）</h2>
            <p className="meta">
              原始观测序列 {rawCount} 项 · 派生计算序列 {derivedCount} 项 · 合计 {catalog.length} 项
            </p>
          </div>
          <div className="data-switch" role="group" aria-label="指标记录类型筛选">
            <button type="button" aria-pressed={recordKind === "all"} onClick={() => setRecordKind("all")}>
              全部（{catalog.length}）
            </button>
            <button type="button" aria-pressed={recordKind === "raw"} onClick={() => setRecordKind("raw")}>
              原始指标（{rawCount}）
            </button>
            <button type="button" aria-pressed={recordKind === "derived"} onClick={() => setRecordKind("derived")}>
              派生指标（{derivedCount}）
            </button>
          </div>
        </div>

        <div className="private-filter-bar">
          <label className="private-search-field">
            <Search size={15} strokeWidth={1.65} />
            <input
              type="search"
              aria-label="检索私人指标名称或代码"
              placeholder="输入指标名称、代码或来源筛选…"
              value={searchText}
              onChange={event => setSearchText(event.target.value)}
            />
          </label>
          <select aria-label="按频率筛选" value={freqFilter}
            onChange={event => setFreqFilter(event.target.value as "" | PrivateFrequency)}>
            <option value="">全部频率</option>
            <option value="D">日频 (D)</option>
            <option value="W">周频 (W)</option>
            <option value="M">月频 (M)</option>
            <option value="Q">季频 (Q)</option>
          </select>
          <select aria-label="按专题筛选" value={topicFilter}
            onChange={event => setTopicFilter(event.target.value as "" | PrivateTopicId)}>
            <option value="">全部专题</option>
            {privateTopics.map(item => (
              <option key={item.id} value={item.id}>{item.title}</option>
            ))}
          </select>
        </div>

        {catalogError && (
          <p className="data-error" role="alert"><TriangleAlert size={15} strokeWidth={1.65} />{catalogError}</p>
        )}
        {catalogLoading && !catalog.length && <p className="meta" role="status">正在加载指标目录…</p>}

        {!catalogLoading && (
          <>
            <div className="wb-table-head">
              <span className="meta">匹配 {filteredCatalog.length} 项指标</span>
              <span className="wb-scroll-hint">← 左右滑动或方向键查看全部列 →</span>
            </div>
            <div className="wb-table" role="region" tabIndex={0} aria-label="私人指标目录表">
              <table className="tabular-nums">
                <thead>
                  <tr>
                    <th scope="col">指标名称</th>
                    <th scope="col">类型</th>
                    <th scope="col">频率</th>
                    <th scope="col">单位</th>
                    <th scope="col">实际覆盖</th>
                    <th scope="col">有效数</th>
                    <th scope="col">月季空档</th>
                    <th scope="col">发布机构</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCatalog.map(item => (
                    <tr key={item.code}>
                      <th scope="row">
                        <button type="button" className="private-link-btn" onClick={() => onSelectSeries(item.code)}>
                          {item.name}
                        </button>
                        <small className="private-code-sub">{item.code}</small>
                      </th>
                      <td>
                        <span className="private-pill" data-kind={item.recordType}>
                          {item.recordType === "raw" ? "原始" : "派生"}
                        </span>
                      </td>
                      <td>{frequencyLabels[item.frequency]}</td>
                      <td>
                        {item.unit
                          ? (/pmi|采购经理/i.test(`${item.code}${item.name}`) && item.unit === "%"
                            ? `${item.unit}（扩散指数）`
                            : item.unit)
                          : "未标注（源目录留空）"}
                      </td>
                      <td>{item.firstPeriod} 至 {item.lastPeriod}</td>
                      <td>{item.validCount}</td>
                      <td data-warn={item.gapSlots > 0 || undefined}>{item.gapSlots}</td>
                      <td>{item.publisher || item.provider}</td>
                      <td>
                        <div className="private-row-actions">
                          <button type="button" className="private-mini-btn" onClick={() => onAddCompare(item.code)}>
                            对比
                          </button>
                          <button type="button" className="private-mini-btn" onClick={() => onQuickModel(item.code)}>
                            建模
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredCatalog.length === 0 && (
                    <tr>
                      <td colSpan={9} className="text-center py-6">未找到符合条件的指标，请放宽筛选词。</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
