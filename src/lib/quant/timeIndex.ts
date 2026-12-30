import type { MacroRow } from "./csv";

export type TimeFrequency = "annual" | "quarterly" | "monthly" | "weekly" | "market_day" | "daily";
export type GapStrategy = "longest-contiguous" | "segmented-diff";
export type TimeInterval = { start: string; end: string; count: number };

export type CalendarOptions = {
  /** Explicit frequency from indicator metadata (e.g., weekly, market_day, quarterly). */
  frequency?: TimeFrequency;
  /** Verified market trading calendar dates (YYYY-MM-DD) when available. */
  expectedTradingDays?: readonly string[];
  /** Whether trading calendar is verified against official market holidays. */
  calendarStatus?: "verified" | "unverified";
  /** Explicit user opt-in for observation-order continuity when market_day calendar is unverified. */
  observationOrder?: boolean;
  /** Native per-column metadata frequency (D/W/M/Q) for mixed monthly_eom datasets. */
  columnFrequencies?: Record<string, "D" | "W" | "M" | "Q">;
};

type IndexSummary = {
  start: string | null;
  end: string | null;
  count: number;
  gapCount: number;
  /** First 1,000 calendar gaps. gapCount includes every missing period. */
  gaps: string[];
};

export type TimeIndexAudit = {
  frequency: TimeFrequency | null;
  wasUnsorted: boolean;
  duplicates: { date: string; rows: MacroRow[] }[];
  before: IndexSummary;
  after: IndexSummary;
  missingByColumn: Record<string, string[]>;
  trimmedStart: number;
  trimmedEnd: number;
  /** Rows removed for incomplete selected columns, including trimmed endpoints. */
  alignmentLoss: number;
  /** Finite observations lost solely because another selected column is missing. */
  alignmentLossByColumn: Record<string, number>;
  segments: TimeInterval[];
  calendarStatus?: "verified" | "unverified";
  calendarNote?: string;
  structuralEmptyMonths?: number;
  dateOffsetCount?: number;
  observationOrderUsed?: boolean;
  mixedQuarterMonthlyBlock?: string;
};

export class TimeIndexConflictError extends Error {
  readonly duplicates: TimeIndexAudit["duplicates"];

  constructor(duplicates: TimeIndexAudit["duplicates"]) {
    const details = duplicates.map(({ date, rows }) =>
      date + " " + rows.map(row => JSON.stringify(row.values)).join(" 与 "));
    super("重复日期，需先核对冲突数值并处理重复记录。" + details.join("；"));
    this.name = "TimeIndexConflictError";
    this.duplicates = duplicates;
  }
}

export function lastDay(year: number, month: number) {
  // Date.UTC interprets years 0–99 as 1900–1999.
  return new Date(Date.UTC(year < 100 ? year + 400 : year, month, 0)).getUTCDate();
}

function twoDigits(value: number) {
  return String(value).padStart(2, "0");
}

export function isoDate(year: number, month: number, day: number) {
  return [String(year).padStart(4, "0"), twoDigits(month), twoDigits(day)].join("-");
}

const dayMs = 86_400_000;
const firstIsoDay = Date.parse("0001-01-01") / dayMs;
const lastIsoDay = Date.parse("9999-12-31") / dayMs;

function dayOrdinalToIso(dayOrdinal: number): string {
  return new Date(dayOrdinal * dayMs).toISOString().slice(0, 10);
}

/** Monday = 0, ..., Friday = 4, Saturday = 5, Sunday = 6 (1970-01-01 was Thursday = 3). */
function weekdayFromMonday(dayOrdinal: number): number {
  return ((dayOrdinal + 3) % 7 + 7) % 7;
}

// Use the label's resolution, never the typical distance between rows.
export function periodBounds(label: string) {
  const match = /^(\d{4})(?:[-/]?(?:Q([1-4])|(\d{1,2})(?:[-/](\d{1,2}))?))?$/i.exec(label);
  if (match) {
    const year = Number(match[1]);
    const quarter = Number(match[2]);
    const month = quarter ? 3 * quarter - 2 : Number(match[3] ?? 1);
    const day = Number(match[4] ?? 1);
    if (year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= lastDay(year, month)) {
      const start = isoDate(year, month, day);
      const endMonth = quarter ? quarter * 3 : Number(match[3] ?? 12);
      const end = match[4] ? start : isoDate(year, endMonth, lastDay(year, endMonth));
      const frequency: "annual" | "quarterly" | "monthly" | "daily" = quarter
        ? "quarterly"
        : match[4] ? "daily" : match[3] ? "monthly" : "annual";
      const ordinal = quarter ? year * 4 + quarter - 1 : match[4] ? Math.round(Date.parse(start) / dayMs)
        : match[3] ? year * 12 + month - 1 : year;
      return { start, end, frequency, ordinal };
    }
  }
  throw new Error(`无效日期「${label}」，请使用 YYYY、YYYY-MM、YYYY-Q1 或 YYYY-MM-DD 格式。`);
}

export function periodStart(date: string) {
  return periodBounds(date).start;
}

export function periodEnd(date: string) {
  return periodBounds(date).end;
}

function periodLabel(ordinal: number, frequency: "annual" | "quarterly" | "monthly" | "daily") {
  if (frequency === "daily") return dayOrdinalToIso(ordinal);
  const perYear = { annual: 1, quarterly: 4, monthly: 12 }[frequency];
  const year = String(Math.floor(ordinal / perYear)).padStart(4, "0");
  const position = ordinal % perYear + 1;
  if (frequency === "annual") return year;
  return year + "-" + (frequency === "quarterly" ? "Q" + position : twoDigits(position));
}

export function missingMonthsBetween(previous: string, current: string) {
  const first = periodBounds(previous).ordinal + 1;
  const last = periodBounds(current).ordinal - 1;
  return first <= last ? {
    count: last - first + 1, start: periodLabel(first, "monthly"), end: periodLabel(last, "monthly"),
  } : null;
}

type IndexedRow = {
  row: MacroRow;
  /** Canonical ordering key (days for D/W, quarter slot for Q, month slot for M, year for A). */
  sortKey: number;
  /** Calendar slot used to test adjacency (slot === prev.slot + 1 when regular). */
  slot: number;
  /** Canonical label for duplicate diagnostics. */
  canonicalDate: string;
};

type GapInspector = (prev: IndexedRow, curr: IndexedRow) => { count: number; labels: string[] };

function summarize(entries: IndexedRow[], between: GapInspector): IndexSummary {
  let gapCount = 0;
  const gaps: string[] = [];
  for (let i = 1; i < entries.length; i++) {
    const step = between(entries[i - 1], entries[i]);
    gapCount += step.count;
    for (const label of step.labels) {
      if (gaps.length >= 1000) break;
      gaps.push(label);
    }
  }
  return {
    start: entries[0]?.row.date ?? null,
    end: entries.at(-1)?.row.date ?? null,
    count: entries.length,
    gapCount,
    gaps,
  };
}

function quarterFromMonthEnd(dateLabel: string): { label: string; ordinal: number } | null {
  const m = /^(\d{4})-(03|06|09|12)$/.exec(dateLabel);
  if (!m) return null;
  const year = Number(m[1]);
  const quarter = Number(m[2]) / 3;
  return { label: `${m[1]}-Q${quarter}`, ordinal: year * 4 + quarter - 1 };
}

function inspect(rows: readonly MacroRow[], columns: readonly string[], calendar?: CalendarOptions) {
  if (!columns.length || new Set(columns).size !== columns.length) {
    throw new Error("请至少选择一列且不要重复选择。");
  }

  const parsedRaw = rows.map(row => {
    const bounds = periodBounds(row.date);
    return { row, ...bounds };
  });
  const labelFreq = parsedRaw[0]?.frequency ?? null;
  if (parsedRaw.some(entry => entry.frequency !== labelFreq)) {
    throw new Error("日期频率不一致，请统一年、季、月或日的日期格式。");
  }

  // Check native column frequencies when working on a monthly_eom table.
  const colFreqs = calendar?.columnFrequencies;
  const selectedNativeFreqs = colFreqs
    ? [...new Set(columns.map(c => colFreqs[c]).filter(Boolean))]
    : [];
  const allSelectedQuarterly =
    selectedNativeFreqs.length === 1 && selectedNativeFreqs[0] === "Q";
  const hasMixedQuarterAndOther =
    labelFreq === "monthly" &&
    selectedNativeFreqs.includes("Q") &&
    selectedNativeFreqs.some(f => f !== "Q");

  // Detect mixed quarterly + non-quarterly monthly table (e.g. M + Q in VAR) without explicit quarterly aggregation.
  let mixedQuarterMonthlyBlock: string | undefined;
  if (hasMixedQuarterAndOther && calendar?.frequency !== "quarterly") {
    mixedQuarterMonthlyBlock =
      "所选变量混合了季频与月频序列，非季末月属于结构性空月而非数据缺失；请切换为单变量分析、改选同频变量，或显式选择「按季末聚合为季度同频」后再建模。";
  }

  // Case A: Recover native quarterly timeline when monthly table holds quarterly-only selection or explicit quarterly aggregation.
  if (labelFreq === "monthly" && (allSelectedQuarterly || calendar?.frequency === "quarterly")) {
    const sortedAll = [...parsedRaw].sort((a, b) => a.ordinal - b.ordinal);
    const wasUnsorted = parsedRaw.some((e, i) => i > 0 && e.ordinal < parsedRaw[i - 1].ordinal);

    // Count structural empty non-quarter-end months across the valid quarterly span.
    const quarterRows: IndexedRow[] = [];
    let nonQuarterHasValue = false;
    for (const entry of sortedAll) {
      const q = quarterFromMonthEnd(entry.start.slice(0, 7));
      if (q) {
        quarterRows.push({
          row: { ...entry.row, date: q.label },
          sortKey: q.ordinal,
          slot: q.ordinal,
          canonicalDate: q.label,
        });
      } else if (columns.some(k => colFreqs?.[k] === "Q" && Number.isFinite(entry.row.values[k]))) {
        nonQuarterHasValue = true;
      }
    }

    if (nonQuarterHasValue) {
      mixedQuarterMonthlyBlock = "季频指标在非季末月存在观测，请先核对观察期。";
    } else if (!quarterRows.length) {
      mixedQuarterMonthlyBlock = "当前区间没有季末月，无法生成季度样本。";
    } else {
      const duplicates: TimeIndexAudit["duplicates"] = [];
      for (let i = 0; i < quarterRows.length;) {
        let end = i + 1;
        while (end < quarterRows.length && quarterRows[end].slot === quarterRows[i].slot) end++;
        if (end > i + 1) {
          duplicates.push({
            date: quarterRows[i].canonicalDate,
            rows: quarterRows.slice(i, end).map(item => item.row),
          });
        }
        i = end;
      }
      const missingByColumn = Object.fromEntries(columns.map(key => [key, [] as string[]]));
      const complete = quarterRows.filter(({ row }) => {
        let present = true;
        for (const key of columns) {
          if (!Number.isFinite(row.values[key])) {
            missingByColumn[key].push(row.date);
            present = false;
          }
        }
        return present;
      });
      const betweenQ: GapInspector = (prev, curr) => {
        const count = Math.max(0, curr.slot - prev.slot - 1);
        const labels: string[] = [];
        for (let s = prev.slot + 1; s < curr.slot && labels.length < 1000; s++) {
          labels.push(periodLabel(s, "quarterly"));
        }
        return { count, labels };
      };
      const parts: MacroRow[][] = [];
      complete.forEach(({ row, slot }, i) => {
        if (!i || slot !== complete[i - 1].slot + 1) parts.push([]);
        parts[parts.length - 1].push(row);
      });
      const alignmentLoss = quarterRows.length - complete.length;
      const structuralEmptyMonths = sortedAll.length - quarterRows.length;
      const audit: TimeIndexAudit = {
        frequency: "quarterly",
        wasUnsorted,
        duplicates,
        before: summarize(quarterRows, betweenQ),
        after: summarize(complete, betweenQ),
        missingByColumn,
        trimmedStart: complete.length ? quarterRows.indexOf(complete[0]) : quarterRows.length,
        trimmedEnd: complete.length ? quarterRows.length - quarterRows.lastIndexOf(complete[complete.length - 1]) - 1 : 0,
        alignmentLoss,
        alignmentLossByColumn: Object.fromEntries(columns.map(key => [key, alignmentLoss - missingByColumn[key].length])),
        segments: parts.map(part => ({ start: part[0].date, end: part[part.length - 1].date, count: part.length })),
        structuralEmptyMonths,
        calendarStatus: "verified",
        calendarNote: allSelectedQuarterly
          ? `已从月末对齐表恢复原生季度频率（区间内 ${structuralEmptyMonths} 个非季末月属结构性空月，不计为漏报）。`
          : `已按季末月显式聚合为季度同频（剔除 ${structuralEmptyMonths} 个非季末月，不插值）。`,
      };
      return { audit, parts };
    }
  }

  // Determine effective frequency for dated / regular series.
  let effectiveFreq: TimeFrequency | null = labelFreq;
  if (labelFreq === "daily") {
    if (calendar?.frequency === "weekly" || calendar?.frequency === "market_day" || calendar?.frequency === "daily") {
      effectiveFreq = calendar.frequency;
    } else if (selectedNativeFreqs.length === 1 && selectedNativeFreqs[0] === "W") {
      effectiveFreq = "weekly";
    } else if (selectedNativeFreqs.length === 1 && selectedNativeFreqs[0] === "D") {
      effectiveFreq = "market_day";
    }
  }

  const wasUnsorted = parsedRaw.some(({ ordinal }, i) => i > 0 && ordinal < parsedRaw[i - 1].ordinal);
  const sorted = [...parsedRaw];
  if (wasUnsorted) sorted.sort((a, b) => a.ordinal - b.ordinal);

  let indexed: IndexedRow[] = [];
  let between: GapInspector;
  let calendarStatus: "verified" | "unverified" | undefined;
  let calendarNote: string | undefined;
  let dateOffsetCount: number | undefined;
  let observationOrderUsed: boolean | undefined;

  if (effectiveFreq === "weekly" && sorted.length > 0) {
    // Exact D/W alignment produces daily rows with structural blanks in every weekly column.
    const weekly = colFreqs && Object.values(colFreqs).includes("D") && selectedNativeFreqs.length === 1 && selectedNativeFreqs[0] === "W"
      ? sorted.filter(e => columns.some(c => Number.isFinite(e.row.values[c])))
      : sorted;
    // Statistical week audit: infer modal weekday (handles holiday shifts ±1..2 days without false 6-day gaps).
    const dowCounts = new Map<number, number>();
    for (const e of weekly) {
      const dow = weekdayFromMonday(e.ordinal);
      dowCounts.set(dow, (dowCounts.get(dow) ?? 0) + 1);
    }
    const firstOrdinal = (weekly[0] ?? sorted[0]).ordinal;
    let anchorDow = weekdayFromMonday(firstOrdinal);
    let bestCount = -1;
    for (const [dow, cnt] of dowCounts.entries()) {
      if (cnt > bestCount) {
        bestCount = cnt;
        anchorDow = dow;
      }
    }
    // Align anchor to nearest anchorDow of first observation (within [-3, +3] days).
    const firstDow = weekdayFromMonday(firstOrdinal);
    let delta = anchorDow - firstDow;
    if (delta > 3) delta -= 7;
    if (delta < -3) delta += 7;
    const anchorDayOrd = firstOrdinal + delta;

    let offsets = 0;
    indexed = weekly.map(e => {
      const weekSlot = Math.round((e.ordinal - anchorDayOrd) / 7);
      const canonicalDayOrd = anchorDayOrd + weekSlot * 7;
      if (e.ordinal !== canonicalDayOrd) offsets++;
      return {
        row: e.row,
        sortKey: e.ordinal,
        slot: weekSlot,
        canonicalDate: canonicalDayOrd < firstIsoDay || canonicalDayOrd > lastIsoDay ? e.row.date : dayOrdinalToIso(canonicalDayOrd),
      };
    });
    dateOffsetCount = offsets;
    calendarStatus = "verified";
    calendarNote = offsets > 0
      ? `按统计周核对连续性（识别到 ${offsets} 期因节假日产生的周内日期偏移，已归入对应统计周；不按自然日判缺口）。`
      : "按统计周核对连续性（每周一期，不按自然日判缺口）。";

    between = (prev, curr) => {
      const count = Math.max(0, curr.slot - prev.slot - 1);
      const labels: string[] = [];
      for (let s = prev.slot + 1; s < curr.slot && labels.length < 1000; s++) {
        labels.push(dayOrdinalToIso(anchorDayOrd + s * 7));
      }
      return { count, labels };
    };
  } else if (effectiveFreq === "market_day" && sorted.length > 0) {
    const expectedDays = calendar?.expectedTradingDays;
    if (expectedDays && expectedDays.length > 0) {
      // Verified market trading calendar mode (e.g. D_VALID / D_GAP).
      const uniqueCal = [...new Set(expectedDays.map(day => {
        const parsed = periodBounds(day);
        if (parsed.frequency !== "daily" || parsed.start !== day) throw new Error("市场交易日历需要有效的 YYYY-MM-DD 日期。");
        return day;
      }))].sort();
      const indexByDate = new Map(uniqueCal.map((d, idx) => [d, idx]));
      indexed = sorted.map(e => {
        const idx = indexByDate.get(e.row.date);
        if (idx === undefined) {
          throw new Error(`观测日期「${e.row.date}」不在给定的市场交易日历中。`);
        }
        return {
          row: e.row,
          sortKey: e.ordinal,
          slot: idx,
          canonicalDate: e.row.date,
        };
      });
      calendarStatus = "verified";
      calendarNote = "已按对应市场交易日历核对连续性（休市日与周末不计为漏报，缺失交易日严格标出）。";
      between = (prev, curr) => {
        const count = Math.max(0, curr.slot - prev.slot - 1);
        const labels: string[] = [];
        for (let idx = prev.slot + 1; idx < curr.slot && labels.length < 1000; idx++) {
          labels.push(uniqueCal[idx]);
        }
        return { count, labels };
      };
    } else {
      // Unverified market trading calendar: exclude weekends; allow explicit opt-in observation order.
      calendarStatus = "unverified";
      const useObsOrder = Boolean(calendar?.observationOrder);
      observationOrderUsed = useObsOrder;
      indexed = sorted.map((e, idx) => ({
        row: e.row,
        sortKey: e.ordinal,
        slot: useObsOrder ? idx : e.ordinal,
        canonicalDate: e.row.date,
      }));
      if (useObsOrder) {
        calendarNote =
          "交易日完整性待核：当前已按显式选择的「观测顺序」处理相邻交易日（不补零、不插值；若存在真实漏报交易日须人工核对市场休市日历）。";
        // Observation order skips absent dates, never an explicitly missing observation.
        between = (a, b) => ({
          count: b.slot - a.slot - 1,
          labels: indexed.slice(a.slot + 1, Math.min(b.slot, a.slot + 1001)).map(r => r.row.date),
        });
      } else {
        calendarNote =
          "交易日完整性待核（已排除周末休市日；列出的缺失工作日可能为法定节假日休市或真实漏报，可核对对应市场日历或显式选择按交易日观测顺序处理）。";
        between = (prev, curr) => {
          let count = 0;
          const labels: string[] = [];
          for (let d = prev.sortKey + 1; d < curr.sortKey; d++) {
            if (weekdayFromMonday(d) < 5) {
              count++;
              if (labels.length < 1000) labels.push(dayOrdinalToIso(d));
            }
          }
          return { count, labels };
        };
      }
    }
  } else {
    // Standard annual / quarterly / monthly / natural daily calendar.
    indexed = sorted.map(e => ({
      row: e.row,
      sortKey: e.ordinal,
      slot: e.ordinal,
      canonicalDate: periodLabel(e.ordinal, e.frequency),
    }));
    const baseFreq = labelFreq ?? "monthly";
    between = (prev, curr) => {
      const count = Math.max(0, curr.slot - prev.slot - 1);
      const labels: string[] = [];
      for (let s = prev.slot + 1; s < curr.slot && labels.length < 1000; s++) {
        labels.push(periodLabel(s, baseFreq));
      }
      return { count, labels };
    };
  }

  // Duplicate detection (by canonical slot for weekly / regular, or exact date for market_day).
  const duplicates: TimeIndexAudit["duplicates"] = [];
  for (let i = 0; i < indexed.length;) {
    const key = effectiveFreq === "market_day" && observationOrderUsed ? indexed[i].sortKey : indexed[i].slot;
    let end = i + 1;
    while (
      end < indexed.length &&
      (effectiveFreq === "market_day" && observationOrderUsed ? indexed[end].sortKey : indexed[end].slot) === key
    ) {
      end++;
    }
    if (end > i + 1) {
      duplicates.push({
        date: indexed[i].canonicalDate,
        rows: indexed.slice(i, end).map(item => item.row),
      });
    }
    i = end;
  }

  const missingByColumn = Object.fromEntries(columns.map(key => [key, [] as string[]]));
  const complete = indexed.filter(({ row }) => {
    let present = true;
    for (const key of columns) {
      if (!Number.isFinite(row.values[key])) {
        missingByColumn[key].push(row.date);
        present = false;
      }
    }
    return present;
  });

  const parts: MacroRow[][] = [];
  complete.forEach((entry, i) => {
    if (!i || between(complete[i - 1], entry).count > 0) parts.push([]);
    parts[parts.length - 1].push(entry.row);
  });

  const alignmentLoss = indexed.length - complete.length;
  const audit: TimeIndexAudit = {
    frequency: effectiveFreq,
    wasUnsorted,
    duplicates,
    before: summarize(indexed, between),
    after: summarize(complete, between),
    missingByColumn,
    trimmedStart: complete.length ? indexed.indexOf(complete[0]) : indexed.length,
    trimmedEnd: complete.length ? indexed.length - indexed.lastIndexOf(complete[complete.length - 1]) - 1 : 0,
    alignmentLoss,
    alignmentLossByColumn: Object.fromEntries(columns.map(key => [key, alignmentLoss - missingByColumn[key].length])),
    segments: parts.map(part => ({ start: part[0].date, end: part[part.length - 1].date, count: part.length })),
    ...(calendarStatus ? { calendarStatus } : {}),
    ...(calendarNote ? { calendarNote } : {}),
    ...(dateOffsetCount !== undefined ? { dateOffsetCount } : {}),
    ...(observationOrderUsed ? { observationOrderUsed } : {}),
    ...(mixedQuarterMonthlyBlock ? { mixedQuarterMonthlyBlock } : {}),
  };
  return { audit, parts };
}

export function auditTimeIndex(
  rows: readonly MacroRow[],
  columns: readonly string[],
  calendar?: CalendarOptions,
): TimeIndexAudit {
  return inspect(rows, columns, calendar).audit;
}

export type PreparedTimeSeries = {
  audit: TimeIndexAudit;
  strategy: "continuous" | GapStrategy;
  intervals: TimeInterval[];
  /** Only populated for a single model-ready interval. */
  rows: MacroRow[];
  differenceSegments: MacroRow[][];
};

export function prepareTimeSeries(
  rows: readonly MacroRow[],
  columns: readonly string[],
  strategy?: GapStrategy,
  calendar?: CalendarOptions,
): PreparedTimeSeries {
  const { audit, parts } = inspect(rows, columns, calendar);
  if (audit.duplicates.length) throw new TimeIndexConflictError(audit.duplicates);
  if (audit.mixedQuarterMonthlyBlock) throw new Error(audit.mixedQuarterMonthlyBlock);
  if (!parts.length) throw new Error("所选变量没有完整观测。");
  if (strategy !== undefined && strategy !== "longest-contiguous" && strategy !== "segmented-diff") {
    throw new Error("未知的时间缺口处理策略。");
  }
  if (!strategy && audit.after.gapCount) {
    throw new Error(`时间缺口始于 ${audit.after.gaps[0]}，共 ${audit.after.gapCount} 期。请选择最长连续区间或分段差分，不自动插值。`);
  }
  // The earliest interval wins ties. Never expose disjoint levels as one model input.
  const longest = parts.reduce((best, part, i) => part.length > parts[best].length ? i : best, 0);
  const segmented = strategy === "segmented-diff";
  const selected = segmented ? parts : [parts[longest]];
  const differenceSegments = selected.map(part => part.slice(1).map(({ date, values }, i) => {
    const changes = columns.map(key => {
      const delta = values[key]! - part[i].values[key]!;
      if (!Number.isFinite(delta)) throw new RangeError("差分超出有限数值范围。");
      return [key, delta] as const;
    });
    return { date, values: Object.fromEntries(changes) };
  }));
  return {
    audit,
    strategy: strategy ?? "continuous",
    intervals: segmented ? audit.segments : [audit.segments[longest]],
    rows: segmented ? [] : selected[0],
    differenceSegments,
  };
}
