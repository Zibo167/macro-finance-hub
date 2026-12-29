"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Cpu, Database, FileUp, RotateCcw, TriangleAlert, Zap } from "lucide-react";
import { ModelRunError, PyodideClient } from "@/lib/pyodide/client";
import { verifyOfficialUpload } from "@/lib/official/datasets";
import { restoreDashboardTransfer } from "@/lib/official/transfer";
import type { EngineStatus, ModelIssue, ModelRequest, Task } from "@/lib/pyodide/types";
import type { MacroDataset } from "@/lib/quant/csv";
import { describeUpload, macroDatasets, type DatasetMeta } from "@/lib/quant/datasets";
import { parseWorkbenchQuery } from "@/lib/search/links";
import { frequencyLabels } from "@/components/ui/TimeAuditBanner";
import { ModelPanel } from "./ModelPanel";

export type Source = { data: MacroDataset; meta: DatasetMeta; key: string };

export function Workbench({ datasets }: { datasets: MacroDataset[] }) {
  const [dashboard, setDashboard] = useState<Source | null>(null);
  const [upload, setUpload] = useState<Source | null>(null);
  const [sourceKey, setSourceKey] = useState(macroDatasets[0].id);
  const [requestedTask, setRequestedTask] = useState<{ task: Task; version: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [engineIssue, setEngineIssue] = useState<ModelIssue | null>(null);
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [client] = useState(() => new PyodideClient(
    setStatus,
    (message, issue) => {
      setError(message);
      setEngineIssue(issue);
    },
  ));
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const ticket = useRef(0);

  useEffect(() => {
    function syncTaskFromSearch(search: string) {
      const parsed = parseWorkbenchQuery(search);
      if (parsed) setRequestedTask(prev => ({ task: parsed.task, version: (prev?.version ?? 0) + 1 }));
    }
    syncTaskFromSearch(window.location.search);
    const onPop = () => syncTaskFromSearch(window.location.search);
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ search?: string }>).detail;
      syncTaskFromSearch(detail?.search ?? window.location.search);
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("macro:navigate", onNavigate);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("macro:navigate", onNavigate);
    };
  }, []);

  useEffect(() => {
    const fromDashboard = new URLSearchParams(window.location.search).get("from") === "data";
    const current = ticket.current;
    let active = true;
    async function restore() {
      try {
        const raw = sessionStorage.getItem("macro.workbench.csv");
        if (!raw) throw new Error();
        const saved = await restoreDashboardTransfer(raw, datasets);
        if (!active) return;
        setDashboard({ ...saved, key: "dashboard" });
        if (fromDashboard && current === ticket.current) setSourceKey("dashboard");
      } catch {
        if (active && fromDashboard && current === ticket.current) {
          setError("无法核对看板样本，请重新送入或直接导入 CSV。");
        }
      }
    }
    void restore();
    return () => { active = false; client.reset(); };
  }, [client, datasets]);

  const sources = useMemo(() => {
    const list: Source[] = macroDatasets.map((meta, i) => ({ key: meta.id, meta, data: datasets[i] }));
    if (dashboard) list.push(dashboard);
    if (upload) list.push(upload);
    return list;
  }, [datasets, dashboard, upload]);
  const source = sources.find(s => s.key === sourceKey)!;
  const { rows, columns, metadata, audit } = source.data;
  const origin = metadata?.kind === "simulation" ? "教学模拟"
    : metadata?.kind === "history" ? "历史观测" : metadata?.label ?? "本地 CSV";
  const loading = status?.stage === "loading-runtime" || status?.stage === "loading-packages";

  function choose(key: string) {
    ticket.current++;
    setError("");
    setEngineIssue(null);
    setSourceKey(key);
  }

  function resetEngine() {
    client.reset();
    setError("");
    setEngineIssue(null);
  }

  async function importFile(files: FileList) {
    const current = ++ticket.current;
    const file = files[0];
    if (files.length !== 1 || !/\.csv$/i.test(file.name)) {
      setError("请一次选择或拖入一个 .csv 文件。");
      return;
    }
    try {
      const raw = await file.text();
      const verified = await verifyOfficialUpload(raw);
      if (current !== ticket.current) return;
      const key = "local-" + current;
      const meta = describeUpload(file.name, verified);
      const data = verified.metadata?.verifiedAgainstSnapshot
        ? verified
        : {
          ...verified,
          metadata: verified.metadata
            ? { ...verified.metadata, source: verified.metadata.source === "本地 CSV" ? file.name : verified.metadata.source }
            : undefined,
        };
      setUpload({ key, data, meta });
      choose(key);
    } catch (caught) {
      if (current === ticket.current) setError(caught instanceof Error ? caught.message : "无法读取 CSV。");
    }
  }

  async function run(request: ModelRequest) {
    ticket.current++;
    setBusy(true);
    setError("");
    setEngineIssue(null);
    try {
      return await client.run(request);
    } finally {
      setBusy(false);
    }
  }

  const panelKey = [
    sourceKey,
    metadata?.snapshotId ?? metadata?.version ?? "",
    rows[0]?.date ?? "",
    rows.at(-1)?.date ?? "",
    columns.join(","),
  ].join("|");

  return (
    <div className="wrap workbench tabular-nums" data-dragging={dragging}
      onDragOver={event => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(!busy);
        }
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={event => {
        event.preventDefault();
        setDragging(false);
        if (!busy) void importFile(event.dataTransfer.files);
      }}>
      <header className="lab-header">
        <div>
          <p className="eyebrow">Econometrics Lab</p>
          <h1 className="editorial">计量工作台</h1>
        </div>
        <div className="engine" data-stage={status?.stage}>
          <Cpu size={19} strokeWidth={1.65} />
          <div role="status">
            <strong>Pyodide <span>v0.27.5</span></strong>
            <p>{status?.message ?? "待机 · 首次运行时联网加载"}</p>
          </div>
          {status ? (
            <button type="button" className="data-link" onClick={resetEngine}>
              <RotateCcw size={15} strokeWidth={1.65} />重置引擎
            </button>
          ) : (
            <button type="button" className="data-link" onClick={() => {
              setError("");
              setEngineIssue(null);
              try {
                client.initialize();
              } catch (caught) {
                if (caught instanceof ModelRunError) setEngineIssue(caught.issue);
                else setError("无法启动计算线程，请检查浏览器设置。");
              }
            }}><Zap size={15} strokeWidth={1.65} />预热引擎</button>
          )}
          {loading && <progress aria-label="引擎准备进度" max={100} value={status.progress} />}
        </div>
      </header>
      <div className="wb-source">
        <label><Database size={16} strokeWidth={1.65} />数据源
          <select value={sourceKey} disabled={busy} onChange={e => choose(e.target.value)}>
            <optgroup label={`内置数据集 · ${macroDatasets.length} 套`}>
              {macroDatasets.map(meta => <option value={meta.id} key={meta.id}>{meta.name}</option>)}
            </optgroup>
            {dashboard && <option value={dashboard.key}>看板 · {dashboard.meta.name}</option>}
            {upload && <option value={upload.key}>本地 · {upload.meta.name}</option>}
          </select>
        </label>
        <input ref={fileInput} hidden type="file" accept=".csv,text/csv" aria-label="选择 CSV 文件"
          onChange={e => {
            if (e.target.files?.length) void importFile(e.target.files);
            e.target.value = "";
          }} />
        <button className="data-import" type="button" disabled={busy} onClick={() => fileInput.current?.click()}
          title="UTF-8 CSV，含 date 日期列与数值列。数据只在本地处理。">
          <FileUp size={16} strokeWidth={1.65} />导入 CSV <span>或拖放至此</span>
        </button>
        <p role="status">
          <span>{origin}{audit.frequency && ` · ${frequencyLabels[audit.frequency]}`}</span>
          {rows[0].date} 至 {rows.at(-1)!.date}　{rows.length} 期 × {columns.length} 项
          {metadata?.verifiedAgainstSnapshot && (
            <em className="wb-source-flag wb-source-ok">
              <CheckCircle2 size={13} strokeWidth={1.65} className="inline mr-0.5 -mt-0.5" />已核对本地官方快照
            </em>
          )}
          {metadata?.claimedSource && !metadata.verifiedAgainstSnapshot && (
            <em className="wb-source-flag wb-source-warn"> · 声明来源未经核对</em>
          )}
          {source.data.audit.wasUnsorted && <em className="wb-source-flag"> · 已按日期重排</em>}
          {source.data.audit.before.gapCount > 0 && <em className="wb-source-flag wb-source-warn"> · 原表缺 {source.data.audit.before.gapCount} 期</em>}
        </p>
        <div className="source-description meta">{source.meta.description}</div>
      </div>
      {engineIssue ? (
        <aside className="wb-issue-card" data-kind={engineIssue.kind} role="alert">
          <div className="wb-issue-head">
            <TriangleAlert size={16} strokeWidth={1.65} />
            <strong>{engineIssue.headline}</strong>
          </div>
          <p>{engineIssue.guidance}</p>
          <div className="wb-issue-actions">
            <button type="button" className="data-link" onClick={resetEngine}>
              <RotateCcw size={14} strokeWidth={1.65} />重置引擎
            </button>
          </div>
          {engineIssue.diagnosticDetails.raw && (
            <details className="wb-issue-details">
              <summary>查看诊断详情</summary>
              <pre tabIndex={0}>{engineIssue.diagnosticDetails.raw}</pre>
            </details>
          )}
        </aside>
      ) : error ? (
        <p className="data-error" role="alert">{error}</p>
      ) : null}
      <ModelPanel
        key={panelKey}
        source={source}
        run={run}
        busy={busy}
        loading={loading}
        requestedTask={requestedTask}
        onResetEngine={resetEngine}
      />
    </div>
  );
}
