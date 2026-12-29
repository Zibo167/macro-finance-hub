import {
  parseMacroCsv, prepareWorkbenchDataset, selectDataset, serializeDatasetToCsv, type MacroDataset, type MacroRow,
} from "../quant/csv";
import { annotateDataset, describeUpload, spreadDefinition, type DatasetMeta, type MacroColumn } from "../quant/datasets";
import { derivedId, type Aggregation, type MetricMetadata, type PeriodCoverage, type Provenance } from "../quant/metadata";
import { auditTimeIndex } from "../quant/timeIndex";
import { monetaryView, type M1Definition } from "./observations";
import { loadOfficial, sha256, type OfficialReader, type OfficialSnapshot } from "./snapshot";

const us: [string, string] = ["ust_10y_pct", "ust_2y_pct"];
const cn: [string, string] = ["cn_m1_yoy", "cn_m2_yoy"];
function column(key: string, label: string, isRate: boolean): MacroColumn {
  return { key, label, unit: "%", axis: "left", digits: 2, isRate };
}
const treasuryColumns = [column(us[1], "美债 2Y", true), column(us[0], "美债 10Y", true)];
const monetaryColumns = [column(cn[0], "M1 同比", false), column(cn[1], "M2 同比", false)];

export function officialMeta(data: MacroDataset): DatasetMeta {
  const metadata = data.metadata;
  if (!metadata || metadata.sourceKind !== "official") throw new Error("需要已核验的历史快照。");
  const treasury = metadata.seriesId === "us_treasury_par_yield";
  const legs = treasury ? treasuryColumns : monetaryColumns;
  const pair: [string, string] = metadata.spread
    ? [metadata.spread.left, metadata.spread.right] : treasury ? us : cn;
  return {
    id: treasury ? "us_treasury_history" : "cn_monetary_vintages", sourceKind: "official",
    name: metadata.label, frequency: "monthly", path: "", dateColumn: "date", description: metadata.assumptions,
    defaultSeries: [...pair], defaultSpread: [...pair],
    columns: data.columns.map(key => legs.find(c => c.key === key) ?? {
      key, label: legs.find(c => c.key === pair[0])!.label + " − " + legs.find(c => c.key === pair[1])!.label,
      unit: metadata.units[key], axis: "right", digits: 2,
    }),
  };
}

function dataset(rows: MacroRow[], legs: MacroColumn[], metadata: MetricMetadata, includeSpread: boolean) {
  const columns = legs.map(c => c.key);
  const data = selectDataset({
    metadata, dateColumn: "date", columns, rows, ignoredColumns: [], missingCounts: {},
    audit: auditTimeIndex(rows, columns),
  }, rows);
  return prepareWorkbenchDataset(data, { includeSpread });
}

function provenance(snapshot: OfficialSnapshot, coverage: PeriodCoverage[]): Pick<Provenance,
  "sourceKind" | "snapshotId" | "contentHash" | "coverage" | "validCount" | "inputVersions" |
  "lastPairDate" | "availableBy" | "firstSeenAt" | "publishedAt"> {
  return {
    sourceKind: "official", snapshotId: snapshot.snapshotId, contentHash: snapshot.contentHash,
    coverage, validCount: coverage.reduce((n, c) => n + c.validCount, 0),
    inputVersions: [...new Set(coverage.flatMap(c => c.inputVersions))],
    lastPairDate: coverage.findLast(c => c.lastPairDate)?.lastPairDate ?? null,
    availableBy: null, firstSeenAt: null, publishedAt: null,
  };
}

export function treasuryDataset(snapshot: OfficialSnapshot, aggregation: Aggregation, includeSpread = false) {
  if (aggregation !== "mean" && aggregation !== "eom") throw new Error("请选择月末或月均。");
  const { provider, sources, point_in_time } = snapshot.manifest.us;
  const coverage = snapshot.months.map(({ period, validCount, lastPairDate, qualityFlag, pairs }) => {
    const ref = sources.find(source => source.periods.includes(period))!;
    return {
      period, validCount, lastPairDate, qualityFlag, pairs: pairs.map(pair => [...pair] as typeof pair),
      inputVersions: us.map(key => key + "@" + ref.sha256_source_bytes),
      sources: [{ sourceUrl: ref.url, releaseId: ref.sha256_source_bytes,
        retrievedAt: ref.local_saved_utc, feedUpdated: ref.feed_updated }],
    };
  });
  const rows = snapshot.months.map(m => ({
    date: m.period, values: { ust_2y_pct: m[aggregation].two, ust_10y_pct: m[aggregation].ten },
  }));
  const label = "美国财政部 · 恒定期限名义平价收益率";
  const sourceUrl = "/official/snapshots/" + snapshot.snapshotId + "/manifest.json";
  const transformation = aggregation === "mean"
    ? "月均取月内有效同日利差的算术平均，两列收益率按相同配对日取均值"
    : "月末取当月最后一个双列有效日";
  const meta: MetricMetadata & Provenance = {
    ...provenance(snapshot, coverage), kind: "history", provider, label, source: provider, sourceUrl,
    seriesId: "us_treasury_par_yield", definition: "恒定期限名义平价收益率", point_in_time,
    releaseId: snapshot.manifest.file_sha256["us/ust_daily.csv"], version: snapshot.snapshotId,
    timePrecision: "unknown", retrievedAt: sources.map(s => s.local_saved_utc).sort().at(-1) ?? null,
    asOf: null, aggregation, formulaId: derivedId(...us), qualityFlag: snapshot.quality.us.partialMonth
      ? "partial_month" : coverage.some(c => c.qualityFlag === "missing_leg") ? "missing_leg" : "calendar_unverified",
    parameters: { dataset: "us_treasury_history", frequency: "monthly", aggregation },
    units: { ust_2y_pct: "%", ust_10y_pct: "%" }, sample: null,
    observationDate: snapshot.quality.us.asOf, transformation,
    assumptions: "恒定期限名义平价收益率不可与文章零息即期利差直接相减评估拟合误差。历史版本未核实，feed updated 不是公告时间，不用于严格实时回测。未独立核对完整市场日历。",
    spread: { ...spreadDefinition(treasuryColumns[1], treasuryColumns[0]), aggregation },
  };
  return dataset(rows, treasuryColumns, meta, includeSpread);
}

export function monetaryDataset(snapshot: OfficialSnapshot, definition: M1Definition, asOf: string, includeSpread = false) {
  const view = monetaryView(snapshot.facts, definition, asOf);
  const coverage = view.rows.map(point => ({
    period: point.period, validCount: point.spread === null ? 0 : 1, qualityFlag: point.qualityFlag,
    lastPairDate: point.spread === null ? null : point.period, availableBy: point.availableBy,
    inputVersions: [point.m1, point.m2].flatMap(fact => fact ? [fact.releaseId] : []),
    sources: [point.m1, point.m2].flatMap(fact => fact ? [{
      sourceUrl: fact.sourceUrl, releaseId: fact.releaseId, dateEvidenceUrl: fact.dateEvidenceUrl,
      reviewedOn: fact.reviewedOn, availableBy: fact.availableBy, retrievedAt: snapshot.manifest.cn.local_saved_utc ?? null,
    }] : []),
  }));
  const rows = view.rows.map(point => ({
    date: point.period, values: { cn_m1_yoy: point.m1?.value ?? null, cn_m2_yoy: point.m2?.value ?? null },
  }));
  const label = definition === "legacy" ? "中国 M1 原口径与 M2 同比" : "中国 M1 新口径与 M2 同比（含可比回溯）";
  const { provider, local_saved_utc } = snapshot.manifest.cn;
  const base = provenance(snapshot, coverage);
  const meta: MetricMetadata & Provenance = {
    ...base, kind: "history", provider, label, source: provider,
    sourceUrl: "/official/snapshots/" + snapshot.snapshotId + "/cn_vintages.csv",
    seriesId: "cn_monetary_vintages", definition, releaseId: snapshot.manifest.file_sha256["cn_vintages.csv"],
    version: snapshot.snapshotId, timePrecision: "cn_eod", retrievedAt: local_saved_utc ?? null,
    asOf, aggregation: null, formulaId: derivedId(...cn), qualityFlag: "sparse_vintages",
    parameters: { dataset: "cn_monetary_vintages", frequency: "monthly", asOf, definition },
    units: { cn_m1_yoy: "%", cn_m2_yoy: "%" }, sample: null, observationDate: base.lastPairDate,
    transformation: "先按北京时间日终可见日期和 M1 定义选择各指标最新版本，再计算同比增速差。",
    assumptions: "新口径包括个人活期存款、非银行支付机构客户备付金。跨口径不拼接，日终可见不能视作盘中已知。",
    spread: spreadDefinition(monetaryColumns[0], monetaryColumns[1]), modelBlock: view.modelBlock,
  };
  return dataset(rows, monetaryColumns, meta, includeSpread);
}

// The upload can select a version and date range, never a file path or formula.
export function rebuildOfficialSelection(snapshot: OfficialSnapshot, data: MacroDataset): MacroDataset | null {
  const info = data.metadata;
  if (!info || info.snapshotId !== snapshot.snapshotId || info.contentHash !== snapshot.contentHash) return null;
  let original: MacroDataset;
  if (info.seriesId === "us_treasury_par_yield" && info.aggregation) {
    original = treasuryDataset(snapshot, info.aggregation);
  } else if (info.seriesId === "cn_monetary_vintages" && info.asOf &&
      (info.definition === "legacy" || info.definition === "m1_2025")) {
    try {
      original = monetaryDataset(snapshot, info.definition, info.asOf);
    } catch {
      return null;
    }
  } else return null;
  // Recreate either order from the two local columns. Never execute a formula supplied by a file.
  const legs = officialMeta(original).columns;
  const left = legs.find(c => c.key === info.spread?.left);
  const right = legs.find(c => c.key === info.spread?.right);
  if (!left || !right || left === right) return null;
  return prepareWorkbenchDataset(original, {
    includeSpread: Boolean(info.spread?.columnId), start: data.rows[0].date, end: data.rows.at(-1)?.date,
    spread: spreadDefinition(left, right, info.spread?.unit === "bp"),
  });
}

// Verify the exact source bytes or reconstruct the selected export from a separately validated local version.
// Only the fixed index is consulted. No URL or path declared inside the upload is fetched.
export async function verifyOfficialUpload(raw: string, read?: OfficialReader): Promise<MacroDataset> {
  const parsed = parseMacroCsv(raw);
  const data = annotateDataset(parsed, describeUpload("本地 CSV", parsed));
  const info = data.metadata!;
  const state = await loadOfficial(read, info.snapshotId);
  if (!state.snapshot) return data;
  const snapshot = state.snapshot;
  const digest = await sha256(raw);
  const hashes = snapshot.manifest.file_sha256;
  const monthly = digest === hashes["us/ust_monthly.csv"];
  const wide = monthly || digest === hashes["us/ust_daily.csv"];
  if (!wide) {
    const candidate = rebuildOfficialSelection(snapshot, data);
    if (!candidate) return data;
    const expected = serializeDatasetToCsv(candidate);
    if (digest !== await sha256(raw.startsWith("\uFEFF") ? "\uFEFF" + expected : expected)) return data;
  }
  const verified = { ...info, verifiedAgainstSnapshot: true, snapshotId: snapshot.snapshotId,
    contentHash: snapshot.contentHash, claimedSource: info.claimedSource ?? snapshot.manifest.us.provider };
  if (!wide) return { ...data, metadata: verified };

  // The raw tables list 2Y first and have no metadata comment. Infer units and order only after a byte match.
  const [two, ten] = data.columns;
  const spread = spreadDefinition(column(ten, ten, true), column(two, two, true));
  return selectDataset({ ...data, metadata: {
    ...verified, spread, formulaId: derivedId(ten, two), inputVersions: [digest, digest],
    version: snapshot.snapshotId, releaseId: digest,
    units: Object.fromEntries(data.columns.map(key => [key, key.endsWith("_pct") ? "%" : key.endsWith("_bp") ? "bp" : "日"])),
    assumptions: monthly ? "两列收益率均为月末最后有效配对值。月均利差使用独立的 spread_mean_bp 列。"
      : "两列收益率为同日观察值，按 10Y 减 2Y 计算利差。",
  } }, data.rows);
}
