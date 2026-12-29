"use client";

import { useEffect, useRef, useState } from "react";
import { Cpu, Database, Info, RotateCcw, TriangleAlert, Zap } from "lucide-react";
import { PyodideClient } from "@/lib/pyodide/client";
import type { EngineStatus, ModelIssue, ModelRequest } from "@/lib/pyodide/types";
import { PrivateApiError, comparePrivateSeries, fetchPrivateCatalog } from "@/lib/private/client";
import type { PrivateAlignment, PrivateSeriesMeta } from "@/lib/private/types";
import { toPrivateWorkbenchSource, type PrivateWorkbenchSource } from "@/lib/private/workbenchAdapter";
import { ModelPanel } from "@/components/workbench/ModelPanel";
import { frequencyLabels } from "./format";

export function PrivateEconometricsPanel({
  source,
  onSetSource,
  onAuthFailure,
  onActivity,
}: {
  source: PrivateWorkbenchSource | null;
  onSetSource: (next: PrivateWorkbenchSource | null) => void;
  onAuthFailure: (message: string) => void;
  onActivity: () => void;
}) {
  const [catalog, setCatalog] = useState<PrivateSeriesMeta[]>([]);
  const [selectedCodes, setSelectedCodes] = useState<string[]>(() => (source?.data.columns ?? []).slice(0, 4));
  const [align, setAlign] = useState<Exclude<PrivateAlignment, "raw_overlay">>("monthly_eom");

  useEffect(() => {
    if (source) setSelectedCodes(source.data.columns.slice(0, 4));
  }, [source]);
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

  // Terminate private Pyodide worker immediately on unmount / logout.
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

  async function loadSelectedToModel(codes: string[], nextAlign: Exclude<PrivateAlignment, "raw_overlay">) {
    if (!codes.length || loadingData || busy) return;
    const controller = new AbortController();
    modelLoad.current = controller;
    setLoadingData(true);
    setLoadError("");
    try {
      const comparison = await comparePrivateSeries({ codes, align: nextAlign, normalize: false }, controller.signal);
      if (controller.signal.aborted) return;
      onActivity();
      const prepared = toPrivateWorkbenchSource(comparison);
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
        : prev.length < 4 ? [...prev, code] : prev,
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
          <div className="private-model-picker">
            <label className="private-align-field">
              <span><Database size={14} strokeWidth={1.65} />快速选取 1–4 项私人指标载入模型</span>
              <select
                aria-label="添加私人建模指标"
                value=""
                disabled={busy || loadingData || selectedCodes.length >= 4}
                onChange={event => {
                  if (event.target.value) toggleCode(event.target.value);
                }}
              >
                <option value="">选择指标加入（已选 {selectedCodes.length}/4）…</option>
                {catalog.map(item => (
                  <option key={item.code} value={item.code} disabled={selectedCodes.includes(item.code)}>
                    {item.name}（{frequencyLabels[item.frequency]} · {item.recordType === "raw" ? "原始" : "派生"}）
                  </option>
                ))}
              </select>
            </label>
            <label className="private-align-field">
              <span>入模对齐方式</span>
              <select
                aria-label="入模对齐方式"
                value={align}
                disabled={busy || loadingData}
                onChange={event => setAlign(event.target.value as Exclude<PrivateAlignment, "raw_overlay">)}
              >
                <option value="monthly_eom">显式降频至月末（混频推荐）</option>
                <option value="exact">同观察期精确配对（同频）</option>
              </select>
            </label>
            <button
              type="button"
              className="button-primary"
              disabled={busy || loadingData || !selectedCodes.length}
              onClick={() => void loadSelectedToModel(selectedCodes, align)}
            >
              {loadingData ? "正在载入…" : "载入所选指标建模"}
            </button>
          </div>
          {selectedCodes.length > 0 && (
            <div className="private-selected-chips">
              {selectedCodes.map(code => {
                const info = catalog.find(item => item.code === code);
                return (
                  <button key={code} type="button" className="private-chip" disabled={busy || loadingData} onClick={() => toggleCode(code)}
                    title="点击移除">
                    <span>{info?.name ?? code}</span> ×
                  </button>
                );
              })}
            </div>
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
            <span className="private-pill" data-kind="raw">私人研究样本 · 事后分析</span>
            <strong>{source.meta.name}</strong>
            <span className="meta">
              {source.data.rows[0]?.date ?? "—"} 至 {source.data.rows.at(-1)?.date ?? "—"} ·
              {source.data.rows.length} 期 × {source.data.columns.length} 列
            </span>
          </div>
          <ModelPanel
            key={source.key}
            source={source}
            run={run}
            busy={busy || loadingData}
            loading={loading}
            onResetEngine={resetEngine}
          />
        </div>
      ) : (
        <aside className="private-caveat-box" role="status">
          <Info size={16} strokeWidth={1.65} />
          <div>
            <strong>尚未载入私人建模样本</strong>
            <p>
              可在上方选择 1–4 项指标点击“载入所选指标建模”，或从「月度概览 / 专题页 / 多指标对比」点击“建模”直达本工作台，运行 ADF、ARIMA、GARCH(1,1)、协整与 VAR 脉冲响应分析。
            </p>
          </div>
        </aside>
      )}
    </div>
  );
}
