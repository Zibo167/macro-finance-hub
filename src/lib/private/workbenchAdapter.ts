import type { MacroDataset, MacroRow } from "../quant/csv";
import type { DatasetMeta } from "../quant/datasets";
import { normalizeMetadata } from "../quant/metadata";
import { auditTimeIndex, type CalendarOptions, type TimeFrequency } from "../quant/timeIndex";
import type {
  PrivateAlignment, PrivateBaseMode, PrivateColumnTransformMeta, PrivateComparisonResult,
  PrivateCutoffMode, PrivateEomMode, PrivateFrequency, PrivateSeriesDetail,
  PrivateSnapshotProvenance, PrivateTransformMode,
} from "./types";

type PrivateRow = MacroRow & { obsDates: Record<string, string | null> };

export type PrivateWorkbenchOrigin = {
  kind: "detail" | "comparison" | "overlay" | "loader";
  codes: string[];
  align: PrivateAlignment | "original";
  cutoffMode: PrivateCutoffMode;
  start?: string;
  end?: string;
  transform: PrivateTransformMode;
  baseMode?: PrivateBaseMode;
  basePeriod?: string;
  eomMode?: PrivateEomMode;
  excludeIncompleteMonth?: boolean;
  nativeFrequencies: Record<string, PrivateFrequency>;
  columnMeta?: Record<string, PrivateColumnTransformMeta>;
  snapshot?: PrivateSnapshotProvenance;
};

export type PrivateWorkbenchSource = {
  key: string;
  meta: DatasetMeta;
  data: Omit<MacroDataset, "rows"> & { rows: PrivateRow[] };
  calendar: CalendarOptions;
  origin: PrivateWorkbenchOrigin;
};

let sequence = 0;

function nativeToTimeFrequency(freq: PrivateFrequency): TimeFrequency {
  if (freq === "D") return "market_day";
  if (freq === "W") return "weekly";
  if (freq === "Q") return "quarterly";
  return "monthly";
}

/**
 * Pass the result directly to ModelPanel as source, with key={source.key}.
 * The observation period drives the model calendar. obsDates keeps each leg's
 * original date, including the last usable trading date of an aggregated month.
 * For raw_overlay, request one independent source per code.
 */
export function toPrivateWorkbenchSource(
  input: PrivateComparisonResult | PrivateSeriesDetail,
  overlayCode?: string,
  context?: Partial<Pick<
    PrivateWorkbenchOrigin,
    "kind" | "cutoffMode" | "start" | "end" | "baseMode" | "basePeriod" | "eomMode" | "excludeIncompleteMonth"
  >>,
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

  const nativeFrequencies = Object.fromEntries(
    selected.map(({ meta }) => [meta.code, meta.frequency]),
  ) as Record<string, PrivateFrequency>;
  const distinctFreqs = [...new Set(selected.map(({ meta }) => meta.frequency))];

  const calendar: CalendarOptions = {
    columnFrequencies: nativeFrequencies,
    ...(!monthly && distinctFreqs.length === 1
      ? {
        frequency: nativeToTimeFrequency(distinctFreqs[0]),
        calendarStatus: distinctFreqs[0] === "D" ? "unverified" : "verified",
      }
      : {}),
  };

  const rows: PrivateRow[] = axis.map(({ period, values }) => ({
    date: period,
    values: Object.fromEntries(codes.map(code => [code, values[code] ?? null])),
    obsDates: Object.fromEntries(codes.map((code, i) => [code, dates[i].get(period) ?? null])),
  }));
  const audit = auditTimeIndex(rows, codes, calendar);
  if (audit.wasUnsorted || audit.duplicates.length) throw new Error("私人序列观察期重复或顺序异常。");

  const transform: PrivateTransformMode = comparison?.transform ?? (comparison?.normalized ? "index100" : "raw");
  const normalized = transform === "index100";
  const colMetaMap = comparison?.columnMeta;
  const cutoffMode = input.cutoffMode ?? input.cutoffMeta?.mode ?? context?.cutoffMode ?? "strict_obs_date";
  if ((context?.cutoffMode && context.cutoffMode !== cutoffMode)
    || (input.cutoffMeta && input.cutoffMeta.mode !== cutoffMode)) {
    throw new Error("返回的样本截止口径与请求不一致，请重新载入。");
  }
  const snapshot = input.snapshot;
  const baseMode = transform === "raw" ? undefined : comparison?.baseMode ?? context?.baseMode ?? "first_valid";
  const basePeriod = baseMode === "custom"
    ? context?.basePeriod ?? colMetaMap?.[codes[0]]?.requestedBasePeriod ?? undefined : undefined;
  const eomMode = monthly ? comparison.eomMode ?? context?.eomMode ?? "independent_eom" : undefined;
  const excludeIncompleteMonth = monthly
    ? comparison.excludeIncompleteMonth ?? context?.excludeIncompleteMonth ?? false : undefined;
  const cutoffDesc = cutoffMode === "calendar_period_overlap"
    ? "日历期间重叠浏览（非严格观察日截断）"
    : "严格观察日期截断（未知观察日采用保守期间边界；仍不代表实时发布可得）";

  const transformDesc = transform === "index100"
    ? "基期指数（=100，未差分）"
    : transform === "delta"
      ? "较基期变化（保留原单位，未差分）"
      : "保留原值（未差分）";

  const description = [...new Set([
    "仅供本人事后研究，缺口不插补，历史实时可得性未经验证（point_in_time_ready = 0）。",
    `截断口径：${cutoffDesc}。`,
    ...selected.flatMap(({ meta }) => meta.caveats),
    ...(input.warnings ?? []),
  ])].join(" ");
  const name = selected.map(({ meta }) => meta.name).join(" · ");
  const columns: DatasetMeta["columns"] = selected.map(({ meta }, index) => {
    const cm = colMetaMap?.[meta.code];
    const displayUnit = cm?.displayUnit
      ?? (transform === "index100" ? "基期=100" : transform === "delta" ? (meta.unit === "%" ? "个百分点" : meta.unit) : meta.unit);
    return {
      key: meta.code,
      label: meta.name,
      unit: displayUnit,
      digits: 4,
      axis: index === 1 ? "right" : "left",
    };
  });
  const meta: DatasetMeta = {
    id: "private", sourceKind: "private", name, description, path: "", dateColumn: "period", columns,
    frequency: monthly || audit.frequency === "monthly" ? "monthly"
      : audit.frequency === "quarterly" ? "quarterly" : "custom",
    defaultSeries: codes.slice(0, 4), defaultSpread: null,
  };

  const baseSummary = colMetaMap
    ? selected
      .map(({ meta: m }) => {
        const bp = colMetaMap[m.code]?.basePeriod;
        return bp ? `${m.code}@${bp}` : null;
      })
      .filter(Boolean)
      .join(",")
    : "";

  const versionLabel = snapshot?.snapshotId
    ? `${snapshot.snapshotId}${snapshot.contentDigest ? `@${snapshot.contentDigest.slice(0, 12)}` : ""}`
    : "v3";

  const metadata = normalizeMetadata({
    kind: "private", sourceKind: "private", point_in_time: "unverified",
    label: "私人研究 · " + name, source: "Choice 私人快照", version: versionLabel,
    ...(snapshot?.snapshotId ? { snapshotId: snapshot.snapshotId } : {}),
    ...(snapshot?.contentDigest ? { contentHash: snapshot.contentDigest } : {}),
    retrievedAt: snapshot?.extractedAt ?? null,
    provider: [...new Set(selected.map(({ meta }) => meta.provider))].join("、"),
    parameters: {
      align: comparison?.align ?? "original",
      cutoffMode,
      ...(snapshot ? { snapshotId: snapshot.snapshotId, extractedAt: snapshot.extractedAt } : {}),
      ...(snapshot?.contentDigest ? { snapshotDigest: snapshot.contentDigest } : {}),
      normalized: Number(normalized),
      transform,
      frequency: selected.map(({ meta }) => meta.frequency).join(","),
      ...(baseMode ? { baseMode } : {}),
      ...(basePeriod ? { basePeriod } : {}),
      ...(baseSummary ? { basePeriods: baseSummary } : {}),
      ...(context?.start ? { filterStart: context.start } : {}),
      ...(context?.end ? { filterEnd: context.end } : {}),
      ...(eomMode ? {
        eomMode,
        excludeIncompleteMonth: Number(excludeIncompleteMonth),
      } : {}),
    },
    units: Object.fromEntries(columns.map(column => [column.key, column.unit])),
    transformation: (monthly
      ? eomMode === "last_common_date"
        ? "日周频按月取最后共同观测日，季度仅列季末月"
        : "日周频按月取各列末个有效观测，季度仅列季末月"
      : "保留原观察期") +
      "，" + cutoffDesc + "，" + transformDesc,
    assumptions: description, observationDate: null,
    sample: rows.length ? { start: rows[0].date, end: rows[rows.length - 1].date, count: rows.length } : null,
  });

  const origin: PrivateWorkbenchOrigin = {
    kind: context?.kind ?? (overlay ? "overlay" : comparison ? "comparison" : "detail"),
    codes: [...codes],
    align: comparison && !overlay ? comparison.align : "original",
    cutoffMode,
    start: context?.start,
    end: context?.end,
    transform,
    baseMode,
    basePeriod,
    eomMode,
    excludeIncompleteMonth,
    nativeFrequencies,
    columnMeta: colMetaMap,
    snapshot,
  };

  return {
    key: "private-" + ++sequence,
    meta,
    calendar,
    origin,
    data: {
      sourceKind: "private", dateColumn: "period", columns: codes, rows, audit, metadata,
      missingCounts: Object.fromEntries(codes.map(code => [code, audit.missingByColumn[code].length])),
    },
  };
}
