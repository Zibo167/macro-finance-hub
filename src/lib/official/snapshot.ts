import { z } from "zod";
import { aggregateTreasury, parseMonetaryFacts, parseTreasuryDays, records } from "./observations";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const version = z.object({
  snapshotId: id, contentHash: hash, manifestSha256: hash, qualitySha256: hash, validatedAt: z.string(),
});
const indexSchema = z.object({ current: id, previous: id.nullable(), versions: z.array(version) });
const statusSchema = z.object({
  state: z.enum(["ready", "stale", "unavailable"]), checkedAt: z.string(), error: z.string().nullable(),
});
const manifestSchema = z.object({
  snapshot_id: id, content_hash: hash, parser_version: z.string(), validated_at: z.string(),
  scope: z.string(), public_release: z.string(),
  file_sha256: z.object({
    "cn_vintages.csv": hash, "us/ust_coverage.csv": hash, "us/ust_daily.csv": hash, "us/ust_monthly.csv": hash,
  }).strict(),
  us: z.object({
    provider: z.string(), daily_count: z.number(), monthly_count: z.number(), point_in_time: z.literal("unverified"),
    sources: z.array(z.object({
      url: z.string().startsWith("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?"),
      first: z.string(), last: z.string(), periods: z.array(z.string()), count: z.number(),
      local_saved_utc: z.string(), feed_updated: z.string(), sha256_source_bytes: hash,
    })),
  }).passthrough(),
  cn: z.object({ provider: z.string(), rows: z.number(), local_saved_utc: z.string().optional() }).passthrough(),
});
const qualitySchema = z.object({
  snapshotId: id, contentHash: hash, result: z.literal("passed"), validatedAt: z.string(),
  us: z.object({
    validPairs: z.number(), monthCount: z.number(), lastPairDate: z.string().nullable(), byYear: z.record(z.number()),
    partialMonth: z.string().nullable(), asOf: z.string(), point_in_time: z.literal("unverified"),
  }).passthrough(),
  cn: z.object({ factCount: z.number(), observationMonths: z.array(z.string()) }).passthrough(),
}).passthrough();

export type OfficialReader = (path: string) => Promise<Uint8Array>;

async function localAsset(path: string) {
  const response = await fetch(path, { redirect: "error", cache: "no-store" });
  if (!response.ok) throw new Error("无法读取本地历史快照。");
  return new Uint8Array(await response.arrayBuffer());
}

export async function sha256(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

const decode = (data: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(data);

function validateMonths(months: ReturnType<typeof aggregateTreasury>, monthly: string, coverage: string) {
  const values = records(monthly, "date,ust_2y_eom_pct,ust_10y_eom_pct,spread_eom_bp,spread_mean_bp,valid_pairs");
  const audit = records(coverage, "month,last_paired_date,raw_rows,valid_pairs,status");
  if (values.length !== months.length || audit.length !== months.length) throw new Error("整月缺失。");
  months.forEach((m, i) => {
    const [period, two, ten, eom, mean, count] = values[i];
    const expected = [m.period, m.lastPairDate, m.rawCount, m.validCount, m.qualityFlag].join(",");
    if (period !== m.period || expected !== audit[i].join(",") || String(m.validCount) !== count ||
        [two, ten, eom, mean].some((v, j) => {
          const exact = [m.eom.two, m.eom.ten, m.eom.spread, m.mean.spread][j];
          return exact === null ? v !== "" : !v || !Number.isFinite(Number(v)) ||
            Math.abs(Number(v) - exact) > (j === 3 ? 5.00001e-7 : 1e-10);
        })) throw new Error(m.period + " 月度与逐日配对核验不符。");
  });
}

async function checkedSnapshot(entry: z.infer<typeof version>, read: OfficialReader) {
  const folder = "/official/snapshots/" + entry.snapshotId + "/";
  async function checked(name: string, expected: string) {
    const raw = await read(folder + name);
    if (await sha256(raw) !== expected) throw new Error(name + " SHA-256 不匹配。");
    return decode(raw);
  }
  const manifest = manifestSchema.parse(JSON.parse(await checked("manifest.json", entry.manifestSha256)));
  const quality = qualitySchema.parse(JSON.parse(await checked("quality.json", entry.qualitySha256)));
  const hashes = manifest.file_sha256;
  if (entry.snapshotId !== manifest.snapshot_id || quality.snapshotId !== entry.snapshotId ||
      quality.validatedAt !== entry.validatedAt || manifest.validated_at !== entry.validatedAt ||
      quality.contentHash !== entry.contentHash || manifest.content_hash !== entry.contentHash ||
      await sha256(JSON.stringify(hashes)) !== entry.contentHash) throw new Error("快照版本不一致。");
  const [cn, daily, monthly, coverage] = await Promise.all([
    checked("cn_vintages.csv", hashes["cn_vintages.csv"]), checked("us/ust_daily.csv", hashes["us/ust_daily.csv"]),
    checked("us/ust_monthly.csv", hashes["us/ust_monthly.csv"]), checked("us/ust_coverage.csv", hashes["us/ust_coverage.csv"]),
  ]);
  const facts = parseMonetaryFacts(cn);
  const days = parseTreasuryDays(daily);
  const months = aggregateTreasury(days);
  validateMonths(months, monthly, coverage);
  if (facts.length !== manifest.cn.rows || facts.length !== quality.cn.factCount ||
      days.length !== manifest.us.daily_count || months.length !== manifest.us.monthly_count ||
      months.length !== quality.us.monthCount || months.reduce((s, m) => s + m.validCount, 0) !== quality.us.validPairs ||
      months.some(m => manifest.us.sources.filter(source => source.periods.includes(m.period)).length !== 1) ||
      [...new Set(facts.map(f => f.period))].sort().join() !== quality.cn.observationMonths.join()) {
    throw new Error("快照覆盖情况与质检报告不符。");
  }
  return { ...entry, manifest, quality, facts, days, months };
}

export type OfficialSnapshot = Awaited<ReturnType<typeof checkedSnapshot>>;
export type OfficialState =
  | { state: "ready" | "stale"; snapshot: OfficialSnapshot; error: string | null }
  | { state: "unavailable"; snapshot: null; error: string };

// Only fixed, same-origin files. A corrupt current version may fall back to a separately verified previous one.
export async function loadOfficial(read: OfficialReader = localAsset, snapshotId?: string): Promise<OfficialState> {
  try {
    const status = statusSchema.parse(JSON.parse(decode(await read("/official/status.json"))));
    if (status.state === "unavailable") throw new Error(status.error ?? "历史数据暂缺。");
    const index = indexSchema.parse(JSON.parse(decode(await read("/official/index.json"))));
    const load = async (target: string) => {
      const matching = index.versions.filter(v => v.snapshotId === target);
      if (matching.length !== 1) throw new Error("历史快照版本无效。");
      return checkedSnapshot(matching[0], read);
    };
    try {
      return { state: status.state, snapshot: await load(snapshotId ?? index.current), error: status.error };
    } catch (error) {
      if (snapshotId || !index.previous || index.previous === index.current) throw error;
      return { state: "stale", snapshot: await load(index.previous), error: "当前快照校验失败，已退回上次核验版。" };
    }
  } catch (error) {
    const reason = error instanceof Error && !(error instanceof z.ZodError) ? error.message : "索引或清单异常。";
    return { state: "unavailable", snapshot: null, error: "历史观测暂缺，" + reason };
  }
}
