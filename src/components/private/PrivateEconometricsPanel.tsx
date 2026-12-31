"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, CalendarDays, Cpu, Database, Info, RotateCcw, TriangleAlert, Zap } from "lucide-react";
import { PyodideClient } from "@/lib/pyodide/client";
import type { EngineStatus, ModelIssue, ModelRequest } from "@/lib/pyodide/types";
import {
  PrivateApiError, comparePrivateSeries, fetchPrivateCatalog, fetchPrivateSeries,
} from "@/lib/private/client";
import type {
  PrivateAlignment, PrivateCutoffMode, PrivateSeriesMeta, PrivateTransformMode,
} from "@/lib/private/types";
import { toPrivateWorkbenchSource, type PrivateWorkbenchSource } from "@/lib/private/workbenchAdapter";
import { ModelPanel } from "@/components/workbench/ModelPanel";
import { cutoffModeLabels, frequencyLabels, transformLabels, validatePrivateDateRange } from "./format";

type LoaderAlign = "original" | Exclude<PrivateAlignment, "raw_overlay">;

export function PrivateEconometricsPanel({
  source,
  onSetSource,
  onReturnComparison,
  onAuthFailure,
  onActivity,
}: {
  source: PrivateWorkbenchSource | null;
  onSetSource: (next: PrivateWorkbenchSource | null) => void;
  onReturnComparison?: () => void;
  onAuthFailure: (message: string) => void;
  onActivity: () => void;
}) {
  const [catalog, setCatalog] = useState<PrivateSeriesMeta[]>([]);
  const [selectedCodes, setSelectedCodes] = useState<string[]>(() => (source?.origin.codes ?? source?.data.columns ?? []).slice(0, 8));
  const [align, setAlign] = useState<LoaderAlign>(() => {
    const srcAlign = source?.origin.align;
    if (srcAlign === "original" || srcAlign === "exact" || srcAlign === "monthly_eom") return srcAlign;
    return "monthly_eom";
  });
  const [draftStart, setDraftStart] = useState<string>(() => source?.origin.start ?? "");
  const [draftEnd, setDraftEnd] = useState<string>(() => source?.origin.end ?? "");
  const [cutoffMode, setCutoffMode] = useState<PrivateCutoffMode>(() => source?.origin.cutoffMode ?? "strict_obs_date");
  const [transform, setTransform] = useState<PrivateTransformMode>(() => source?.origin.transform ?? "raw");
  const [activeTarget, setActiveTarget] = useState<string | undefined>(() => source?.data.columns[0]);
  const [activeGroup, setActiveGroup] = useState<string[]>(() => (source?.data.columns ?? []).slice(0, 4));
  const targetRemoved = Boolean(source && activeTarget && !source.data.columns.includes(activeTarget));
  const [confirmFullHistory, setConfirmFullHistory] = useState(false);

  const [loadingData, setLoadingData] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [engineError, setEngineError] = useState("");
  const [engineIssue, setEngineIssue] = useState<ModelIssue | null>(null);
  const [busy, setBusy] = useState(false);
  const [client] = useState(() => new PyodideClient(
    setStatus,
    (message, issue) => {
      setEngineError(message);
      setEngineIssue(issue);
    },
  ));

  // Sync pending loader settings & target tracking whenever a new source is loaded.
  const prevSourceKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!source) {
      prevSourceKeyRef.current = null;
      return;
    }
    if (prevSourceKeyRef.current === source.key) return;
    const hadPrevious = prevSourceKeyRef.current !== null;
    prevSourceKeyRef.current = source.key;

    const nextCols = source.data.columns;
    setSelectedCodes(nextCols.slice(0, 8));
    setAlign(
      source.origin.align === "original" || source.origin.align === "exact" || source.origin.align === "monthly_eom"
        ? source.origin.align
        : "monthly_eom",
    );
    setDraftStart(source.origin.start ?? "");
    setDraftEnd(source.origin.end ?? "");
    setCutoffMode(source.origin.cutoffMode ?? "strict_obs_date");
    setTransform(source.origin.transform);
    setConfirmFullHistory(false);

    if (!hadPrevious) {
      setActiveTarget(nextCols[0] ?? "");
      setActiveGroup(nextCols.slice(0, 4));
    } else {
      setActiveTarget(prev => prev && !nextCols.includes(prev) ? "" : prev);
      setActiveGroup(prevGroup => {
        const kept = prevGroup.filter(c => nextCols.includes(c)).slice(0, 4);
        return kept.length >= 2 ? kept : nextCols.slice(0, 4);
      });
    }
  }, [source]);

  const modelLoad = useRef<AbortController | null>(null);
  useEffect(() => () => {
    modelLoad.current?.abort();
    client.reset();
  }, [client]);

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

  async function loadSelectedToModel(
    codes: string[],
    nextAlign: LoaderAlign,
    opts?: {
      start?: string;
      end?: string;
      cutoffMode?: PrivateCutoffMode;
      transform?: PrivateTransformMode;
      forceFullHistory?: boolean;
    },
  ) {
    if (!codes.length || loadingData || busy) return;
    const startVal = opts?.forceFullHistory ? "" : (opts?.start ?? draftStart);
    const endVal = opts?.forceFullHistory ? "" : (opts?.end ?? draftEnd);
    const check = validatePrivateDateRange(startVal, endVal);
    if (!check.valid) {
      setLoadError(check.error);
      return;
    }
    if (!opts?.forceFullHistory && hasActiveRangeFilter && !check.start && !check.end) {
      setConfirmFullHistory(true);
      return;
    }
    const nextTransform = opts?.transform ?? transform;
    const nextCutoffMode = opts?.cutoffMode ?? cutoffMode;
    const controller = new AbortController();
    modelLoad.current = controller;
    setLoadingData(true);
    setLoadError("");
    setConfirmFullHistory(false);
    try {
      let prepared: PrivateWorkbenchSource;
      // Preserve native single-series frequency (D/W/M/Q) when original/exact and untransformed!
      if (codes.length === 1 && (nextAlign === "original" || nextAlign === "exact") && nextTransform === "raw") {
        const detail = await fetchPrivateSeries(
          codes[0],
          {
            start: check.start,
            end: check.end,
            ...(nextCutoffMode !== "strict_obs_date" ? { cutoffMode: nextCutoffMode } : {}),
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        onActivity();
        prepared = toPrivateWorkbenchSource(detail, undefined, {
          kind: "loader",
          cutoffMode: nextCutoffMode,
          start: check.start,
          end: check.end,
        });
      } else {
        const reqAlign: Exclude<PrivateAlignment, "raw_overlay"> =
          nextAlign === "original" ? "exact" : nextAlign;
        const comparison = await comparePrivateSeries(
          {
            codes,
            start: check.start,
            end: check.end,
            align: reqAlign,
            ...(nextCutoffMode !== "strict_obs_date" ? { cutoffMode: nextCutoffMode } : {}),
            normalize: nextTransform === "index100",
            ...(nextTransform !== "raw" ? {
              transform: nextTransform,
              baseMode: source?.origin.baseMode ?? "first_valid",
              basePeriod: source?.origin.basePeriod,
            } : {}),
            ...(reqAlign === "monthly_eom" && source?.origin.eomMode ? { eomMode: source.origin.eomMode } : {}),
            ...(reqAlign === "monthly_eom" && source?.origin.excludeIncompleteMonth ? { excludeIncompleteMonth: true } : {}),
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        onActivity();
        prepared = toPrivateWorkbenchSource(comparison, undefined, {
          kind: "loader",
          cutoffMode: nextCutoffMode,
          start: check.start,
          end: check.end,
          baseMode: source?.origin.baseMode,
          basePeriod: source?.origin.basePeriod,
          eomMode: source?.origin.eomMode,
          excludeIncompleteMonth: source?.origin.excludeIncompleteMonth,
        });
      }
      if (opts?.forceFullHistory) {
        setDraftStart("");
        setDraftEnd("");
      }
      onSetSource(prepared);
    } catch (caught) {
      if (controller.signal.aborted) return;
      if (caught instanceof PrivateApiError && (caught.status === 401 || caught.status === 403)) {
        onAuthFailure(caught.message);
        return;
      }
      setLoadError(caught instanceof Error ? caught.message : "无法载入私人建模样本。");
    } finally {
      if (!controller.signal.aborted) setLoadingData(false);
    }
  }

  function toggleCode(code: string) {
    setSelectedCodes(prev =>
      prev.includes(code)
        ? prev.filter(item => item !== code)
        : prev.length < 8 ? [...prev, code] : prev,
    );
  }

  function resetEngine() {
    client.reset();
    setEngineError("");
    setEngineIssue(null);
  }

  async function run(request: ModelRequest) {
    setBusy(true);
    setEngineError("");
    setEngineIssue(null);
    try {
      return await client.run(request);
    } finally {
      setBusy(false);
    }
  }

  const loading = status?.stage === "loading-runtime" || status?.stage === "loading-packages";
  const hasActiveRangeFilter = Boolean(source?.origin.start || source?.origin.end);
  const pendingDiffersFromActive = Boolean(
    source && (
      selectedCodes.join(",") !== source.data.columns.join(",")
      || (draftStart.trim() || undefined) !== source.origin.start
      || (draftEnd.trim() || undefined) !== source.origin.end
      || align !== source.origin.align
      || cutoffMode !== source.origin.cutoffMode
      || transform !== source.origin.transform
    ),
  );

  return (
    <div className="private-stack workbench tabular-nums">
      <section className="data-panel">
        <div className="data-heading">
          <div>
            <h2>私人计量经济学实证工作台（浏览器本地 Pyodide）</h2>
            <p className="meta">
              数据仅在已鉴权浏览器内存与本地 Pyodide 线程中运行，不经由公开看板、sessionStorage 或外部 API；退出即刻终止计算线程并清空结果。
            </p>
          </div>
          <div className="engine" data-stage={status?.stage}>
            <Cpu size={18} strokeWidth={1.65} />
            <div role="status">
              <strong>Pyodide <span>v0.27.5</span></strong>
              <p>{status?.message ?? "待机 · 独立私人计算线程"}</p>
            </div>
            {status ? (
              <button type="button" className="data-link" onClick={resetEngine}>
                <RotateCcw size={14} strokeWidth={1.65} />重置引擎
              </button>
            ) : (
              <button type="button" className="data-link" onClick={() => {
                setEngineError("");
                setEngineIssue(null);
                try { client.initialize(); } catch { setEngineError("无法启动本地计算线程。"); }
              }}><Zap size={14} strokeWidth={1.65} />预热引擎</button>
            )}
            {loading && <progress aria-label="私人计算引擎加载进度" max={100} value={status.progress} />}
          </div>
        </div>

        <div className="private-model-loader">
          <p className="meta">
            <strong>待应用数据列设置</strong>（支持载入 1–8 列数据；下方模型面板再按需选 1 个单变量目标或 2–4 个 VAR 变量；重载默认保留当前日期范围与目标列，不会自动扩至全历史）。
          </p>
          <div className="private-model-picker">
            <label className="private-align-field">
              <span><Database size={14} strokeWidth={1.65} />待载入数据列（已选 {selectedCodes.length}/8）</span>
              <select
                aria-label="添加私人建模指标"
                value=""
                disabled={busy || loadingData || selectedCodes.length >= 8}
                onChange={event => {
                  if (event.target.value) toggleCode(event.target.value);
                }}
              >
                <option value="">选择指标加入（已选 {selectedCodes.length}/8）…</option>
                {catalog.map(item => (
                  <option key={item.code} value={item.code} disabled={selectedCodes.includes(item.code)}>
                    {item.name}（{frequencyLabels[item.frequency]} · {item.recordType === "raw" ? "原始" : "派生"}）
                  </option>
                ))}
              </select>
            </label>
            <label className="private-align-field">
              <span>入模对齐/频率</span>
              <select
                aria-label="入模对齐方式"
                value={align}
                disabled={busy || loadingData}
                onChange={event => setAlign(event.target.value as LoaderAlign)}
              >
                <option value="original">保留原生观察期（单列/同频推荐）</option>
                <option value="monthly_eom">显式降频至月末（混频推荐）</option>
                <option value="exact">同观察期精确配对（同频）</option>
              </select>
            </label>
            <label className="private-align-field">
              <span>序列变换</span>
              <select
                aria-label="入模序列变换"
                value={transform}
                disabled={busy || loadingData}
                onChange={event => setTransform(event.target.value as PrivateTransformMode)}
              >
                <option value="raw">原值</option>
                <option value="delta">较基期变化</option>
                <option value="index100">基期 = 100</option>
              </select>
            </label>
            <label className="private-align-field">
              <span>样本截止口径</span>
              <select
                aria-label="入模样本截止口径"
                value={cutoffMode}
                disabled={busy || loadingData}
                onChange={event => setCutoffMode(event.target.value as PrivateCutoffMode)}
              >
                {(Object.entries(cutoffModeLabels) as [PrivateCutoffMode, string][]).map(([key, label]) => (
                  <option key={key} value={key}>{label}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="private-compare-controls">
            <div className="private-range-form">
              <CalendarDays size={15} strokeWidth={1.65} />
              <input
                type="text"
                aria-label="建模起始期"
                placeholder="起始期（留空为起点）"
                value={draftStart}
                disabled={busy || loadingData}
                onChange={e => { setLoadError(""); setDraftStart(e.target.value); }}
              />
              <span>至</span>
              <input
                type="text"
                aria-label="建模结束期"
                placeholder="结束期（留空为终点）"
                value={draftEnd}
                disabled={busy || loadingData}
                onChange={e => { setLoadError(""); setDraftEnd(e.target.value); }}
              />
            </div>
            <button
              type="button"
              className="button-primary"
              disabled={busy || loadingData || !selectedCodes.length}
              onClick={() => void loadSelectedToModel(selectedCodes, align)}
            >
              {loadingData ? "正在载入…" : "载入所选指标建模"}
            </button>
            {hasActiveRangeFilter && (
              <button
                type="button"
                className="data-link"
                disabled={busy || loadingData}
                onClick={() => setConfirmFullHistory(prev => !prev)}
              >
                加载全历史
              </button>
            )}
            {onReturnComparison && (
              <button type="button" className="data-link" onClick={onReturnComparison}>
                <ArrowLeft size={14} strokeWidth={1.65} />返回多指标对比（保留设置）
              </button>
            )}
          </div>

          {confirmFullHistory && source && (
            <aside className="wb-callout-warn" role="alert">
              <div className="wb-callout-head">
                <TriangleAlert size={15} strokeWidth={1.65} />
                <strong>确认替换为全历史样本？</strong>
              </div>
              <p>
                当前生效范围：<code>{source.origin.start ?? source.data.rows[0]?.date ?? "起点"}</code> 至{" "}
                <code>{source.origin.end ?? source.data.rows.at(-1)?.date ?? "终点"}</code>（{source.data.rows.length} 期 × {source.data.columns.length} 列）。
                替换为全历史后将清除起止日期限制，可能纳入原研究截止日之后的观测并清除旧模型结果。
              </p>
              <div className="private-detail-actions">
                <button
                  type="button"
                  className="button-primary"
                  disabled={busy || loadingData}
                  onClick={() => void loadSelectedToModel(selectedCodes, align, { forceFullHistory: true })}
                >
                  确认加载全历史
                </button>
                <button type="button" className="data-link" onClick={() => setConfirmFullHistory(false)}>
                  取消保留原区间
                </button>
              </div>
            </aside>
          )}

          {selectedCodes.length > 0 && (
            <div className="private-selected-chips" aria-label="待载入数据列清单">
              {selectedCodes.map(code => {
                const info = catalog.find(item => item.code === code);
                return (
                  <button
                    key={code}
                    type="button"
                    className="private-chip"
                    disabled={busy || loadingData}
                    onClick={() => toggleCode(code)}
                    title="点击移除该数据列"
                  >
                    <span>{info?.name ?? code}</span> ×
                  </button>
                );
              })}
            </div>
          )}
          {pendingDiffersFromActive && (
            <p className="lab-note">待应用设置已变更，点击上方“载入所选指标建模”后生效（当前模型仍使用下方“当前生效样本”）。</p>
          )}
        </div>

        {loadError && <p className="data-error" role="alert"><TriangleAlert size={15} strokeWidth={1.65} />{loadError}</p>}
        {engineIssue ? (
          <aside className="wb-issue-card" data-kind={engineIssue.kind} role="alert">
            <div className="wb-issue-head">
              <TriangleAlert size={15} strokeWidth={1.65} />
              <strong>{engineIssue.headline}</strong>
            </div>
            <p>{engineIssue.guidance}</p>
            <div className="wb-issue-actions">
              <button type="button" className="data-link" onClick={resetEngine}>
                <RotateCcw size={14} strokeWidth={1.65} />重置引擎
              </button>
            </div>
          </aside>
        ) : engineError ? (
          <p className="data-error" role="alert">{engineError}</p>
        ) : null}
      </section>

      {source ? (
        <div className="private-model-stage">
          <div className="private-source-strip" role="status">
            <span className="private-pill" data-kind="raw">当前生效样本 · 事后分析</span>
            <strong>{source.meta.name}</strong>
            <span className="meta">
              {source.data.rows[0]?.date ?? "—"} 至 {source.data.rows.at(-1)?.date ?? "—"} ·
              {" "}{source.data.rows.length} 期 × {source.data.columns.length} 列 ·
              {" "}{transformLabels[source.origin.transform]} ·
              {" "}{cutoffModeLabels[source.origin.cutoffMode]}
              {source.origin.start || source.origin.end
                ? ` · 筛选区间 ${source.origin.start ?? "起点"}..${source.origin.end ?? "终点"}`
                : " · 全区间"}
              {source.origin.snapshot?.snapshotId
                ? ` · 快照 ${source.origin.snapshot.snapshotId.slice(0, 20)}`
                : ""}
            </span>
          </div>
          <ModelPanel
            key={source.key}
            source={source}
            run={run}
            busy={busy || loadingData}
            loading={loading}
            calendar={source.calendar}
            initialTarget={activeTarget}
            initialGroup={activeGroup}
            targetRemovedNotice={targetRemoved || activeTarget === "" ? "原目标变量已移除，请重新选择目标变量后再运行模型。" : undefined}
            inputTransform={source.origin.transform}
            onTargetChange={setActiveTarget}
            onGroupChange={codes => setActiveGroup(codes)}
            onResetEngine={resetEngine}
          />
        </div>
      ) : (
        <aside className="private-caveat-box" role="status">
          <Info size={16} strokeWidth={1.65} />
          <div>
            <strong>尚未载入私人建模样本</strong>
            <p>
              可在上方选择 1–8 项指标点击“载入所选指标建模”，或从「月度概览 / 专题页 / 多指标对比」点击“建模”直达本工作台，运行 ADF、ARIMA、GARCH(1,1)、协整与 VAR 脉冲响应分析。
            </p>
          </div>
        </aside>
      )}
    </div>
  );
}
