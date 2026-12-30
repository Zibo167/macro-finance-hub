import {
  computeSeriesStats, filterRowsByDateRange, selectDataset, type MacroDataset, type MacroRow,
} from "../quant/csv";
import {
  auditTimeIndex, prepareTimeSeries, type CalendarOptions, type GapStrategy, type TimeInterval,
} from "../quant/timeIndex";
import type { ModelData, Transform } from "./types";

export type SampleOptions = {
  startDate?: string;
  endDate?: string;
  /** Apply to the preview only. The model always receives the untransformed observations. */
  transform?: "level" | Transform;
  calendar?: CalendarOptions;
};

function summarize(rows: MacroRow[], columns: string[], transform: "level" | Transform) {
  const byColumn = Object.fromEntries(columns.map(key => [
    key, computeSeriesStats(rows.map(row => row.values[key])),
  ]));
  return {
    ...byColumn[columns[0]], byColumn, transform,
    start: rows[0]?.date ?? null, end: rows.at(-1)?.date ?? null,
  };
}

type SegmentStats = { interval: TimeInterval; stats: ReturnType<typeof summarize> };

function logReturns(rows: MacroRow[], columns: string[]): MacroRow[] {
  if (rows.some(row => columns.some(key => row.values[key]! <= 0))) {
    throw new RangeError("对数收益要求全部观测值大于零，请改用一阶差分。");
  }
  return rows.slice(1).map(({ date, values }, i) => ({
    date,
    values: Object.fromEntries(columns.map(key => [
      key, 100 * (Math.log(values[key]!) - Math.log(rows[i].values[key]!)),
    ])),
  }));
}

// Summaries use complete cases for the current columns only. A segmented total describes
// adjacent differences; never hand that concatenation to a model as a continuous series.
function preview(
  data: MacroDataset,
  columns: string[],
  strategy?: GapStrategy,
  transform: "level" | Transform = "level",
  calendar?: CalendarOptions,
) {
  const raw = data.rows.filter(row => columns.every(key => Number.isFinite(row.values[key])));
  const rawStats = summarize(raw, columns, "level");
  const segments: SegmentStats[] = [];
  try {
    if (data.metadata?.modelBlock) throw new Error(data.metadata.modelBlock);
    const selection = prepareTimeSeries(data.rows, columns, strategy, calendar);
    const { audit, rows, intervals, differenceSegments } = selection;
    const mode = strategy === "segmented-diff" ? "diff" : transform;
    if (strategy === "segmented-diff") {
      differenceSegments.forEach((changes, i) => {
        segments.push({ interval: intervals[i], stats: summarize(changes, columns, "diff") });
      });
    }
    const input = mode === "level" ? rows : mode === "diff" ? differenceSegments.flat() : logReturns(rows, columns);
    return { audit, rawStats, effectiveStats: summarize(input, columns, mode), segments, blockReason: null };
  } catch (error) {
    return {
      audit: auditTimeIndex(data.rows, columns, calendar), rawStats, effectiveStats: null, segments,
      blockReason: error instanceof Error ? error.message : "样本校验未通过。",
    };
  }
}

// Keep the original rows, including null cells. Python must be able to repeat both audits.
export function modelData(
  data: MacroDataset, columns: string[], gapStrategy?: GapStrategy, options: SampleOptions = {},
) {
  if (columns.some(key => !data.columns.includes(key))) throw new Error("所选变量不在数据集中。");
  if (options.startDate || options.endDate) {
    data = selectDataset(data, filterRowsByDateRange(data, options.startDate, options.endDate));
  }
  const calendar = options.calendar;
  const stats = preview(data, columns, gapStrategy, options.transform, calendar);
  stats.audit.wasUnsorted ||= data.audit.wasUnsorted;
  const payload: ModelData = {
    dates: data.rows.map(row => row.date), columns,
    values: data.rows.map(row => columns.map(key => row.values[key])),
    gapStrategy, sourceWasUnsorted: stats.audit.wasUnsorted,
    ...(calendar ? { calendar } : {}),
  };
  if (data.metadata) {
    const { units, spread } = data.metadata;
    const derived = spread?.columnId && columns.includes(spread.columnId);
    const unitKeys = derived ? [...columns, spread.left, spread.right] : columns;
    if (derived) payload.spreadInputs = data.rows.map(({ values }) => [values[spread.left], values[spread.right]]);
    payload.metadata = {
      ...data.metadata,
      units: Object.fromEntries(unitKeys.map(key => [key, units[key] ?? ""])),
      spread: derived || (spread && columns.includes(spread.left) && columns.includes(spread.right)) ? spread : undefined,
    };
  }
  return { payload, ...stats };
}

export function selectionComment(payload: ModelData): string {
  if (payload.metadata?.modelBlock) return "# 来源样本不足，未选用建模区间";
  const { dates, columns, values, gapStrategy, calendar } = payload;
  const rows: MacroRow[] = dates.map((date, i) => ({
    date, values: Object.fromEntries(columns.map((key, j) => [key, values[i]?.[j] ?? null])),
  }));
  try {
    const { strategy, intervals, audit } = prepareTimeSeries(rows, columns, gapStrategy, calendar);
    const calTag = audit.observationOrderUsed ? " · 按交易日观测顺序（交易日历待核）" : "";
    return "# 处理策略 " + strategy + calTag + " · 实际区间 " +
      intervals.map(s => s.start + " 至 " + s.end + "（" + s.count + " 期）").join("、");
  } catch {
    // Invalid raw requests remain reproducible. The script repeats validation and reports the cause.
    return "# 未通过样本校验，未选用建模区间";
  }
}
