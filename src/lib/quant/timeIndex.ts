import type { MacroRow } from "./csv";

export type TimeFrequency = "annual" | "quarterly" | "monthly" | "daily";
export type GapStrategy = "longest-contiguous" | "segmented-diff";
export type TimeInterval = { start: string; end: string; count: number };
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
      const frequency: TimeFrequency = quarter ? "quarterly" : match[4] ? "daily" : match[3] ? "monthly" : "annual";
      const ordinal = quarter ? year * 4 + quarter - 1 : match[4] ? Date.parse(start) / dayMs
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

function periodLabel(ordinal: number, frequency: TimeFrequency) {
  if (frequency === "daily") return new Date(ordinal * dayMs).toISOString().slice(0, 10);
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

type IndexedRow = { row: MacroRow; ordinal: number; frequency: TimeFrequency };

function summarize(entries: IndexedRow[]): IndexSummary {
  let gapCount = 0;
  const gaps: string[] = [];
  for (let i = 1; i < entries.length; i++) {
    const { ordinal, frequency } = entries[i];
    const next = entries[i - 1].ordinal + 1;
    gapCount += Math.max(0, ordinal - next);
    for (let missing = next; missing < ordinal && gaps.length < 1000; missing++) {
      gaps.push(periodLabel(missing, frequency));
    }
  }
  return {
    start: entries[0]?.row.date ?? null, end: entries.at(-1)?.row.date ?? null,
    count: entries.length, gapCount, gaps,
  };
}

function inspect(rows: readonly MacroRow[], columns: readonly string[]) {
  if (!columns.length || new Set(columns).size !== columns.length) {
    throw new Error("请至少选择一列且不要重复选择。");
  }
  const ordered = rows.map(row => {
    const { ordinal, frequency } = periodBounds(row.date);
    return { row, ordinal, frequency };
  });
  const frequency = ordered[0]?.frequency ?? null;
  if (ordered.some(entry => entry.frequency !== frequency)) {
    throw new Error("日期频率不一致，请统一年、季、月或日的日期格式。");
  }
  const wasUnsorted = ordered.some(({ ordinal }, i) => i > 0 && ordinal < ordered[i - 1].ordinal);
  if (wasUnsorted) ordered.sort((a, b) => a.ordinal - b.ordinal);
  const duplicates: TimeIndexAudit["duplicates"] = [];
  for (let i = 0; i < ordered.length;) {
    const { ordinal, frequency } = ordered[i];
    let end = i + 1;
    while (end < ordered.length && ordered[end].ordinal === ordinal) end++;
    if (end > i + 1) {
      duplicates.push({ date: periodLabel(ordinal, frequency), rows: ordered.slice(i, end).map(item => item.row) });
    }
    i = end;
  }

  const missingByColumn = Object.fromEntries(columns.map(key => [key, [] as string[]]));
  const complete = ordered.filter(({ row }) => {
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
  complete.forEach(({ row, ordinal }, i) => {
    if (!i || ordinal !== complete[i - 1].ordinal + 1) parts.push([]);
    parts[parts.length - 1].push(row);
  });
  const alignmentLoss = ordered.length - complete.length;
  const audit: TimeIndexAudit = {
    frequency, wasUnsorted, duplicates,
    before: summarize(ordered), after: summarize(complete), missingByColumn,
    trimmedStart: complete.length ? ordered.indexOf(complete[0]) : ordered.length,
    trimmedEnd: complete.length ? ordered.length - ordered.lastIndexOf(complete[complete.length - 1]) - 1 : 0,
    alignmentLoss,
    alignmentLossByColumn: Object.fromEntries(columns.map(key => [key, alignmentLoss - missingByColumn[key].length])),
    segments: parts.map(part => ({ start: part[0].date, end: part[part.length - 1].date, count: part.length })),
  };
  return { audit, parts };
}

export function auditTimeIndex(rows: readonly MacroRow[], columns: readonly string[]): TimeIndexAudit {
  return inspect(rows, columns).audit;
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
  rows: readonly MacroRow[], columns: readonly string[], strategy?: GapStrategy,
): PreparedTimeSeries {
  const { audit, parts } = inspect(rows, columns);
  if (audit.duplicates.length) throw new TimeIndexConflictError(audit.duplicates);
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
    audit, strategy: strategy ?? "continuous", intervals: segmented ? audit.segments : [audit.segments[longest]],
    rows: segmented ? [] : selected[0], differenceSegments,
  };
}
