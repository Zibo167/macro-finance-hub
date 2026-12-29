import type { MacroDataset, MacroRow } from "../quant/csv";
import type { DatasetMeta } from "../quant/datasets";
import { normalizeMetadata } from "../quant/metadata";
import { auditTimeIndex } from "../quant/timeIndex";
import type { PrivateComparisonResult, PrivateSeriesDetail } from "./types";

type PrivateRow = MacroRow & { obsDates: Record<string, string | null> };
export type PrivateWorkbenchSource = {
  key: string;
  meta: DatasetMeta;
  data: Omit<MacroDataset, "rows"> & { rows: PrivateRow[] };
};

let sequence = 0;

/**
 * Pass the result directly to ModelPanel as source, with key={source.key}.
 * The observation period drives the model calendar. obsDates keeps each leg's
 * original date, including the last usable trading date of an aggregated month.
 * For raw_overlay, request one independent source per code.
 */
export function toPrivateWorkbenchSource(
  input: PrivateComparisonResult | PrivateSeriesDetail, overlayCode?: string,
): PrivateWorkbenchSource {
  const comparison = "series" in input ? input : null;
  const overlay = comparison?.align === "raw_overlay";
  const series = "series" in input ? input.series : [input];
  const selected = overlay && overlayCode ? series.filter(item => item.meta.code === overlayCode) : series;
  if (overlay && selected.length !== 1) throw new Error("独立日期轴请逐项送入工作台，或先指定月末对齐。");
  if (!selected.length || selected.some(({ meta }) => meta.sourceKind !== "private" || meta.pointInTimeReady !== false)) {
    throw new Error("私人序列来源或时间口径不符。");
  }
  const codes = selected.map(({ meta }) => meta.code);
  const dates = selected.map(({ observations }) => new Map(observations.map(p => [p.period, p.obsDate])));
  const axis = comparison && !overlay ? comparison.rows : selected[0].observations.map(point => ({
    period: point.period, values: { [codes[0]]: point.value },
  }));
  const monthly = comparison?.align === "monthly_eom";
  if (comparison?.align === "exact" && new Set(selected.map(({ meta }) => meta.frequency)).size > 1) {
    const onlyDated = selected.every(({ meta }) => meta.frequency === "D" || meta.frequency === "W");
    if (!onlyDated) throw new Error("观察期格式不同，请先按月末对齐，或使用独立日期轴。");
  }

  const rows: PrivateRow[] = axis.map(({ period, values }) => ({
    date: period,
    values: Object.fromEntries(codes.map(code => [code, values[code] ?? null])),
    obsDates: Object.fromEntries(codes.map((code, i) => [code, dates[i].get(period) ?? null])),
  }));
  const audit = auditTimeIndex(rows, codes);
  if (audit.wasUnsorted || audit.duplicates.length) throw new Error("私人序列观察期重复或顺序异常。");

  const normalized = comparison?.normalized ?? false;
  const description = [...new Set([
    "仅供本人事后研究，缺口不插补，历史实时可得性未经验证。",
    ...selected.flatMap(({ meta }) => meta.caveats), ...(comparison?.warnings ?? []),
  ])].join(" ");
  const name = selected.map(({ meta }) => meta.name).join(" · ");
  const columns: DatasetMeta["columns"] = selected.map(({ meta }, index) => ({
    key: meta.code, label: meta.name, unit: normalized ? "基期=100" : meta.unit,
    digits: 4, axis: index === 1 ? "right" : "left",
  }));
  const meta: DatasetMeta = {
    id: "private", sourceKind: "private", name, description, path: "", dateColumn: "period", columns,
    frequency: monthly || audit.frequency === "monthly" ? "monthly"
      : audit.frequency === "quarterly" ? "quarterly" : "custom",
    defaultSeries: codes.slice(0, 4), defaultSpread: null,
  };
  const metadata = normalizeMetadata({
    kind: "private", sourceKind: "private", point_in_time: "unverified",
    label: "私人研究 · " + name, source: "Choice 私人快照", version: "v3",
    provider: [...new Set(selected.map(({ meta }) => meta.provider))].join("、"),
    parameters: { align: comparison?.align ?? "original", normalized: Number(normalized),
      frequency: selected.map(({ meta }) => meta.frequency).join(",") },
    units: Object.fromEntries(columns.map(column => [column.key, column.unit])),
    transformation: (monthly ? "日周频按月取末个有效观测，季度仅列季末月" : "保留原观察期") +
      (normalized ? "，首个非空非零值为 100" : "，保留原值"),
    assumptions: description, observationDate: null,
    sample: rows.length ? { start: rows[0].date, end: rows[rows.length - 1].date, count: rows.length } : null,
  });
  return {
    key: "private-" + ++sequence, meta,
    data: {
      sourceKind: "private", dateColumn: "period", columns: codes, rows, audit, metadata,
      missingCounts: Object.fromEntries(codes.map(code => [code, audit.missingByColumn[code].length])),
    },
  };
}
