import { z } from "zod";
import { privateTopics, type PrivateTopicId } from "./topics";

export type { PrivateTopicId } from "./topics";

// Keep the wire contract and the client types together. A static HTML fallback,
// missing data, or a mismatched server version must not create a trusted dataset.
const number = z.number().finite();
const value = number.nullable();
const count = z.number().int().nonnegative();
const text = z.string();
const frequency = z.enum(["D", "W", "M", "Q"]);
const align = z.enum(["exact", "monthly_eom", "raw_overlay"]);
const cutoffMode = z.enum(["strict_obs_date", "calendar_period_overlap"]);
const transformMode = z.enum(["raw", "delta", "index100"]);
const baseMode = z.enum(["first_valid", "common_first", "custom"]);
const eomMode = z.enum(["independent_eom", "last_common_date"]);
const topic = z.custom<PrivateTopicId>(id => privateTopics.some(item => item.id === id));
const ready = z.literal(false);

const health = z.object({
  service: z.literal("macro-private-v3"), configured: z.boolean(),
  authConfigured: z.boolean(), snapshotReady: z.boolean(),
  activationRequired: z.boolean().optional(),
});
const csrfToken = text.min(1);
const owner = z.object({
  authenticated: z.literal(true), role: z.literal("owner"), csrfToken,
  idleTimeout: number.positive(), absoluteTimeout: number.positive(),
  absoluteRemaining: number.positive().optional(),
  expiresIn: number.positive().optional(),
  activationRequired: z.literal(false).optional(),
});
const anonymous = z.object({
  authenticated: z.literal(false), csrfToken,
  activationRequired: z.boolean().optional(),
});
const session = z.discriminatedUnion("authenticated", [anonymous, owner]);
const logout = z.object({ authenticated: z.literal(false) });

const overviewItem = z.object({
  position: count, code: text, market: text, label: text, displayUnit: text,
  period: text, value, previousPeriod: text, previousCalendarMonth: value, pointInTimeReady: ready,
});
const overview = z.object({
  month: text.nullable(), items: overviewItem.array().length(16), availableMonths: text.array(),
});
const meta = z.object({
  code: text.min(1), name: text, recordType: z.enum(["raw", "derived"]), sourceKind: z.literal("private"),
  provider: text, publisher: text, frequency, unit: text, firstPeriod: text, lastPeriod: text,
  validCount: count, gapSlots: count, notes: text, batch: count.nullable(),
  pointInTimeReady: ready, caveats: text.array(), topics: topic.array(),
});
const catalog = z.object({ items: meta.array() });
const observation = z.object({
  period: text, obsDate: text.nullable(), value, publishDate: text.nullable(), flags: text,
});
const stats = z.object({
  count, validCount: count, latest: value, prev: value, min: value, max: value,
  mean: value, stdDev: value, p25: value, median: value, p75: value, latestPercentile: value,
});
const series = z.object({ meta, observations: observation.array() });
const cutoffMeta = z.object({
  mode: cutoffMode,
  unknownObsDatePolicy: z.literal("conservative_period_bounds"),
  excludedByCutoffCount: count,
  excludedUnknownObsDateCount: count,
  pointInTimeReady: ready,
});
const snapshotProvenance = z.object({
  snapshotId: text.min(1),
  contentDigest: text.nullable(),
  extractedAt: text.min(1),
});
const detail = series.extend({
  cutoffMode: cutoffMode.optional(),
  cutoffMeta: cutoffMeta.optional(),
  snapshot: snapshotProvenance.optional(),
  warnings: text.array().optional(),
  gaps: z.object({ gapSlots: count, missingPeriods: text.array() }), stats,
});
const columnTransformMeta = z.object({
  basePeriod: text.nullable(),
  baseValue: value,
  requestedBasePeriod: text.nullable(),
  status: z.enum(["ok", "zero_base", "negative_base", "missing_base"]),
  directionFlipped: z.boolean(),
  suggestedBasePeriod: text.nullable(),
  originalUnit: text,
  displayUnit: text,
  transform: transformMode,
});
const comparison = z.object({
  cutoffMode: cutoffMode.optional(),
  cutoffMeta: cutoffMeta.optional(),
  snapshot: snapshotProvenance.optional(),
  align,
  normalized: z.boolean(),
  transform: transformMode.optional(),
  baseMode: baseMode.optional(),
  eomMode: eomMode.optional(),
  excludeIncompleteMonth: z.boolean().optional(),
  columnMeta: z.record(columnTransformMeta).optional(),
  series: series.array().min(1).max(8),
  rows: z.array(z.object({
    period: text,
    values: z.record(value),
    obsDates: z.record(text.nullable()).optional(),
    publishDates: z.record(text.nullable()).optional(),
    asOf: text.nullable().optional(),
    partial: z.boolean().optional(),
    dateMismatch: z.boolean().optional(),
  })),
  warnings: text.array(),
});

const card = z.object({
  code: text, name: text, period: text.nullable(), value, unit: text, latestPercentile: value,
});
const cycle = z.object({
  pointInTimeReady: ready, method: text, inputs: z.record(text),
  trajectory: z.array(z.object({
    period: text, growthMomentum: value, inflation: value, inflationMomentum: value,
    ordersSpread: value, credit: value, termSpread: value, quadrant: text.nullable(),
  })),
});
const bundle = z.object({
  topic, raw: meta.array(), derived: meta.array(), cards: card.array(),
  sections: z.array(z.object({ key: text, title: text, cards: card.array() })),
  recommended: z.array(z.object({ label: text, codes: text.array(), align })),
  caveats: text.array(), cycle: cycle.nullable(), pointInTimeReady: ready,
});

export const privateContract = { health, session, owner, logout, overview, catalog, detail, comparison, bundle };

export type PrivateHealth = z.infer<typeof health>;
export type PrivateSession = z.infer<typeof session>;
export type PrivateOwnerSession = z.infer<typeof owner>;
export type PrivateCredentials = { password: string; totp?: string };
export type PrivateActivationPayload = {
  initialPassword: string;
  activationCode: string;
  newPassword: string;
  confirmPassword: string;
};
export type PrivateChangePasswordPayload = {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
};
export type PrivateApiErrorResponse = { error: string };
export type PrivateOverview = z.infer<typeof overview>;
export type PrivateOverviewItem = z.infer<typeof overviewItem>;
export type PrivateFrequency = z.infer<typeof frequency>;
export type PrivateSeriesMeta = z.infer<typeof meta>;
export type PrivateCatalog = z.infer<typeof catalog>;
export type PrivateCatalogFilters = {
  kind?: PrivateSeriesMeta["recordType"] | "all";
  topic?: PrivateTopicId;
  frequency?: PrivateFrequency;
  q?: string;
  batch?: number;
};
export type PrivateObservation = z.infer<typeof observation>;
export type PrivateSeriesStats = z.infer<typeof stats>;
export type PrivateSeriesDetail = z.infer<typeof detail>;
export type PrivateRange = { start?: string; end?: string };
export type PrivateCutoffMode = z.infer<typeof cutoffMode>;
export type PrivateCutoffMeta = z.infer<typeof cutoffMeta>;
export type PrivateSnapshotProvenance = z.infer<typeof snapshotProvenance>;
export type PrivateSeriesOptions = PrivateRange & { limit?: number; cutoffMode?: PrivateCutoffMode };
export type PrivateAlignment = z.infer<typeof align>;
export type PrivateTransformMode = z.infer<typeof transformMode>;
export type PrivateBaseMode = z.infer<typeof baseMode>;
export type PrivateEomMode = z.infer<typeof eomMode>;
export type PrivateColumnTransformMeta = z.infer<typeof columnTransformMeta>;
export type PrivateExportRequest = PrivateRange & {
  codes: readonly string[];
  align?: PrivateAlignment;
  eomMode?: PrivateEomMode;
  excludeIncompleteMonth?: boolean;
  cutoffMode?: PrivateCutoffMode;
  normalize?: boolean;
  transform?: PrivateTransformMode;
  baseMode?: PrivateBaseMode;
  basePeriod?: string;
};
export type PrivateComparisonRequest = PrivateExportRequest;
export type PrivateComparisonResult = z.infer<typeof comparison>;
export type PrivateTopicCard = z.infer<typeof card>;
export type PrivateBusinessCycle = z.infer<typeof cycle>;
export type PrivateTopicBundle = z.infer<typeof bundle>;
