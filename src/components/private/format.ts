import type { PrivateCutoffMode, PrivateFrequency, PrivateTransformMode } from "@/lib/private/types";
import { periodBounds } from "@/lib/quant/timeIndex";

export const frequencyLabels: Record<PrivateFrequency, string> = {
  D: "日频",
  W: "周频",
  M: "月频",
  Q: "季频",
};

export const alignmentLabels = {
  exact: "同观察期精确配对",
  monthly_eom: "显式降频至月末（日周取末值，季频仅落季末月）",
  raw_overlay: "保留各自独立时间轴（不强行对齐）",
} as const;

export const transformLabels: Record<PrivateTransformMode, string> = {
  raw: "原值",
  delta: "较基期变化",
  index100: "基期 = 100",
};

export const cutoffModeLabels: Record<PrivateCutoffMode, string> = {
  strict_obs_date: "严格观察日期截断（默认）",
  calendar_period_overlap: "日历期间重叠浏览",
};

// Public CSV parsing also permits abbreviated labels. The private API requires ISO labels.
export function isPrivatePeriod(label: string) {
  if (!/^\d{4}(?:-(?:Q[1-4]|\d{2}(?:-\d{2})?))?$/.test(label)) return false;
  try {
    periodBounds(label);
    return true;
  } catch {
    return false;
  }
}

/** Validate user-entered private date range before triggering any network call. */
export function validatePrivateDateRange(startRaw: string, endRaw: string): {
  valid: boolean;
  start?: string;
  end?: string;
  error: string;
} {
  const start = startRaw.trim() || undefined;
  const end = endRaw.trim() || undefined;
  if (start && !isPrivatePeriod(start)) {
    return { valid: false, error: `起始期「${start}」格式无效，请使用 YYYY、YYYY-MM、YYYY-Q1 或 YYYY-MM-DD。` };
  }
  if (end && !isPrivatePeriod(end)) {
    return { valid: false, error: `结束期「${end}」格式无效，请使用 YYYY、YYYY-MM、YYYY-Q1 或 YYYY-MM-DD。` };
  }
  if (start && end && periodBounds(start).start > periodBounds(end).end) {
    return {
      valid: false,
      error: `起始期不能晚于结束期（当前输入：${start} 晚于 ${end}），请修正后重试。`,
    };
  }
  return { valid: true, start, end, error: "" };
}

/** Preserve zero values explicitly; only null/undefined/NaN become an em-dash. */
export function formatPrivateNumber(value: number | null | undefined, maxDecimals = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (Object.is(value, -0) || value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e7) {
    return value.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  }
  const formatted = value.toLocaleString("zh-CN", { maximumFractionDigits: maxDecimals });
  return formatted === "-0" ? "0" : formatted;
}

export function formatPercentile(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toFixed(1)}% 分位`;
}

/** Chart-only separators. Never fill a missing observation in tables, models or exports. */
export function chartSlots<T extends { period: string }>(points: T[]): (T | null)[] {
  const slots: (T | null)[] = [];
  let previous: number | undefined;
  const quarterly = points[0]?.period.includes("-Q");
  for (const point of points) {
    const match = /^(\d{4})-(Q?)(\d{1,2})$/.exec(point.period);
    if (!match) return points;
    const [, year, quarter, part] = match;
    if (Boolean(quarter) !== quarterly) return points;
    const ordinal = Number(year) * (quarter ? 4 : 12) + Number(part);
    if (previous !== undefined && ordinal > previous + 1) slots.push(null);
    slots.push(point);
    previous = ordinal;
  }
  return slots;
}
