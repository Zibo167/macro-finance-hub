import { z } from "zod";
import type { MacroRow } from "./csv";

const interval = z.object({ start: z.string(), end: z.string(), count: z.number().int().positive() });
const sourceKind = z.enum(["official", "simulation", "article", "policy", "upload", "private"]);
const aggregation = z.enum(["eom", "mean"]);
const coverage = z.object({
  period: z.string(), validCount: z.number().int().nonnegative(), lastPairDate: z.string().nullable(),
  qualityFlag: z.string(), inputVersions: z.array(z.string()), availableBy: z.string().nullable().optional(),
  sources: z.array(z.object({
    sourceUrl: z.string(), releaseId: z.string(), retrievedAt: z.string().nullable(),
    feedUpdated: z.string().optional(), dateEvidenceUrl: z.string().optional(), reviewedOn: z.string().optional(),
    availableBy: z.string().optional(),
  })).optional(),
  // Only the valid same-day observations, always in 10Y, 2Y order and percent units.
  pairs: z.array(z.tuple([z.string(), z.number().finite(), z.number().finite()])).optional(),
});
export type SourceKind = z.infer<typeof sourceKind>;
export type Aggregation = z.infer<typeof aggregation>;
export type PeriodCoverage = z.infer<typeof coverage>;

// Unknown publication times stay null. feedUpdated and retrievedAt are not release timestamps.
const provenance = z.object({
  sourceKind, provider: z.string(), seriesId: z.string(), definition: z.string(), sourceUrl: z.string(),
  releaseId: z.string(), snapshotId: z.string(), contentHash: z.string(), publishedAt: z.string().nullable(),
  availableBy: z.string().nullable(), timePrecision: z.enum(["unknown", "cn_eod", "timestamp"]),
  firstSeenAt: z.string().nullable(), retrievedAt: z.string().nullable(), aggregation: aggregation.nullable(),
  formulaId: z.string(), inputVersions: z.array(z.string()), coverage: z.array(coverage),
  validCount: z.number().int().nonnegative(), lastPairDate: z.string().nullable(), qualityFlag: z.string(),
  asOf: z.string().nullable(),
});
export type Provenance = z.infer<typeof provenance>;
const customSpreadDefinition = z.object({
  unit: z.string().trim().min(1),
  formula: z.string().trim().min(1),
  transformation: z.string().trim().min(1),
  riskNote: z.string().trim().min(1),
});
const spread = z.object({
  left: z.string(), right: z.string(), multiplier: z.union([z.literal(1), z.literal(100)]),
  unit: z.string(), transformation: z.string(), sample: interval.nullable(),
  columnId: z.string().optional(), title: z.string().optional(), aggregation: aggregation.optional(),
  dimensionCompatible: z.boolean().optional(),
  customDefinition: customSpreadDefinition.optional(),
});
const metric = provenance.partial().extend({
  kind: z.enum(["article", "policy", "simulation", "history", "upload", "private"]),
  label: z.string().min(1),
  source: z.string().trim().min(1),
  version: z.string().min(1),
  parameters: z.record(z.union([z.string(), z.number().finite()])),
  units: z.record(z.string()),
  transformation: z.string().min(1),
  sample: interval.nullable(),
  assumptions: z.string().min(1),
  observationDate: z.string().trim().min(1).nullable(),
  sourceWasUnsorted: z.boolean().optional(),
  spread: spread.optional(),
  claimedSource: z.string().optional(), claimedKind: z.string().optional(),
  verifiedAgainstSnapshot: z.boolean().optional(),
  modelBlock: z.string().optional(),
  point_in_time: z.literal("unverified").optional(),
}).refine(item => item.kind !== "history" || item.observationDate !== null ||
  (item.sourceKind === "official" && item.validCount === 0));

export type MetricMetadata = z.infer<typeof metric>;
export type SpreadDefinition = z.infer<typeof spread>;

const prefix = "# macro-finance-v1 ";

// Use the same field order for the CSV header and the Python input, including after reimport.
export function normalizeMetadata(metadata: MetricMetadata): MetricMetadata {
  return metric.parse(metadata);
}

export function metadataComment(metadata: MetricMetadata): string {
  return prefix + JSON.stringify(normalizeMetadata({ ...metadata, verifiedAgainstSnapshot: undefined }));
}

// Trust belongs to the loader. A CSV comment can describe the input but cannot authenticate it.
export function asUpload(metadata: MetricMetadata): MetricMetadata {
  const { verifiedAgainstSnapshot: _flag, ...rest } = metadata;
  const claimed = metadata.kind !== "upload" || (metadata.sourceKind && metadata.sourceKind !== "upload");
  return {
    ...rest, kind: "upload", sourceKind: "upload", label: "用户导入",
    claimedSource: claimed ? metadata.source : metadata.claimedSource,
    claimedKind: claimed ? metadata.sourceKind ?? metadata.kind : metadata.claimedKind,
  };
}

function uploadComment(input: unknown): MetricMetadata {
  const raw = z.record(z.unknown()).parse(input);
  const official = raw.kind === "official" || raw.sourceKind === "official" || raw.kind === "history" ||
    [raw.source, raw.provider, raw.label].some(v => typeof v === "string" && /官方|official/i.test(v));
  if (!official) return asUpload(metric.parse(raw));
  const source = [raw.source, raw.provider, raw.sourceUrl, raw.label].find(
    (v): v is string => typeof v === "string" && v.trim().length > 0) ?? "official";
  return asUpload(metric.parse({
    version: "文件未提供版本", parameters: {}, units: {}, transformation: "原始观测",
    sample: null, assumptions: "文件声明的来源未经核对", observationDate: null,
    ...raw, source, kind: "upload", sourceKind: "upload", label: "用户导入",
    claimedSource: source, claimedKind: "official",
  }));
}

// Consume exactly one recognized physical line. Quoted multiline CSV fields remain untouched.
export function readMetadata(text: string, upload = false): { csv: string; metadata?: MetricMetadata } {
  const raw = text.replace(/^\uFEFF/, "");
  if (!raw.startsWith(prefix)) return { csv: raw };
  const end = raw.search(/[\r\n]/);
  try {
    const input: unknown = JSON.parse(raw.slice(prefix.length, end));
    const metadata = upload ? uploadComment(input) : metric.parse(input);
    return { csv: raw.slice(end).trimStart(), metadata };
  } catch {
    throw new Error("CSV 口径注释无效。请检查来源、版本、单位和历史观测日期。");
  }
}

function sampleRange(rows: readonly MacroRow[]) {
  return rows.length ? { start: rows[0].date, end: rows[rows.length - 1].date, count: rows.length } : null;
}

// A pair counts toward the spread endpoint only if the converted difference is finite.
export function spreadValue(a: number | null, b: number | null, multiplier: number) {
  if (typeof a !== "number" || typeof b !== "number") return null;
  const value = (a - b) * multiplier;
  return Number.isFinite(value) ? value : null;
}

// Treasury quotes have finite decimal precision. Subtract on the quoted scale when possible.
export function treasuryBps(long: number, short: number) {
  const a = Math.round(long * 1e6), b = Math.round(short * 1e6);
  return a / 1e6 === long && b / 1e6 === short ? (a - b) / 1e4 : (long - short) * 100;
}

export function derivedId(left: string, right: string) {
  return `derived_${left}_minus_${right}`;
}

// The dashboard and both reproduction scripts implement ordered subtraction only.
export function matchesSpreadFormula(formula: string, left: string, right: string) {
  const text = formula.trim();
  return text.startsWith(left) && text.endsWith(right)
    && /^[-−]$/.test(text.slice(left.length, -right.length).trim());
}

export function isBlockedSpread(spread: SpreadDefinition, units: Record<string, string> = {}) {
  const { left, right, customDefinition: custom } = spread;
  const mismatch = (units[left] ?? "").trim() !== (units[right] ?? "").trim();
  if (!mismatch && spread.dimensionCompatible !== false && !custom) return false;
  return !custom || spread.dimensionCompatible !== false || spread.multiplier !== 1
    || !custom.unit.trim() || custom.unit.trim() !== spread.unit
    || !custom.transformation.trim() || !custom.riskNote.trim()
    || !matchesSpreadFormula(custom.formula, left, right);
}

export function spreadSeries(rows: readonly MacroRow[], definition: SpreadDefinition, metadata?: MetricMetadata) {
  if (isBlockedSpread(definition, metadata?.units)) return rows.map(() => null);
  const { left, right, multiplier } = definition;
  const grouped = new Map(metadata?.coverage?.map(item => [item.period, item]));
  const mode = metadata?.aggregation ?? definition.aggregation;
  const treasury = [left, right].sort().join(",") === "ust_10y_pct,ust_2y_pct";
  if (mode && definition.aggregation && mode !== definition.aggregation) {
    throw new Error("聚合口径不一致，请重新选择月末或月均快照。");
  }
  return rows.map(({ date, values }) => {
    const a = values[left], b = values[right];
    const simple = spreadValue(a, b, multiplier);
    if (!mode || !treasury || simple === null) return simple;
    const record = grouped.get(date);
    const pairs = record?.pairs;
    if (!pairs?.length || record?.validCount !== pairs.length || pairs.at(-1)?.[0] !== record.lastPairDate ||
        pairs.some(([day], i) => day.slice(0, 7) !== date || (i > 0 && day <= pairs[i - 1][0]))) {
      throw new Error(date + " 缺少可核验的同日配对明细。");
    }
    const used = mode === "mean" ? pairs : pairs.slice(-1);
    const mean = (field: 1 | 2) => used.reduce((sum, p) => sum + p[field], 0) / used.length;
    if (Math.abs(mean(1) - Number(values.ust_10y_pct)) > 1e-10 ||
        Math.abs(mean(2) - Number(values.ust_2y_pct)) > 1e-10 || multiplier !== 100) {
      throw new Error(date + " 收益率与同日配对明细或单位不符。");
    }
    const total = used.reduce((sum, [, ten, two]) => sum + treasuryBps(ten, two), 0);
    return (left === "ust_10y_pct" ? total : -total) / used.length;
  });
}

// Both exported programs recompute from the original legs, including the daily pairs for a mean.
export const verifySpreadPython = `
from decimal import Decimal

def spread_values(metadata, dates, inputs):
    formula = metadata["spread"]
    left, right = formula["left"], formula["right"]
    records = {r["period"]: r for r in metadata.get("coverage", [])}
    mode = metadata.get("aggregation") or formula.get("aggregation")
    result = []
    for date, (a, b) in zip(dates, inputs, strict=True):
        if a is None or b is None:
            result.append(None)
            continue
        value = (float(a) - float(b)) * formula["multiplier"]
        if mode and {left, right} == {"ust_10y_pct", "ust_2y_pct"}:
            record = records.get(date, {})
            pairs = record.get("pairs", [])
            days = [p[0] for p in pairs]
            if (not pairs or len(pairs) != record["validCount"] or days != sorted(set(days))
                or days[-1] != record["lastPairDate"] or not all(d[:7] == date for d in days)):
                raise ValueError(date + " 同日配对明细无效")
            used = pairs if mode == "mean" else pairs[-1:]
            ten, two = (a, b) if left == "ust_10y_pct" else (b, a)
            if (abs(ten - sum(p[1] for p in used) / len(used)) > 1e-10
                or abs(two - sum(p[2] for p in used) / len(used)) > 1e-10 or formula["multiplier"] != 100):
                raise ValueError(date + " 收益率与日值不符")
            total = sum((Decimal(str(x)) - Decimal(str(y))) * 100 for _, x, y in used)
            value = float(total / len(used)) * (1 if left == "ust_10y_pct" else -1)
        result.append(value if math.isfinite(value) else None)
    return result

def verify_spread(payload):
    metadata = payload.get("metadata") or {}
    column = (metadata.get("spread") or {}).get("columnId")
    if column not in payload["columns"]:
        return
    i = payload["columns"].index(column)
    expected = spread_values(metadata, payload["dates"], payload.get("spreadInputs", []))
    for row, value in zip(payload["values"], expected, strict=True):
        if row[i] != value and (row[i] is None or value is None or abs(row[i] - value) > 1e-10):
            raise ValueError("派生列与原始配对值不一致")
`;

// Date filters and reimports must not inherit the full sample's endpoint.
export function withSample(metadata: MetricMetadata, rows: readonly MacroRow[]): MetricMetadata {
  const sample = sampleRange(rows);
  const result = { ...metadata, sample };
  if (metadata.coverage) {
    const selected = new Set(rows.map(row => row.date));
    const entries = metadata.coverage.filter(c => selected.has(c.period));
    result.coverage = entries;
    result.inputVersions = [...new Set(entries.flatMap(c => c.inputVersions))];
    result.validCount = entries.reduce((n, c) => n + c.validCount, 0);
    result.lastPairDate = entries.findLast(c => c.lastPairDate)?.lastPairDate ?? null;
    result.availableBy = entries.flatMap(c => c.availableBy ? [c.availableBy] : []).sort().at(-1) ?? null;
    const sources = entries.flatMap(c => c.sources ?? []);
    if (sources.length) {
      result.sourceUrl = sources.at(-1)?.sourceUrl;
      result.retrievedAt = sources.flatMap(s => s.retrievedAt ? [s.retrievedAt] : []).sort().at(-1) ?? null;
    }
  }
  if (metadata.spread) {
    const { left, right, multiplier } = metadata.spread;
    if (result.formulaId) result.formulaId = derivedId(left, right);
    result.spread = { ...metadata.spread, sample: isBlockedSpread(metadata.spread, metadata.units)
      ? null : sampleRange(rows.filter(({ values }) =>
      spreadValue(values[left], values[right], multiplier) !== null)) };
  }
  return result;
}
