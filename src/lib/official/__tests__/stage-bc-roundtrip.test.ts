import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prepareWorkbenchDataset, serializeDatasetToCsv } from "../../quant/csv";
import { dashboardSpread, describeUpload, spreadDefinition } from "../../quant/datasets";
import { monetaryDataset, officialMeta, treasuryDataset, verifyOfficialUpload } from "../datasets";
import { monetaryView } from "../observations";
import { loadOfficial, type OfficialReader } from "../snapshot";
import { createDashboardTransfer, restoreDashboardTransfer } from "../transfer";

const read: OfficialReader = path => readFile(join("public", path));
const state = await loadOfficial(read, "hub-v2-20261229");
if (!state.snapshot) throw new Error(state.error);
const snapshot = state.snapshot;

describe("X1 · 快照宽表与用户选择的减法方向", () => {
  it("CN3 · 观察月变化后，缺口的起止与月数仍来自相邻观察日期", () => {
    const facts = snapshot.facts.filter(fact => fact.period !== "2025-01");
    const { rows } = monetaryView(facts, "m1_2025", "2026-01-15");
    expect(rows.at(-1)).toMatchObject({
      gap: { count: 11, start: "2025-01", end: "2025-11" }, breakBefore: true, change: null, gapChange: null,
    });
  });

  it.each(["monthly", "daily"])("核对过的美债 %s 原始宽表保留 10Y − 2Y 百分数及 bp 单位", async frequency => {
    const csv = await readFile(join("public/official/snapshots", snapshot.snapshotId, "us", `ust_${frequency}.csv`), "utf8");
    const data = await verifyOfficialUpload(csv, read);
    expect(data.metadata).toMatchObject({ kind: "upload", sourceKind: "upload", verifiedAgainstSnapshot: true });
    const { defaultSpread } = describeUpload("local.csv", data);
    const [two, ten] = data.columns;
    expect(defaultSpread).toEqual([ten, two]);
    expect(data.metadata!.units).toMatchObject({ [two]: "%", [ten]: "%", [data.columns[2]]: "bp" });
    const spread = dashboardSpread(data.rows, data.metadata!.spread!, data.metadata);
    data.rows.forEach((row, index) => {
      expect(spread.values[index]).toBeCloseTo(row.values[data.columns[2]]!, 8);
    });
    const altered = await verifyOfficialUpload(csv.replace("3.47", "3.46"), read);
    expect(altered.metadata?.verifiedAgainstSnapshot).not.toBe(true);
    expect(altered.metadata?.sourceKind).toBe("upload");
  });

  it.each(["mean", "eom"] as const)("交换 %s 配对后导出、重导和传数均保留用户选定的方向", async aggregation => {
    const data = treasuryDataset(snapshot, aggregation);
    const meta = officialMeta(data);
    const [two, ten] = meta.columns;
    const spread = spreadDefinition(two, ten);
    for (const includeSpread of [false, true]) {
      const message = createDashboardTransfer(meta, data, { start: "2025-12", includeSpread, spread });
      const restored = await restoreDashboardTransfer(message, [], read);
      expect(restored.meta.defaultSpread).toEqual([two.key, ten.key]);
      const csv = serializeDatasetToCsv(restored.data);
      const uploaded = await verifyOfficialUpload(csv, read);
      expect(uploaded.metadata).toMatchObject({
        sourceKind: "upload", verifiedAgainstSnapshot: true, validCount: 22, aggregation,
        spread: { left: two.key, right: ten.key, aggregation },
      });
      if (includeSpread) {
        const key = uploaded.metadata!.spread!.columnId!;
        expect(uploaded.rows[0].values[key]).toBe(-snapshot.months.at(-1)![aggregation].spread!);
        expect(restored.meta.columns.at(-1)?.label).toBe(two.label + " − " + ten.label);
      }
      expect((await verifyOfficialUpload(csv.replace("× 100", "× 1"), read)).metadata?.verifiedAgainstSnapshot).not.toBe(true);
    }
  });

  it("按日终筛选后反向的 M2 − M1 可复核，不能由传输绕过样本限制", async () => {
    const data = monetaryDataset(snapshot, "m1_2025", "2025-02-14");
    const meta = officialMeta(data);
    const [m1, m2] = meta.columns;
    for (const bp of [true, false]) {
      const selection = prepareWorkbenchDataset(data, {
        spread: spreadDefinition(m2, m1, bp), includeSpread: true, start: "2025-01",
      });
      const uploaded = await verifyOfficialUpload(serializeDatasetToCsv(selection), read);
      expect(uploaded.metadata).toMatchObject({ sourceKind: "upload", verifiedAgainstSnapshot: true, validCount: 1 });
      const key = uploaded.metadata!.spread!.columnId!;
      expect(uploaded.rows[0].values[key]).toBeCloseTo((7 - 0.4) * (bp ? 100 : 1));
      expect(uploaded.rows.at(-1)?.values[key]).toBeNull();
      expect(() => createDashboardTransfer(meta, uploaded, { includeSpread: true })).toThrow("样本不足");
    }
  });
});
