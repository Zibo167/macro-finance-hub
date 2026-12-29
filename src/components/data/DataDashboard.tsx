"use client";

import { useMemo, useRef, useState } from "react";
import { ArrowRight, CalendarDays, Download, FileDown, FileUp, RotateCcw, TriangleAlert } from "lucide-react";
import {
  filterRowsByDateRange, parseMacroCsv, recentStartDate, selectDataset, serializeDatasetToCsv, type MacroDataset,
} from "@/lib/quant/csv";
import { annotateDataset, describeUpload, macroDatasets, type DatasetMeta } from "@/lib/quant/datasets";
import type { SpreadDefinition } from "@/lib/quant/metadata";
import { TimeAuditBanner } from "@/components/ui/TimeAuditBanner";
import { Analysis } from "./Analysis";

type Source = { meta: DatasetMeta; data: MacroDataset };

function downloadCsv(name: string, data: MacroDataset) {
  const csv = new Blob(["\uFEFF", serializeDatasetToCsv(data)], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(csv);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function DataDashboard({ datasets }: { datasets: MacroDataset[] }) {
  const [builtin, setBuiltin] = useState(0);
  const [upload, setUpload] = useState<(Source & { version: number }) | null>(null);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const source = upload ?? { meta: macroDatasets[builtin], data: datasets[builtin] };
  const { meta, data } = source;
  const [range, setRange] = useState({ start: "", end: "", years: 0 });
  const [spread, setSpread] = useState<SpreadDefinition>();
  const start = range.start || data.rows[0].date;
  const end = range.end || data.rows[data.rows.length - 1].date;
  const startIndex = data.rows.findIndex(row => row.date === start);
  const endIndex = data.rows.findIndex(row => row.date === end);
  const visible = useMemo(() => {
    const metadata = data.metadata && spread ? { ...data.metadata, spread } : data.metadata;
    return selectDataset({ ...data, metadata }, filterRowsByDateRange(data, start, end));
  }, [data, start, end, spread]);

  function choose(index: number) {
    request.current++;
    setBuiltin(index);
    if (upload || index !== builtin) setSpread(undefined);
    setUpload(null);
    setError("");
    setRange({ start: "", end: "", years: 0 });
  }

  async function importCsv(files: FileList) {
    const ticket = ++request.current;
    if (files.length !== 1 || !/\.csv$/i.test(files[0].name)) {
      setError("请一次选择或拖入一个 .csv 文件。");
      return;
    }
    const file = files[0];
    try {
      const parsed = parseMacroCsv(await file.text());
      if (ticket !== request.current) return;
      const meta = describeUpload(file.name, parsed);
      setUpload({ meta, data: annotateDataset(parsed, meta), version: ticket });
      setSpread(undefined);
      setRange({ start: "", end: "", years: 0 });
      setError("");
    } catch (caught) {
      if (ticket === request.current) {
        setError(caught instanceof Error ? caught.message : "读取失败，请检查文件编码与格式。");
      }
    }
  }

  const missing = Object.values(data.missingCounts).reduce((sum, count) => sum + count, 0);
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
          <button type="button" className="button-primary"
            onClick={() => downloadCsv(`${meta.name}_${start}_${end}.csv`, visible)}>
            <Download size={16} strokeWidth={1.65} />导出 CSV
          </button>
        </div>
      </header>
      {error && <p className="data-error" role="alert">
        <TriangleAlert size={16} strokeWidth={1.65} />{error} 当前数据已保留。
      </p>}
      <div className="data-sources">
        <div role="group" aria-label="内置数据集">
          {macroDatasets.map((item, index) => (
            <button type="button" key={item.id} title={item.description}
              aria-pressed={meta.id === item.id} onClick={() => choose(index)}>
              <span>{item.name}</span><small>{item.frequency === "monthly" ? "月度" : "季度"}</small>
            </button>
          ))}
        </div>
        {upload ? (
          <button type="button" className="data-link" onClick={() => choose(builtin)}>
            <RotateCcw size={15} strokeWidth={1.65} />恢复内置数据
          </button>
        ) : (
          <p className="meta" role="status">
            <span>教学模拟</span>{data.rows.length} 期 · {data.columns.length} 项指标
            <span className="source-description">{meta.description}</span>
          </p>
        )}
      </div>
      {upload && <div className="data-feedback" role="status">
        <strong>{meta.name}</strong>　日期列 {data.dateColumn} · {data.rows.length} 期 · {data.columns.length} 个数值列 · 缺失 {missing} 个单元格
        {Boolean(data.ignoredColumns?.length) && <p>已略过非数值列　{data.ignoredColumns?.join("、")}</p>}
        <p>已在本地解析　{data.columns.join("、")}</p>
      </div>}
      {(upload || visible.audit.wasUnsorted || visible.audit.before.gapCount > 0 || visible.audit.alignmentLoss > 0) && (
        <TimeAuditBanner
          audit={visible.audit}
          columns={visible.columns}
          columnLabels={Object.fromEntries(meta.columns.map(c => [c.key, c.label]))}
          scopeLabel="当前筛选区间（全部数值列对齐）"
        />
      )}
      <div className="data-range">
        <div className="data-dates">
          <CalendarDays size={16} strokeWidth={1.65} />
          <select aria-label="起始日期" value={start}
            onChange={event => setRange({ start: event.target.value, end, years: -1 })}>
            {data.rows.map(({ date }, i) => <option key={i} disabled={i > endIndex}>{date}</option>)}
          </select>
          <span>至</span>
          <select aria-label="结束日期" value={end}
            onChange={event => setRange({ start, end: event.target.value, years: -1 })}>
            {data.rows.map(({ date }, i) => <option key={i} disabled={i < startIndex}>{date}</option>)}
          </select>
        </div>
        <div className="data-switch" role="group" aria-label="快捷区间">
          {[0, 5, 3, 1].map(years => (
            <button type="button" key={years} aria-pressed={range.years === years}
              onClick={() => setRange({ start: recentStartDate(data.rows, years), end: "", years })}>
              {years ? `近 ${years} 年` : "全部"}
            </button>
          ))}
        </div>
        <button type="button" className="data-link ml-auto" title="带入当前区间的全部数值列" onClick={() => {
          try {
            sessionStorage.setItem("macro.workbench.csv", JSON.stringify({
              name: meta.name, id: meta.id, csv: serializeDatasetToCsv(visible),
            }));
            window.location.assign("/workbench/?from=data");
          } catch {
            setError("会话存储不可用或空间不足，请导出 CSV 后在计量工作台导入。");
          }
        }}>
          送入计量工作台 <ArrowRight size={15} strokeWidth={1.65} />
        </button>
      </div>
      <Analysis key={upload ? `upload-${upload.version}` : builtin} meta={meta} rows={visible.rows}
        metadata={visible.metadata} dataset={visible} onSpreadChange={setSpread} />
    </div>
  );
}
