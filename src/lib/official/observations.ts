import { readRecords } from "../quant/csv";
import { treasuryBps, type PeriodCoverage } from "../quant/metadata";
import { missingMonthsBetween, periodBounds } from "../quant/timeIndex";

export type TreasuryDay = { date: string; two: number | null; ten: number | null };
export type M1Definition = "legacy" | "m1_2025";
export type MonetaryFact = {
  period: string;
  seriesId: "cn_m1_yoy" | "cn_m2_yoy";
  definition: M1Definition | "standard";
  releaseId: string;
  vintage: string;
  availableBy: string;
  value: number;
  sourceUrl: string;
  dateEvidenceUrl: string;
  reviewedOn: string;
};

function checkDate(value: string, day = true) {
  if (!(day ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}$/).test(value)) {
    throw new Error("日期格式无效，请检查日期精度。");
  }
  return periodBounds(value).ordinal;
}

export function records(text: string, fields: string) {
  const [names, ...rows] = readRecords(text);
  if (!rows.length || names.join(",") !== fields || rows.some(r => r.length !== names.length)) {
    throw new Error("历史快照字段或记录数异常。");
  }
  return rows;
}

function decimal(text: string) {
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text))) throw new Error("数值无效。");
  return Number(text);
}

export function parseTreasuryDays(text: string): TreasuryDay[] {
  const rows = records(text, "date,ust_2y_pct,ust_10y_pct,ust_10y_minus_2y_bp");
  return rows.map(([date, short, long, spread]) => {
    const two = short ? decimal(short) : null, ten = long ? decimal(long) : null;
    const expected = ten === null || two === null ? null : treasuryBps(ten, two);
    if ((spread ? decimal(spread) : null) !== expected) throw new Error(date + " 同日利差不符。");
    return { date, two, ten };
  });
}

// Enumerate calendar months, never synthesize trading dates. Keep empty months as explicit gaps.
export function aggregateTreasury(days: readonly TreasuryDay[], start?: string, end?: string) {
  const groups = new Map<string, TreasuryDay[]>();
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
  ordered.forEach((row, i) => {
    checkDate(row.date);
    if (row.date === ordered[i - 1]?.date) throw new Error("重复日期 " + row.date);
    if ([row.two, row.ten].some(v => v !== null && !Number.isFinite(v))) throw new Error("收益率无效。");
    const month = row.date.slice(0, 7);
    const group = groups.get(month) ?? [];
    group.push(row);
    groups.set(month, group);
  });
  const first = start ?? ordered[0]?.date.slice(0, 7);
  const last = end ?? ordered.at(-1)?.date.slice(0, 7);
  if (!first || !last || first > last) throw new Error("请提供有效的历史观察区间。");
  const from = checkDate(first, false), to = checkDate(last, false);
  return Array.from({ length: to - from + 1 }, (_, i) => {
    const ordinal = from + i;
    const period = String(Math.floor(ordinal / 12)).padStart(4, "0") + "-" + String(ordinal % 12 + 1).padStart(2, "0");
    const rows = groups.get(period) ?? [];
    const pairs: NonNullable<PeriodCoverage["pairs"]> = [];
    for (const { date, two, ten } of rows) {
      if (two !== null && ten !== null) pairs.push([date, ten, two]);
    }
    const validCount = pairs.length;
    const final = pairs.at(-1);
    const qualityFlag = !rows.length ? "missing_month" : !validCount ? "no_pair" :
      validCount < rows.length ? "missing_leg" : "all_supplied_rows_paired";
    return {
      period, validCount, lastPairDate: final?.[0] ?? null, rawCount: rows.length, qualityFlag, pairs,
      eom: {
        two: final?.[2] ?? null, ten: final?.[1] ?? null,
        spread: final ? treasuryBps(final[1], final[2]) : null,
      },
      mean: {
        two: validCount ? pairs.reduce((s, p) => s + p[2], 0) / validCount : null,
        ten: validCount ? pairs.reduce((s, p) => s + p[1], 0) / validCount : null,
        spread: validCount ? pairs.reduce((s, p) => s + treasuryBps(p[1], p[2]), 0) / validCount : null,
      },
    };
  });
}

export function parseMonetaryFacts(text: string): MonetaryFact[] {
  const fields = "period,series_id,definition,vintage,public_by_cn_eod,value_pct,source_url,date_evidence_url,reviewed_on";
  const keys = new Set<string>();
  return records(text, fields).map(([period, seriesId, definition, vintage, availableBy, value,
    sourceUrl, dateEvidenceUrl, reviewedOn]) => {
    checkDate(period, false);
    checkDate(availableBy);
    checkDate(reviewedOn);
    if ((seriesId !== "cn_m1_yoy" && seriesId !== "cn_m2_yoy") ||
        (definition !== "legacy" && definition !== "m1_2025" && definition !== "standard") ||
        (seriesId === "cn_m2_yoy") !== (definition === "standard") ||
        !vintage || availableBy > reviewedOn || availableBy.slice(0, 7) <= period ||
        ![sourceUrl, dateEvidenceUrl].every(url => new URL(url).protocol === "https:")) {
      throw new Error("货币统计定义、来源或日终可见日期无效。");
    }
    const base = [seriesId, definition, period].join("/");
    const releaseId = base + "/" + vintage;
    const key = base + "@" + availableBy;
    if (keys.has(key) || keys.has(releaseId)) throw new Error("货币统计版本冲突。");
    keys.add(key);
    keys.add(releaseId);
    return { period, seriesId, definition, vintage, availableBy, value: decimal(value),
      releaseId, sourceUrl, dateEvidenceUrl, reviewedOn };
  });
}

// Restrict versions before joining the legs. The cutoff is a Shanghai calendar day, never a timestamp.
export function monetaryPoint(facts: readonly MonetaryFact[], period: string, definition: M1Definition, asOf: string) {
  checkDate(period, false);
  checkDate(asOf);
  if (definition !== "legacy" && definition !== "m1_2025") throw new Error("请选择明确的 M1 统计口径。");
  function latest(series: MonetaryFact["seriesId"], method: MonetaryFact["definition"]) {
    const visible = facts.filter(r => r.period === period && r.seriesId === series && r.definition === method &&
      r.availableBy <= asOf).sort((a, b) => b.availableBy.localeCompare(a.availableBy));
    if (visible.length > 1 && visible[0].availableBy === visible[1].availableBy) throw new Error("日终版本不唯一。");
    return visible[0] ?? null;
  }
  const m1 = latest("cn_m1_yoy", definition), m2 = latest("cn_m2_yoy", "standard");
  const spread = m1 && m2 ? m1.value - m2.value : null;
  return {
    period, asOf, definition, m1, m2, spread,
    availableBy: m1 && m2 ? [m1.availableBy, m2.availableBy].sort()[1] : null,
    qualityFlag: spread !== null ? "available" : facts.some(r => r.period === period &&
      r.definition === definition) ? "not_yet_published" : "not_covered",
  };
}

export function monetaryView(facts: readonly MonetaryFact[], definition: M1Definition, asOf: string) {
  const periods = [...new Set(facts.map(r => r.period))].sort();
  const points = periods.map(period => monetaryPoint(facts, period, definition, asOf));
  const rows = points.map((point, index) => {
    const previous = points[index - 1];
    const gap = previous ? missingMonthsBetween(previous.period, point.period) : null;
    const breakBefore = gap !== null;
    const current = point.spread;
    const prior = breakBefore ? null : previous?.spread ?? null;
    const delta = (a: number, b: number) => Number((a - b).toFixed(10));
    const change = current !== null && prior !== null ? delta(current, prior) : null;
    const gapChange = current !== null && prior !== null ? delta(Math.abs(current), Math.abs(prior)) : null;
    const legacy = change !== null && definition === "m1_2025"
      ? monetaryPoint(facts, previous.period, "legacy", asOf).spread : null;
    let counterexample: string | null = null;
    if (legacy !== null && current !== null) {
      const wrong = delta(Math.abs(legacy), Math.abs(current));
      counterexample = `反例：跨口径硬拼上月原口径，会得出差距${wrong >= 0 ? "收窄" : "扩大"} ${Math.abs(wrong)} 个百分点，不能用于比较。`;
    }
    return { ...point, gap, breakBefore, change, gapChange, counterexample };
  });
  return {
    rows, definition, asOf,
    modelBlock: "货币版本试点仅供时点比较，连续样本不足，禁止送入长序列计量模型。",
  };
}
