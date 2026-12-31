"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight, ArrowUpRight, CalendarDays, CheckCircle2, Clock, Download, FileDown, FileUp, Info,
  Landmark, RefreshCw, RotateCcw, ShieldAlert, TriangleAlert,
} from "lucide-react";
import {
  filterRowsByDateRange, prepareWorkbenchDataset, recentStartDate, selectDataset, serializeDatasetToCsv,
  type MacroDataset,
} from "@/lib/quant/csv";
import {
  describeUpload, macroDatasets, spreadDefinition, type DatasetMeta,
} from "@/lib/quant/datasets";
import { isBlockedSpread, type Aggregation, type SpreadDefinition } from "@/lib/quant/metadata";
import { missingMonthsBetween } from "@/lib/quant/timeIndex";
import {
  monetaryDataset, officialMeta, treasuryDataset, verifyOfficialUpload,
} from "@/lib/official/datasets";
import { monetaryView, type M1Definition } from "@/lib/official/observations";
import { loadOfficial, type OfficialReader, type OfficialState } from "@/lib/official/snapshot";
import { createDashboardTransfer } from "@/lib/official/transfer";
import {
  parseDataUrlState, serializeDataQuery, type DataRoute, type PublicUnit,
} from "@/lib/search/links";
import { TimeAuditBanner } from "@/components/ui/TimeAuditBanner";
import { Analysis } from "./Analysis";
import { numberText } from "./format";

type Source = { meta: DatasetMeta; data: MacroDataset };
type SourceMode = "simulation" | "official";
type OfficialDatasetId = "us_treasury_history" | "cn_monetary_vintages";

const cnAsOfPresets = [
  { date: "2025-02-13", label: "2025-02-13（修订前日）" },
  { date: "2025-02-14", label: "2025-02-14（新口径回溯公开）" },
  { date: "2025-12-31", label: "2025-12-31（年末，12月未公开）" },
  { date: "2026-01-15", label: "2026-01-15（2025-12 公开日终）" },
] as const;

function downloadCsv(name: string, data: MacroDataset) {
  const csv = new Blob(["\uFEFF", serializeDatasetToCsv(data)], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(csv);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function isValidIsoDate(value: string) {
  return /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
}

function unitFromSpread(spread?: SpreadDefinition): PublicUnit | undefined {
  if (!spread) return undefined;
  if (spread.unit === "bp") return "bp";
  if (spread.unit === "个百分点") return "pp";
  return undefined;
}

function buildPublicUrl(params: {
  sourceMode: SourceMode;
  builtin: number;
  officialDataset: OfficialDatasetId;
  officialVersion?: string;
  usAggregation: Aggregation;
  cnDefinition: M1Definition | null;
  cnAsOf: string | null;
  start?: string;
  end?: string;
  spread?: SpreadDefinition;
}): string | null {
  if (params.sourceMode === "simulation") {
    const meta = macroDatasets[params.builtin];
    if (!meta) return null;
    const pair: [string, string] | null = params.spread
      ? [params.spread.left, params.spread.right]
      : meta.defaultSpread ? [...meta.defaultSpread] : null;
    const route: DataRoute = {
      source: "simulation",
      dataset: meta.id,
      version: "sim-v1",
      start: params.start || undefined,
      end: params.end || undefined,
      spread: pair,
      unit: pair ? unitFromSpread(params.spread) : undefined,
    };
    return serializeDataQuery(route);
  }
  if (params.officialDataset === "us_treasury_history") {
    const orderedPair: [string, string] = params.spread
      ? [params.spread.left, params.spread.right]
      : ["ust_10y_pct", "ust_2y_pct"];
    const route: DataRoute = {
      source: "official",
      dataset: "us_treasury_history",
      version: params.officialVersion || undefined,
      start: params.start || undefined,
      end: params.end || undefined,
      spread: orderedPair,
      unit: "bp",
      aggregation: params.usAggregation === "mean" ? "mean" : "eom",
    };
    return serializeDataQuery(route);
  }
  const orderedCnPair: [string, string] = params.spread
    ? [params.spread.left, params.spread.right]
    : ["cn_m1_yoy", "cn_m2_yoy"];
  const route: DataRoute = {
    source: "official",
    dataset: "cn_monetary_vintages",
    version: params.officialVersion || undefined,
    start: params.start || undefined,
    end: params.end || undefined,
    spread: orderedCnPair,
    unit: unitFromSpread(params.spread),
    definition: params.cnDefinition,
    asOf: params.cnAsOf,
  };
  return serializeDataQuery(route);
}

function pushHistoryUrl(nextUrl: string | null, replace = false) {
  if (!nextUrl || typeof window === "undefined") return;
  const current = window.location.pathname + window.location.search;
  if (current === nextUrl) return;
  if (replace) window.history.replaceState(null, "", nextUrl);
  else window.history.pushState(null, "", nextUrl);
}

export function DataDashboard({
  datasets,
  officialReader,
}: {
  datasets: MacroDataset[];
  officialReader?: OfficialReader;
}) {
  const [sourceMode, setSourceMode] = useState<SourceMode>("simulation");
  const [builtin, setBuiltin] = useState(0);
  const [officialDataset, setOfficialDataset] = useState<OfficialDatasetId>("us_treasury_history");
  const [usAggregation, setUsAggregation] = useState<Aggregation>("eom");
  const [cnDefinition, setCnDefinition] = useState<M1Definition | null>(null);
  const [cnAsOf, setCnAsOf] = useState<string | null>(null);
  const [cnAsOfDraft, setCnAsOfDraft] = useState("");
  const [officialState, setOfficialState] = useState<OfficialState | null>(null);
  const [officialLoading, setOfficialLoading] = useState(false);

  const [upload, setUpload] = useState<(Source & { version: number }) | null>(null);
  const [error, setError] = useState("");
  const [urlError, setUrlError] = useState("");
  const [expectedVersion, setExpectedVersion] = useState<string | null>(null);
  const [requestedUnit, setRequestedUnit] = useState<PublicUnit | undefined>(undefined);
  const [requestedSpread, setRequestedSpread] = useState<[string, string] | null>(null);
  const [dragging, setDragging] = useState(false);
  const [includeSpread, setIncludeSpread] = useState(false);
  const [range, setRange] = useState({ start: "", end: "", years: 0, strict: false });
  const [spread, setSpread] = useState<SpreadDefinition>();

  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const officialTicket = useRef(0);

  const loadOfficialSnapshot = useCallback(async () => {
    const ticket = ++officialTicket.current;
    setOfficialLoading(true);
    try {
      const next = await loadOfficial(officialReader);
      if (ticket === officialTicket.current) setOfficialState(next);
    } finally {
      if (ticket === officialTicket.current) setOfficialLoading(false);
    }
  }, [officialReader]);

  const applySearch = useCallback((search: string) => {
    const parsed = parseDataUrlState(search);
    request.current++;
    setUpload(null);
    setError("");
    setIncludeSpread(false);
    if (parsed.status === "empty") {
      officialTicket.current++;
      setOfficialLoading(false);
      setUrlError("");
      setExpectedVersion(null);
      setRequestedUnit(undefined);
      setRequestedSpread(null);
      setSourceMode("simulation");
      setBuiltin(0);
      setRange({ start: "", end: "", years: 0, strict: false });
      setSpread(undefined);
      return;
    }
    if (parsed.status === "invalid") {
      officialTicket.current++;
      setOfficialLoading(false);
      setUrlError(`无法还原此公开研究配置：${parsed.reason}`);
      setExpectedVersion(null);
      setRequestedUnit(undefined);
      setRequestedSpread(null);
      setRange({ start: "", end: "", years: 0, strict: false });
      setSpread(undefined);
      return;
    }
    const { route } = parsed;
    setUrlError("");
    setExpectedVersion(route.version ?? null);
    setRequestedUnit(route.unit);
    setRequestedSpread(route.spread ? [...route.spread] : null);
    setRange({
      start: route.start ?? "",
      end: route.end ?? "",
      years: route.start || route.end ? -1 : 0,
      strict: Boolean(route.start || route.end),
    });
    setSpread(undefined);

    if (route.source === "simulation") {
      officialTicket.current++;
      setOfficialLoading(false);
      const idx = macroDatasets.findIndex(item => item.id === route.dataset);
      if (idx >= 0) {
        setSourceMode("simulation");
        setBuiltin(idx);
        const targetMeta = macroDatasets[idx];
        const pair = route.spread ?? targetMeta.defaultSpread;
        if (pair) {
          const a = targetMeta.columns.find(c => c.key === pair[0]);
          const b = targetMeta.columns.find(c => c.key === pair[1]);
          if (a && b) {
            const convert = route.unit === "bp" ? true : route.unit === "pp" ? false : undefined;
            setSpread(spreadDefinition(a, b, convert));
          }
        }
      }
      return;
    }

    setSourceMode("official");
    setOfficialDataset(route.dataset);
    if (route.dataset === "us_treasury_history") {
      setUsAggregation(route.aggregation);
    } else {
      setCnDefinition(route.definition);
      setCnAsOf(route.asOf);
      setCnAsOfDraft(route.asOf ?? "");
    }
    void loadOfficialSnapshot();
  }, [loadOfficialSnapshot]);

  useEffect(() => {
    applySearch(window.location.search);
    const onPop = () => applySearch(window.location.search);
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ search?: string }>).detail;
      applySearch(detail?.search ?? window.location.search);
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("macro:navigate", onNavigate);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("macro:navigate", onNavigate);
    };
  }, [applySearch]);

  const officialSnapshot = officialState?.snapshot ?? null;

  const versionMismatch = !upload && !urlError && sourceMode === "official" && officialSnapshot
    && expectedVersion && officialSnapshot.snapshotId !== expectedVersion
    ? `无法还原指定快照版本「${expectedVersion}」（当前已核验快照为「${officialSnapshot.snapshotId}」）。系统不会静默替换版本，请手动重选。`
    : "";

  const cnView = useMemo(() => {
    if (!officialSnapshot || officialDataset !== "cn_monetary_vintages" || !cnDefinition || !cnAsOf) return null;
    if (!isValidIsoDate(cnAsOf)) return null;
    try {
      return monetaryView(officialSnapshot.facts, cnDefinition, cnAsOf);
    } catch {
      return null;
    }
  }, [officialSnapshot, officialDataset, cnDefinition, cnAsOf]);

  const cnBreakDates = useMemo(() => {
    if (upload) {
      const { rows, metadata, audit } = upload.data;
      if (metadata?.seriesId !== "cn_monetary_vintages" || audit.frequency !== "monthly") return;
      return new Set(rows.filter((r, i) => i > 0 && missingMonthsBetween(rows[i - 1].date, r.date)).map(r => r.date));
    }
    if (!cnView) return undefined;
    const set = new Set(cnView.rows.filter(row => row.breakBefore).map(row => row.period));
    return set.size ? set : undefined;
  }, [cnView, upload]);

  const officialSource = useMemo<Source | null>(() => {
    if (!officialSnapshot || versionMismatch) return null;
    if (officialDataset === "us_treasury_history") {
      const data = treasuryDataset(officialSnapshot, usAggregation);
      const meta = officialMeta(data);
      if (requestedSpread && data.metadata?.spread) {
        const left = meta.columns.find(c => c.key === requestedSpread[0]);
        const right = meta.columns.find(c => c.key === requestedSpread[1]);
        if (left && right && left !== right) {
          const orderedSpread = { ...spreadDefinition(left, right, true), aggregation: usAggregation };
          const updated = { ...data, metadata: { ...data.metadata, spread: orderedSpread } };
          return { meta: officialMeta(updated), data: updated };
        }
      }
      return { meta, data };
    }
    if (!cnDefinition || !cnAsOf || !isValidIsoDate(cnAsOf)) return null;
    try {
      const data = monetaryDataset(officialSnapshot, cnDefinition, cnAsOf);
      if ((requestedSpread || requestedUnit === "bp") && data.metadata?.spread) {
        const meta = officialMeta(data);
        const leftKey = requestedSpread?.[0] ?? data.metadata.spread.left;
        const rightKey = requestedSpread?.[1] ?? data.metadata.spread.right;
        const a = meta.columns.find(c => c.key === leftKey);
        const b = meta.columns.find(c => c.key === rightKey);
        if (a && b && a !== b) {
          const customSpread = spreadDefinition(a, b, requestedUnit === "bp");
          const updated = { ...data, metadata: { ...data.metadata, spread: customSpread } };
          return { meta: officialMeta(updated), data: updated };
        }
      }
      return { meta: officialMeta(data), data };
    } catch {
      return null;
    }
  }, [officialSnapshot, versionMismatch, officialDataset, usAggregation, cnDefinition, cnAsOf, requestedUnit, requestedSpread]);

  const rawActiveSource: Source | null = urlError || versionMismatch
    ? null
    : upload ?? (sourceMode === "simulation" ? { meta: macroDatasets[builtin], data: datasets[builtin] } : officialSource);

  const rows = rawActiveSource?.data.rows ?? [];
  const rangeOutOfBounds = Boolean(
    rawActiveSource && range.strict && (
      (range.start && !rows.some(r => r.date === range.start))
      || (range.end && !rows.some(r => r.date === range.end))
    ),
  );
  const activeUrlError = urlError || versionMismatch || (
    rangeOutOfBounds
      ? `无法还原此公开研究配置：链接指定的起止区间（${range.start || "起始"} 至 ${range.end || "结束"}）超出当前数据集范围（${rows[0]?.date ?? "—"} 至 ${rows.at(-1)?.date ?? "—"}）。`
      : ""
  );
  const activeSource: Source | null = rangeOutOfBounds ? null : rawActiveSource;

  const start = range.start && rows.some(r => r.date === range.start) ? range.start : (rows[0]?.date ?? "");
  const end = range.end && rows.some(r => r.date === range.end) ? range.end : (rows.at(-1)?.date ?? "");
  const startIndex = rows.findIndex(row => row.date === start);
  const endIndex = rows.findIndex(row => row.date === end);

  const visible = useMemo(() => {
    if (!activeSource) return null;
    const { data } = activeSource;
    const prior = data.metadata?.spread;
    if (prior?.columnId && spread?.left === prior.left && spread.right === prior.right) {
      // Recompute a reimported column from the two raw legs before replacing its unit.
      return prepareWorkbenchDataset(data, { includeSpread: true, spread, start, end });
    }
    const metadata = data.metadata && spread ? { ...data.metadata, spread } : data.metadata;
    return selectDataset({ ...data, metadata }, filterRowsByDateRange(data, start, end));
  }, [activeSource, start, end, spread]);

  function syncUrl(overrides: Partial<Parameters<typeof buildPublicUrl>[0]> = {}, replace = false) {
    const activeSpread = "spread" in overrides ? overrides.spread : (spread ?? activeSource?.data.metadata?.spread);
    const next = buildPublicUrl({
      sourceMode,
      builtin,
      officialDataset,
      officialVersion: officialSnapshot?.snapshotId,
      usAggregation,
      cnDefinition,
      cnAsOf,
      start: range.start || undefined,
      end: range.end || undefined,
      ...overrides,
      spread: activeSpread,
    });
    pushHistoryUrl(next, replace);
  }

  function switchSourceMode(next: SourceMode) {
    request.current++;
    setUrlError("");
    setExpectedVersion(null);
    setRequestedUnit(undefined);
    setRequestedSpread(null);
    setSourceMode(next);
    setUpload(null);
    setError("");
    setSpread(undefined);
    setIncludeSpread(false);
    setRange({ start: "", end: "", years: 0, strict: false });
    if (next === "simulation") {
      // Cancel any in-flight official load so stale responses cannot overwrite simulation mode (URL-6).
      officialTicket.current++;
      setOfficialLoading(false);
      const targetRows = datasets[builtin].rows;
      syncUrl({
        sourceMode: "simulation",
        start: targetRows[0]?.date,
        end: targetRows.at(-1)?.date,
        spread: undefined,
      });
    } else {
      if (!officialState && !officialLoading) void loadOfficialSnapshot();
      syncUrl({
        sourceMode: "official",
        start: undefined,
        end: undefined,
        spread: undefined,
      });
    }
  }

  function chooseBuiltin(index: number) {
    request.current++;
    officialTicket.current++;
    setOfficialLoading(false);
    setUrlError("");
    setExpectedVersion(null);
    setRequestedUnit(undefined);
    setSourceMode("simulation");
    setBuiltin(index);
    const keepSpread = !upload && index === builtin ? spread : undefined;
    if (!keepSpread) {
      setSpread(undefined);
      setRequestedSpread(null);
    }
    setUpload(null);
    setError("");
    setIncludeSpread(false);
    setRange({ start: "", end: "", years: 0, strict: false });
    const targetRows = datasets[index].rows;
    syncUrl({
      sourceMode: "simulation",
      builtin: index,
      start: targetRows[0]?.date,
      end: targetRows.at(-1)?.date,
      spread: keepSpread,
    });
  }

  function chooseOfficialDataset(next: OfficialDatasetId) {
    request.current++;
    setUrlError("");
    setExpectedVersion(null);
    setRequestedUnit(undefined);
    setRequestedSpread(null);
    setSourceMode("official");
    setOfficialDataset(next);
    setUpload(null);
    setError("");
    setSpread(undefined);
    setIncludeSpread(false);
    setRange({ start: "", end: "", years: 0, strict: false });
    if (!officialState && !officialLoading) void loadOfficialSnapshot();
    syncUrl({
      sourceMode: "official",
      officialDataset: next,
      start: undefined,
      end: undefined,
      spread: undefined,
    });
  }

  function chooseUsAggregation(next: Aggregation) {
    if (next === usAggregation) return;
    setUsAggregation(next);
    const preserved = spread
      ? { ...spread, aggregation: next }
      : officialSource?.data.metadata?.spread
        ? { ...officialSource.data.metadata.spread, aggregation: next }
        : undefined;
    setSpread(preserved);
    setError("");
    syncUrl({
      sourceMode: "official",
      officialDataset: "us_treasury_history",
      usAggregation: next,
      start: range.start || rows[0]?.date,
      end: range.end || rows.at(-1)?.date,
      spread: preserved,
    });
  }

  function chooseCnDefinition(next: M1Definition) {
    setCnDefinition(next);
    setSpread(undefined);
    setRange({ start: "", end: "", years: 0, strict: false });
    setError("");
    syncUrl({
      sourceMode: "official",
      officialDataset: "cn_monetary_vintages",
      cnDefinition: next,
      start: undefined,
      end: undefined,
    });
  }

  function chooseCnAsOf(next: string) {
    setCnAsOfDraft(next);
    const validDate = isValidIsoDate(next) ? next : null;
    setCnAsOf(validDate);
    setSpread(undefined);
    setRange({ start: "", end: "", years: 0, strict: false });
    setError("");
    syncUrl({
      sourceMode: "official",
      officialDataset: "cn_monetary_vintages",
      cnAsOf: validDate,
      start: undefined,
      end: undefined,
    });
  }

  function handleRangeChange(nextStart: string, nextEnd: string, years: number) {
    const resolvedStart = nextStart || rows[0]?.date || "";
    const resolvedEnd = nextEnd || rows.at(-1)?.date || "";
    setRange({ start: resolvedStart, end: resolvedEnd, years, strict: false });
    if (!upload) {
      syncUrl({ start: resolvedStart, end: resolvedEnd });
    }
  }

  function handleSpreadChange(nextSpread: SpreadDefinition) {
    const prior = upload?.data.metadata?.spread;
    // A reimported custom column must never outlive its formula and risk note.
    if (upload && prior?.columnId && prior.customDefinition && !nextSpread.customDefinition) {
      const data = prepareWorkbenchDataset(upload.data, { includeSpread: false, spread: nextSpread });
      setUpload({ data, meta: describeUpload(upload.meta.name, data), version: ++request.current });
    }
    setSpread(nextSpread);
    if (isBlockedSpread(nextSpread, activeSource?.data.metadata?.units)) {
      setIncludeSpread(false);
    }
    if (!upload) {
      setRequestedUnit(unitFromSpread(nextSpread));
      setRequestedSpread([nextSpread.left, nextSpread.right]);
      syncUrl({
        spread: nextSpread,
        start: start || undefined,
        end: end || undefined,
      });
    }
  }

  async function importCsv(files: FileList) {
    const ticket = ++request.current;
    if (files.length !== 1 || !/\.csv$/i.test(files[0].name)) {
      setError("请一次选择或拖入一个 .csv 文件。");
      return;
    }
    const file = files[0];
    try {
      const raw = await file.text();
      const verified = await verifyOfficialUpload(raw, officialReader);
      if (ticket !== request.current) return;
      const meta = describeUpload(file.name, verified);
      const data = verified.metadata?.verifiedAgainstSnapshot
        ? verified
        : {
          ...verified,
          metadata: verified.metadata
            ? { ...verified.metadata, source: verified.metadata.source === "本地 CSV" ? file.name : verified.metadata.source }
            : undefined,
        };
      setUrlError("");
      setExpectedVersion(null);
      setUpload({ meta, data, version: ticket });
      setSpread(undefined);
      setIncludeSpread(false);
      setRange({ start: "", end: "", years: 0, strict: false });
      setError("");
      // Local CSV state is never shareable via URL — clear public query parameters cleanly.
      pushHistoryUrl("/data/", true);
    } catch (caught) {
      if (ticket === request.current) {
        setError(caught instanceof Error ? caught.message : "读取失败，请检查文件编码与格式。");
      }
    }
  }

  const activeSpread = spread ?? visible?.metadata?.spread;
  const spreadIncompatible = Boolean(activeSpread && isBlockedSpread(activeSpread, visible?.metadata?.units));
  const effectiveIncludeSpread = includeSpread && !spreadIncompatible;

  function exportCurrentCsv() {
    if (!activeSource || !visible) return;
    try {
      const out = effectiveIncludeSpread
        ? prepareWorkbenchDataset(visible, { includeSpread: true, spread })
        : visible;
      downloadCsv(`${activeSource.meta.name}_${start}_${end}.csv`, out);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "导出失败，请检查所选差值与区间。");
    }
  }

  function sendToWorkbench() {
    if (!activeSource || !visible) return;
    try {
      const payload = createDashboardTransfer(activeSource.meta, visible, {
        includeSpread: effectiveIncludeSpread || Boolean(!spreadIncompatible && visible.metadata?.spread?.columnId),
        spread,
      });
      sessionStorage.setItem("macro.workbench.csv", payload);
      window.location.assign("/workbench/?from=data");
    } catch (caught) {
      setError(caught instanceof Error
        ? caught.message
        : "会话存储不可用或空间不足，请导出 CSV 后在计量工作台导入。");
    }
  }

  const missing = activeSource
    ? Object.values(activeSource.data.missingCounts).reduce((sum, count) => sum + count, 0)
    : 0;
  const modelBlock = visible?.metadata?.modelBlock;
  const hasSpreadOption = Boolean(activeSource && activeSource.meta.columns.length >= 2 && visible?.metadata?.spread);
  const analysisKey = upload
    ? `upload-${upload.version}`
    : sourceMode === "simulation"
      ? `sim-${builtin}`
      : `official-${officialSnapshot?.snapshotId}-${officialDataset}-${usAggregation}-${cnDefinition ?? "none"}-${cnAsOf ?? "none"}`;

  const usLatestMonth = officialSnapshot?.months.at(-1);

  return (
    <div className="wrap dashboard tabular-nums" data-dragging={dragging}
      onDragOver={event => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={event => {
        event.preventDefault();
        setDragging(false);
        void importCsv(event.dataTransfer.files);
      }}>
      <header className="lab-header">
        <div>
          <p className="eyebrow">Macro Dashboard</p>
          <h1 className="editorial">宏观数据看板</h1>
        </div>
        <div className="data-actions">
          <button type="button" className="data-link" onClick={() =>
            downloadCsv("macro_template.csv", { ...datasets[0], rows: datasets[0].rows.slice(0, 6) })}>
            <FileDown size={16} strokeWidth={1.65} />示例模板
          </button>
          <input ref={fileInput} type="file" accept=".csv,text/csv" hidden aria-label="选择 CSV 文件"
            onChange={event => {
              if (event.target.files?.length) void importCsv(event.target.files);
              event.target.value = "";
            }} />
          <button type="button" className="data-import" onClick={() => fileInput.current?.click()}
            title="选择 UTF-8 CSV，或拖放文件到看板。仅在本机解析。">
            <FileUp size={17} strokeWidth={1.65} />导入 CSV<span>或拖放至此</span>
          </button>
          <button type="button" className="button-primary" disabled={!visible} onClick={exportCurrentCsv}>
            <Download size={16} strokeWidth={1.65} />导出 CSV
          </button>
        </div>
      </header>
      {error && <p className="data-error" role="alert">
        <TriangleAlert size={16} strokeWidth={1.65} />{error} 当前数据已保留。
      </p>}

      {activeUrlError && (
        <aside className="official-alert" data-tone="error" role="alert">
          <div className="official-alert-head">
            <ShieldAlert size={17} strokeWidth={1.65} />
            <strong>公开链接参数未能还原（不静默回退至教学样本）</strong>
          </div>
          <p>{activeUrlError}</p>
          <div className="official-alert-actions">
            <button type="button" className="data-link" onClick={() => chooseBuiltin(0)}>
              手动打开教学模拟看板
            </button>
            <button type="button" className="data-link" onClick={() => chooseOfficialDataset("us_treasury_history")}>
              手动打开美债历史观测试点
            </button>
          </div>
        </aside>
      )}

      <div className="data-mode-bar">
        <div className="data-switch" role="group" aria-label="数据来源模式">
          <button type="button" aria-pressed={sourceMode === "simulation" && !upload && !activeUrlError}
            onClick={() => switchSourceMode("simulation")}>
            教学模拟（6 套）
          </button>
          <button type="button" aria-pressed={sourceMode === "official" && !upload && !activeUrlError}
            onClick={() => switchSourceMode("official")}>
            历史观测（官方试点）
          </button>
        </div>
        <span className="meta">
          {sourceMode === "official" && !upload
            ? "真实官方快照与教学模拟严格分离，绝不互相替代"
            : "默认展示 6 套教学模拟样本，可切换至美债 / 中国货币历史观测试点或导入本地 CSV"}
        </span>
      </div>

      {!activeUrlError && sourceMode === "simulation" && (
        <div className="data-sources">
          <div role="group" aria-label="内置数据集">
            {macroDatasets.map((item, index) => (
              <button type="button" key={item.id} title={item.description}
                aria-pressed={!upload && macroDatasets[builtin].id === item.id} onClick={() => chooseBuiltin(index)}>
                <span>{item.name}</span><small>{item.frequency === "monthly" ? "月度" : "季度"}</small>
              </button>
            ))}
          </div>
          {upload ? (
            <button type="button" className="data-link" onClick={() => chooseBuiltin(builtin)}>
              <RotateCcw size={15} strokeWidth={1.65} />恢复内置数据
            </button>
          ) : activeSource ? (
            <p className="meta" role="status">
              <span>教学模拟</span>{activeSource.data.rows.length} 期 · {activeSource.data.columns.length} 项指标
              <span className="source-description">{activeSource.meta.description}</span>
            </p>
          ) : null}
        </div>
      )}

      {!activeUrlError && sourceMode === "official" && (
        <div className="data-sources official-sources">
          <div className="official-dataset-grid" role="group" aria-label="官方历史观测试点">
            <button type="button" aria-pressed={!upload && officialDataset === "us_treasury_history"}
              onClick={() => chooseOfficialDataset("us_treasury_history")}>
              <span><Landmark size={15} strokeWidth={1.65} />美国财政部名义平价收益率（US 10Y / 2Y）</span>
              <small>月度聚合</small>
            </button>
            <button type="button" aria-pressed={!upload && officialDataset === "cn_monetary_vintages"}
              onClick={() => chooseOfficialDataset("cn_monetary_vintages")}>
              <span><Clock size={15} strokeWidth={1.65} />中国人民银行 M1 与 M2 同比（CN 版本试点）</span>
              <small>日终版本</small>
            </button>
          </div>
          {upload && (
            <button type="button" className="data-link" onClick={() => chooseOfficialDataset(officialDataset)}>
              <RotateCcw size={15} strokeWidth={1.65} />返回历史观测试点
            </button>
          )}
          {!upload && officialLoading && (
            <p className="meta" role="status">正在读取并按 SHA-256 核验本地官方快照…</p>
          )}
          {!upload && !officialLoading && officialState?.state === "unavailable" && (
            <aside className="official-alert" data-tone="error" role="alert">
              <div className="official-alert-head">
                <ShieldAlert size={17} strokeWidth={1.65} />
                <strong>历史观测数据暂缺（不使用模拟数据替代）</strong>
              </div>
              <p>{officialState.error}</p>
              <div className="official-alert-actions">
                <button type="button" className="data-link" onClick={() => void loadOfficialSnapshot()}>
                  <RefreshCw size={14} strokeWidth={1.65} />重新读取快照
                </button>
                <button type="button" className="data-link" onClick={() => switchSourceMode("simulation")}>
                  切换至教学模拟
                </button>
              </div>
            </aside>
          )}
          {!upload && !officialLoading && officialState?.state === "stale" && (
            <aside className="official-alert" data-tone="warning" role="status">
              <div className="official-alert-head">
                <TriangleAlert size={16} strokeWidth={1.65} />
                <strong>快照状态：沿用上次已核验版本（{officialState.snapshot.snapshotId}）</strong>
              </div>
              <p>{officialState.error ?? "最新更新未通过校验，当前保留上次核验快照。"}</p>
            </aside>
          )}
          {!upload && officialSnapshot && (
            <div className="official-provenance-strip">
              <span className="official-pill">历史观测 · 本地核验快照</span>
              <span>版本 <code>{officialSnapshot.snapshotId}</code></span>
              <span>核验时间 {officialSnapshot.validatedAt.replace("T", " ").replace("Z", " UTC")}</span>
              <span>摘要 <code>{officialSnapshot.contentHash.slice(0, 12)}…</code></span>
            </div>
          )}
        </div>
      )}

      {!activeUrlError && !upload && sourceMode === "official" && officialSnapshot && officialDataset === "us_treasury_history" && (
        <section className="official-control-panel" aria-label="美国财政部平价收益率设定与覆盖">
          <div className="official-control-row">
            <div>
              <strong>月度聚合口径</strong>
              <p className="meta">按有效同日配对先算日利差再聚合；切换后重建全表、图表、导出与复现脚本。</p>
            </div>
            <div className="data-switch" role="group" aria-label="美债月度聚合口径">
              <button type="button" aria-pressed={usAggregation === "eom"} onClick={() => chooseUsAggregation("eom")}>
                月末最后有效值（eom）
              </button>
              <button type="button" aria-pressed={usAggregation === "mean"} onClick={() => chooseUsAggregation("mean")}>
                月内有效日均值（mean）
              </button>
            </div>
          </div>
          <div className="official-coverage-grid">
            <div>
              <small>有效配对覆盖</small>
              <strong>{officialSnapshot.quality.us.validPairs} 对 / {officialSnapshot.quality.us.monthCount} 个月</strong>
              <span>
                {Object.entries(officialSnapshot.quality.us.byYear).map(([yr, cnt]) => `${yr}: ${cnt}`).join(" · ")}
              </span>
            </div>
            <div>
              <small>{officialSnapshot.quality.us.partialMonth ? "最新未完月" : "最新完整月"}（{usLatestMonth?.period ?? "—"}）</small>
              <strong>
                {usLatestMonth ? `${usLatestMonth.validCount} 个有效日 · 末日 ${usLatestMonth.lastPairDate}` : "—"}
              </strong>
              <span>
                {usLatestMonth?.eom.two != null && usLatestMonth.eom.ten != null
                  ? `末日 2Y ${usLatestMonth.eom.two.toFixed(2)}% / 10Y ${usLatestMonth.eom.ten.toFixed(2)}%`
                  : "暂无配对"}
              </span>
            </div>
            <div>
              <small>月末 vs 月均对照（{usLatestMonth?.period ?? "—"}）</small>
              <strong>
                月末 {usLatestMonth?.eom.spread != null ? numberText(usLatestMonth.eom.spread, 2, true) + " bp" : "—"} ·
                月均 {usLatestMonth?.mean.spread != null ? numberText(usLatestMonth.mean.spread, 2, true) + " bp" : "—"}
              </strong>
              <span>
                {officialSnapshot.quality.us.partialMonth
                  ? `未完月截至 ${officialSnapshot.quality.us.asOf}`
                  : `数据截至 ${officialSnapshot.quality.us.asOf}`}
              </span>
            </div>
          </div>
          <p className="official-caveat">
            <Info size={14} strokeWidth={1.65} />
            <span>
              <strong>实际快照覆盖与更新说明：</strong>
              当前公开试点实收截至 <strong>{officialSnapshot.quality.us.asOf}</strong>，共{" "}
              <strong>{officialSnapshot.quality.us.monthCount} 个月</strong>（属静态人工核验快照，非自动实时拉取；与计划中的长期连续研究覆盖和常规更新周期相互区分）。
              恒定期限名义平价收益率（Par Yield）不可与利率文章表 1 的零息即期利差（+54.03 bp）直接相减评估拟合误差；
              <code>point_in_time = unverified</code>（feed updated 非公告时间），不用于严格实时回测；未独立核对完整交易日历。
            </span>
          </p>
        </section>
      )}

      {!activeUrlError && !upload && sourceMode === "official" && officialSnapshot && officialDataset === "cn_monetary_vintages" && (
        <section className="official-control-panel" aria-label="中国货币统计口径与日终截止设定">
          <div className="official-control-row">
            <div>
              <strong>1. 选择 M1 统计口径</strong>
              <p className="meta">原发布口径与 2025 新口径（含个人活期、支付机构备付金及可比回溯）严格分开，禁止跨口径拼接。</p>
            </div>
            <div className="data-switch" role="group" aria-label="M1 统计口径">
              <button type="button" aria-pressed={cnDefinition === "legacy"} onClick={() => chooseCnDefinition("legacy")}>
                原口径（legacy）
              </button>
              <button type="button" aria-pressed={cnDefinition === "m1_2025"} onClick={() => chooseCnDefinition("m1_2025")}>
                新口径含回溯（m1_2025）
              </button>
            </div>
          </div>
          <div className="official-control-row official-asof-row">
            <div>
              <strong>2. 选择北京时间日终截止日期（asOf）</strong>
              <p className="meta">仅展示该日终前已公开的版本，杜绝未来发布修订泄漏；日终可见不代表盘中已知。</p>
            </div>
            <div className="official-asof-controls">
              <label className="official-date-field">
                <span>截止日期</span>
                <input
                  type="date"
                  aria-label="北京时间日终截止日期"
                  value={cnAsOfDraft}
                  onChange={event => chooseCnAsOf(event.target.value)}
                />
              </label>
              <div className="official-asof-presets" role="group" aria-label="关键历史日终时点">
                {cnAsOfPresets.map(item => (
                  <button key={item.date} type="button" aria-pressed={cnAsOf === item.date}
                    onClick={() => chooseCnAsOf(item.date)}>
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {(!cnDefinition || !cnAsOf) ? (
            <aside className="official-prompt-box" role="status">
              <Info size={16} strokeWidth={1.65} />
              <div>
                <strong>请先确认上方 M1 统计口径与北京时间日终截止日期</strong>
                <p>
                  本试点实收 {officialSnapshot.facts.length} 条分版本事实，仅覆盖{" "}
                  <strong>{officialSnapshot.quality.cn.observationMonths.length} 个非连续观察月</strong>
                  （{officialSnapshot.quality.cn.observationMonths.join("、")}），属于静态口径对照试点（不等同于完整连续月度研究覆盖或自动更新序列），不会在未指定时点时默认暴露未来修订。
                </p>
              </div>
            </aside>
          ) : cnView ? (
            <div className="cn-vintage-board">
              <div className="cn-vintage-summary">
                <span>
                  共 <strong>{officialSnapshot.facts.length} 条版本事实</strong>，对应{" "}
                  <strong>{cnView.rows.length} 个非连续观察月</strong>（{cnView.rows.map(r => r.period).join("、")}），
                  不可当作 {officialSnapshot.facts.length} 个连续月度样本。当前为静态试点，计划中的长期覆盖与定期更新尚未实现。
                </span>
                <span className="cn-block-pill">{cnView.modelBlock}</span>
              </div>
              <div className="cn-vintage-list">
                {cnView.rows.map(row => (
                  <div key={row.period} className="cn-vintage-group">
                    {row.gap && (
                      <div className="cn-break-notice" role="note">
                        <TriangleAlert size={14} strokeWidth={1.65} />
                        <span>时间中断提示：此前至 {row.period} 之间缺失 {row.gap.count} 个观察月（{row.gap.start} 至 {row.gap.end} 暂未收录），图表断开且禁止跨中断连线或环比。</span>
                      </div>
                    )}
                    <article className="cn-vintage-card" data-available={row.spread !== null}>
                      <div className="cn-card-top">
                        <h3>{row.period}</h3>
                        <span className="cn-status-pill" data-status={row.qualityFlag}>
                          {row.spread !== null
                            ? `已公开（北京时间 ${row.availableBy} 日终）`
                            : row.qualityFlag === "not_yet_published" ? "截至所选日终暂未公布" : "当前口径未收录"}
                        </span>
                      </div>
                      {row.spread === null ? (
                        <p className="cn-unavailable-note">
                          按北京时间 {cnAsOf} 日终不可见该期「{cnDefinition === "legacy" ? "原口径" : "新口径含回溯"}」完整配对值（暂未公布），不提前展示后续披露版本。
                        </p>
                      ) : (
                        <>
                          <dl className="cn-card-metrics">
                            <div>
                              <dt>M1 同比（{row.m1?.definition === "legacy" ? "原口径" : "新口径"}）</dt>
                              <dd>{row.m1 ? `${row.m1.value.toFixed(1)}%` : "—"}</dd>
                              <dd className="meta">版本 {row.m1?.vintage} · 日终 {row.m1?.availableBy}</dd>
                            </div>
                            <div>
                              <dt>M2 同比（标准口径）</dt>
                              <dd>{row.m2 ? `${row.m2.value.toFixed(1)}%` : "—"}</dd>
                              <dd className="meta">版本 {row.m2?.vintage} · 日终 {row.m2?.availableBy}</dd>
                            </div>
                            <div>
                              <dt>M1 − M2 增速差</dt>
                              <dd data-negative={row.spread < 0}><strong>{numberText(row.spread, 1, true)}</strong> 个百分点</dd>
                              <dd className="meta">同日终可见配对</dd>
                            </div>
                            {row.change !== null && row.gapChange !== null && (
                              <div>
                                <dt>较可比上月变化（同口径）</dt>
                                <dd><strong>{numberText(row.change, 1, true)}</strong> 个百分点</dd>
                                <dd className="meta">
                                  绝对差距{row.gapChange > 0 ? "扩大" : row.gapChange < 0 ? "收窄" : "不变"} {Math.abs(row.gapChange).toFixed(1)} 个百分点
                                </dd>
                              </div>
                            )}
                          </dl>
                          {row.counterexample && (
                            <p className="cn-counterexample" role="note">
                              <TriangleAlert size={14} strokeWidth={1.65} />
                              <span>{row.counterexample}</span>
                            </p>
                          )}
                          <div className="cn-evidence-links">
                            {row.m1 && (
                              <>
                                <a href={row.m1.sourceUrl} target="_blank" rel="noopener noreferrer">
                                  M1 官方来源 <ArrowUpRight size={13} strokeWidth={1.65} />
                                </a>
                                <a href={row.m1.dateEvidenceUrl} target="_blank" rel="noopener noreferrer">
                                  公告日期留证 <ArrowUpRight size={13} strokeWidth={1.65} />
                                </a>
                                <span className="meta">人工复核日（非公告时间）：{row.m1.reviewedOn}</span>
                              </>
                            )}
                          </div>
                        </>
                      )}
                    </article>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </section>
      )}

      {upload && (
        <div className="data-feedback" role="status">
          <strong>{upload.meta.name}</strong>　日期列 {upload.data.dateColumn} · {upload.data.rows.length} 期 · {upload.data.columns.length} 个数值列 · 缺失 {missing} 个单元格
          <p className="meta">本地导入 CSV 仅限当前浏览器会话，已清空公开分享参数，无法通过地址栏链接恢复。</p>
          {upload.data.metadata?.verifiedAgainstSnapshot ? (
            <p className="upload-verified-note">
              <CheckCircle2 size={14} strokeWidth={1.65} />
              已与本地官方快照（{upload.data.metadata.snapshotId}）内容摘要核对一致；导入文件仍保留「用户导入」身份。
            </p>
          ) : upload.data.metadata?.claimedSource ? (
            <p className="upload-claimed-note">
              <TriangleAlert size={14} strokeWidth={1.65} />
              文件声明来源「{upload.data.metadata.claimedSource}」（未经核对），按「用户导入」处理。
            </p>
          ) : null}
          {Boolean(upload.data.ignoredColumns?.length) && <p>已略过非数值列　{upload.data.ignoredColumns?.join("、")}</p>}
          <p>已在本地解析　{upload.data.columns.join("、")}</p>
        </div>
      )}

      {activeSource && visible && (
        <>
          {(upload || visible.audit.wasUnsorted || visible.audit.before.gapCount > 0 || visible.audit.alignmentLoss > 0) && (
            <TimeAuditBanner
              audit={visible.audit}
              columns={visible.columns}
              columnLabels={Object.fromEntries(activeSource.meta.columns.map(c => [c.key, c.label]))}
              scopeLabel="当前筛选区间（全部数值列对齐）"
            />
          )}
          <div className="data-range">
            <div className="data-dates">
              <CalendarDays size={16} strokeWidth={1.65} />
              <select aria-label="起始日期" value={start}
                onChange={event => handleRangeChange(event.target.value, end, -1)}>
                {rows.map(({ date }, i) => <option key={i} disabled={i > endIndex}>{date}</option>)}
              </select>
              <span>至</span>
              <select aria-label="结束日期" value={end}
                onChange={event => handleRangeChange(start, event.target.value, -1)}>
                {rows.map(({ date }, i) => <option key={i} disabled={i < startIndex}>{date}</option>)}
              </select>
            </div>
            <div className="data-switch" role="group" aria-label="快捷区间">
              {[0, 5, 3, 1].map(years => (
                <button type="button" key={years} aria-pressed={range.years === years}
                  onClick={() => handleRangeChange(recentStartDate(rows, years), rows.at(-1)?.date ?? "", years)}>
                  {years ? `近 ${years} 年` : "全部"}
                </button>
              ))}
            </div>
            <div className="data-transfer ml-auto">
              {hasSpreadOption && (
                <label
                  className="data-transfer-check"
                  title={spreadIncompatible
                    ? "当前两列量纲不同，默认禁止将异量纲原值差值送入建模工作台"
                    : "勾选后在导出 CSV 与送入工作台时附带当前差值派生列"}
                >
                  <input
                    type="checkbox"
                    checked={effectiveIncludeSpread}
                    disabled={spreadIncompatible}
                    onChange={event => setIncludeSpread(event.target.checked)}
                  />
                  <span>{spreadIncompatible ? "异量纲差值已禁止入模" : "同时带入当前差值"}</span>
                </label>
              )}
              <button
                type="button"
                className="data-link"
                disabled={Boolean(modelBlock)}
                title={modelBlock ?? (effectiveIncludeSpread ? "带入当前区间的全部数值列及当前差值列" : "带入当前区间的全部数值列")}
                onClick={sendToWorkbench}
              >
                送入计量工作台 <ArrowRight size={15} strokeWidth={1.65} />
              </button>
            </div>
          </div>
          {modelBlock && (
            <p className="data-model-block" role="note">
              <TriangleAlert size={14} strokeWidth={1.65} />{modelBlock}
            </p>
          )}
          <Analysis
            key={analysisKey}
            meta={activeSource.meta}
            rows={visible.rows}
            metadata={visible.metadata}
            dataset={visible}
            onSpreadChange={handleSpreadChange}
            includeSpread={effectiveIncludeSpread}
            breakBeforeDates={upload || sourceMode === "official" ? cnBreakDates : undefined}
          />
        </>
      )}
    </div>
  );
}
