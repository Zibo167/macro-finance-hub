import { z } from "zod";
import type { MacroRow } from "./csv";

const interval = z.object({ start: z.string(), end: z.string(), count: z.number().int().positive() });
const spread = z.object({
  left: z.string(), right: z.string(), multiplier: z.union([z.literal(1), z.literal(100)]),
  unit: z.string(), transformation: z.string(), sample: interval.nullable(),
});
const metric = z.object({
  kind: z.enum(["article", "policy", "simulation", "history", "upload"]),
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
}).refine(item => item.kind !== "history" || item.observationDate !== null);

export type MetricMetadata = z.infer<typeof metric>;
export type SpreadDefinition = z.infer<typeof spread>;

const prefix = "# macro-finance-v1 ";

// Use the same field order for the CSV header and the Python input, including after reimport.
export function normalizeMetadata(metadata: MetricMetadata): MetricMetadata {
  return metric.parse(metadata);
}

export function metadataComment(metadata: MetricMetadata): string {
  return prefix + JSON.stringify(normalizeMetadata(metadata));
}

// Consume exactly one recognized physical line. Quoted multiline CSV fields remain untouched.
export function readMetadata(text: string): { csv: string; metadata?: MetricMetadata } {
  const raw = text.replace(/^\uFEFF/, "");
  if (!raw.startsWith(prefix)) return { csv: raw };
  const end = raw.search(/[\r\n]/);
  try {
    const metadata = metric.parse(JSON.parse(raw.slice(prefix.length, end)));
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

// Date filters and reimports must not inherit the full sample's endpoint.
export function withSample(metadata: MetricMetadata, rows: readonly MacroRow[]): MetricMetadata {
  const sample = sampleRange(rows);
  const result = { ...metadata, sample };
  if (metadata.spread) {
    const { left, right, multiplier } = metadata.spread;
    result.spread = { ...metadata.spread, sample: sampleRange(rows.filter(({ values }) =>
      spreadValue(values[left], values[right], multiplier) !== null)) };
  }
  return result;
}
