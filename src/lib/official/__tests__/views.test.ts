import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { modelData } from "../../pyodide/modelData";
import { dashboardSpread } from "../../quant/datasets";
import { selectDataset } from "../../quant/csv";
import { monetaryDataset, officialMeta, treasuryDataset } from "../datasets";
import { aggregateTreasury, monetaryPoint, monetaryView, parseMonetaryFacts } from "../observations";
import { loadOfficial, type OfficialReader } from "../snapshot";

const read: OfficialReader = path => readFile(join("public", path));
const loaded = await loadOfficial(read, "hub-v2-20261229");
if (!loaded.snapshot) throw new Error(loaded.error);
const snapshot = loaded.snapshot;

describe("US1–US3 · 按同日有效收益率聚合", () => {
  it("按原字节核验清单、质检和提取表，追溯各年度", () => {
    expect(loaded.state).toBe("ready");
    expect(snapshot.days).toHaveLength(749);
    expect(snapshot.months).toHaveLength(36);
    for (const [year, count] of Object.entries({ 2023: 250, 2024: 250, 2025: 249 })) {
      expect(snapshot.months.filter(m => m.period.startsWith(year)).reduce((s, m) => s + m.validCount, 0)).toBe(count);
      const source = snapshot.manifest.us.sources.find(s => s.first.startsWith(year))!;
      expect(source.sha256_source_bytes).toMatch(/^[a-f0-9]{64}$/);
      expect(source.feed_updated).not.toEqual(source.local_saved_utc);
    }
    expect(snapshot.months.at(-1)).toMatchObject({
      period: "2025-12", validCount: 22, lastPairDate: "2025-12-31",
      eom: { two: 3.47, ten: 4.18, spread: 71 }, mean: { spread: 1413 / 22 },
    });
    expect(snapshot.days.some(day => day.date === "2025-12-25")).toBe(false);
  });

  it.each(["eom", "mean"] as const)("口径 %s 同步至两列收益率、利差、样本与质检日期", mode => {
    const data = treasuryDataset(snapshot, mode);
    const meta = data.metadata!;
    const view = dashboardSpread(data.rows, meta.spread!, meta);
    expect(view.values).toEqual(snapshot.months.map(m => m[mode].spread));
    expect(view.latest?.toFixed(2)).toBe(mode === "mean" ? "64.23" : "71.00");
    expect(data.rows.at(-1)?.values.ust_10y_pct).toBe(snapshot.months.at(-1)![mode].ten);
    expect(officialMeta(data).defaultSpread).toEqual(["ust_10y_pct", "ust_2y_pct"]);
    expect(meta).toMatchObject({
      seriesId: "us_treasury_par_yield", sourceKind: "official", aggregation: mode,
      validCount: 749, lastPairDate: "2025-12-31", point_in_time: "unverified", availableBy: null, publishedAt: null,
      definition: "恒定期限名义平价收益率", assumptions: expect.stringContaining("不可与文章零息即期利差直接相减"),
    });
    const december = selectDataset(data, data.rows.slice(-1)).metadata!;
    expect(december).toMatchObject({ validCount: 22, lastPairDate: "2025-12-31" });
    expect(december.coverage).toHaveLength(1);
    expect(december.inputVersions).toHaveLength(2);
  });

  it("末日一腿为空时退至最近配对，0 有效，无配对和缺月分别标记", () => {
    const days = snapshot.days.slice(-22).map(row => ({ ...row }));
    days[21].two = null;
    const [m] = aggregateTreasury(days);
    expect(m.lastPairDate).toBe(days[20].date);
    expect(m.validCount).toBe(21);
    expect(m.qualityFlag).toBe("missing_leg");
    expect(m.eom.two).toBe(days[20].two);
    const [empty, gap, zero] = aggregateTreasury([
      { date: "2025-03-03", two: 0, ten: 0.45 }, { date: "2025-01-31", two: null, ten: 0 },
    ]);
    expect(empty).toMatchObject({ qualityFlag: "no_pair", eom: { spread: null }, mean: { spread: null } });
    expect(gap).toMatchObject({ qualityFlag: "missing_month", validCount: 0, lastPairDate: null });
    expect(zero).toMatchObject({ validCount: 1, eom: { spread: 45 }, mean: { spread: 45 } });
    expect(() => aggregateTreasury([...days, days[0]])).toThrow("重复日期");
  });

  it.each(["manifest.json", "quality.json", "us/ust_daily.csv", "us/ust_monthly.csv", "us/ust_coverage.csv", "cn_vintages.csv"])(
    "篡改 %s 时不使用未通过摘要验证的观测", async name => {
      const result = await loadOfficial(path => path.endsWith("/" + name) ? Promise.resolve(new Uint8Array()) : read(path));
      expect(result).toMatchObject({ state: "unavailable", snapshot: null });
      expect(result.error).toContain("SHA-256");
    });
  it("上次核验版可读时保留失败状态，指定无效版本不偷偷切换", async () => {
    const result = await loadOfficial(path => path.endsWith("/status.json") ?
      Promise.resolve(Buffer.from(JSON.stringify({ state: "stale", checkedAt: "2026-12-29", error: "更新失败" }))) : read(path));
    expect(result.state).toBe("stale");
    expect(result.snapshot?.snapshotId).toBe(snapshot.snapshotId);
    const invalid = await loadOfficial(read, "../datasets");
    expect(invalid.state).toBe("unavailable");
  });
});

describe("CN1–CN3 · 北京时间日终版本", () => {
  const facts = snapshot.facts;
  it.each([
    ["2024-12", "legacy", "2025-01-13", null],
    ["2024-12", "legacy", "2025-01-14", -8.7],
    ["2024-12", "legacy", "2025-02-13", -8.7],
    ["2024-12", "m1_2025", "2025-02-13", null],
    ["2025-01", "m1_2025", "2025-02-13", null],
    ["2024-12", "legacy", "2025-02-14", -8.7],
    ["2024-12", "m1_2025", "2025-02-14", -6.1],
    ["2025-01", "m1_2025", "2025-02-14", -6.6],
    ["2025-01", "legacy", "2025-02-14", null],
    ["2025-12", "m1_2025", "2025-12-31", null],
    ["2025-12", "m1_2025", "2026-01-14", null],
    ["2025-12", "m1_2025", "2026-01-15", -4.7],
    ["2025-12", "m1_2025", "2026-01-16", -4.7],
  ] as const)("%s / %s / %s → %s", (period, definition, asOf, spread) => {
    const result = monetaryPoint(facts, period, definition, asOf);
    expect(result.spread).toBe(spread);
    if (spread === null) expect(result.m1).toBeNull();
    else expect(result.m1?.availableBy).toBe(result.availableBy);
  });
  it("比较同口径相邻月份，保留反例、版本与证据而不跨越 10 个缺月", () => {
    expect(facts).toHaveLength(7);
    const view = monetaryView(facts, "m1_2025", "2026-01-15");
    expect(view.rows).toHaveLength(3);
    expect(view.rows[1]).toMatchObject({ change: -0.5, gapChange: 0.5, counterexample: expect.stringContaining("收窄 2.1") });
    expect(view.rows[2]).toMatchObject({ breakBefore: true, change: null, gapChange: null });
    const original = monetaryPoint(facts, "2024-12", "legacy", "2025-02-14");
    expect(original.m2).toEqual(view.rows[0].m2);
    expect(original.m1?.releaseId).not.toBe(view.rows[0].m1?.releaseId);
    expect(view.rows[0].m1?.sourceUrl).toContain("pbc.gov.cn");
    expect(view.rows[0].m1?.dateEvidenceUrl).toContain("thepaper.cn");
  });
  it("最新版本只在可见日生效，冲突、非法日期与盘中时间被拒", async () => {
    const revision = { ...facts[0], value: 1, availableBy: "2025-03-01", vintage: "revised", releaseId: "rev" };
    expect(monetaryPoint([...facts, revision], "2024-12", "legacy", "2025-02-28").spread).toBe(-8.7);
    expect(monetaryPoint([...facts, revision], "2024-12", "legacy", "2025-03-01").spread).toBe(-6.3);
    for (const asOf of ["2025-02-14T00:00:00Z", "2025-02-29", ""]) {
      expect(() => monetaryPoint(facts, "2024-12", "legacy", asOf)).toThrow();
    }
    const table = await readFile("macro-handoff-v2/data/cn_vintages.csv", "utf8");
    expect(() => parseMonetaryFacts(table + "\n" + table.split(/\r?\n/)[1])).toThrow("冲突");
  });
  it("样本审计与建模入口均阻止稀疏数据，未来值及版本不进入时点导出", () => {
    const data = monetaryDataset(snapshot, "m1_2025", "2025-12-31", true);
    expect(data.rows).toHaveLength(3);
    expect(data.audit.before.gapCount).toBe(10);
    expect(Object.values(data.rows[2].values)).toEqual([null, null, null]);
    expect(data.metadata?.inputVersions?.join()).not.toContain("2025-12");
    expect(data.metadata?.availableBy).toBe("2025-02-14");
    const sample = modelData(data, [data.columns[2]], "longest-contiguous");
    expect(sample.blockReason).toContain("连续样本不足");
    expect(sample.effectiveStats).toBeNull();
    expect(sample.rawStats.count).toBe(2);
  });
});
