import type { MacroDataset, MacroRow } from "../quant/csv";
import { auditTimeIndex, prepareTimeSeries, type GapStrategy } from "../quant/timeIndex";
import type { ModelData } from "./types";

// Keep the original rows, including null cells. Python must be able to repeat both audits.
export function modelData(data: MacroDataset, columns: string[], gapStrategy?: GapStrategy) {
  if (columns.some(key => !data.columns.includes(key))) throw new Error("所选变量不在数据集中。");
  const audit = auditTimeIndex(data.rows, columns);
  audit.wasUnsorted ||= data.audit.wasUnsorted;
  const payload: ModelData = {
    dates: data.rows.map(row => row.date), columns,
    values: data.rows.map(row => columns.map(key => row.values[key])),
    gapStrategy, sourceWasUnsorted: audit.wasUnsorted,
  };
  if (data.metadata) {
    const { units, spread } = data.metadata;
    payload.metadata = {
      ...data.metadata,
      units: Object.fromEntries(columns.map(key => [key, units[key] ?? ""])),
      spread: spread && columns.includes(spread.left) && columns.includes(spread.right) ? spread : undefined,
    };
  }
  return { payload, audit };
}

export function selectionComment(payload: ModelData): string {
  const { dates, columns, values, gapStrategy } = payload;
  const rows: MacroRow[] = dates.map((date, i) => ({
    date, values: Object.fromEntries(columns.map((key, j) => [key, values[i]?.[j] ?? null])),
  }));
  try {
    const { strategy, intervals } = prepareTimeSeries(rows, columns, gapStrategy);
    return "# 处理策略 " + strategy + " · 实际区间 " +
      intervals.map(s => s.start + " 至 " + s.end + "（" + s.count + " 期）").join("、");
  } catch {
    // Invalid raw requests remain reproducible. The script repeats validation and reports the cause.
    return "# 未通过样本校验，未选用建模区间";
  }
}
