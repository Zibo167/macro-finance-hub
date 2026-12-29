import type { PrivateFrequency } from "@/lib/private/types";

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

/** Preserve zero values explicitly; only null/undefined/NaN become an em-dash. */
export function formatPrivateNumber(value: number | null | undefined, maxDecimals = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (Object.is(value, -0) || value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e7) {
    return value.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  }
  return value.toLocaleString("zh-CN", { maximumFractionDigits: maxDecimals });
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
