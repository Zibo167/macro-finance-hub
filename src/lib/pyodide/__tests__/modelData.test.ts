import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseMacroCsv } from "../../quant/csv";
import { modelData } from "../modelData";

function fixture(name: string) {
  return parseMacroCsv(readFileSync(join("macro-handoff-v2", "fixtures", name + ".csv"), "utf8"));
}

describe("F2 与 R2–R3 建模前的双样本统计", () => {
  const gaps = fixture("missing_month");
  const a = ["series_a"];

  it("未选缺口策略时只返回有效观测，切换至最长区间立即重算", () => {
    const before = modelData(gaps, a);
    expect(before.blockReason).toContain("2022-02");
    expect(before.effectiveStats).toBeNull();
    const longest = modelData(gaps, a, "longest-contiguous");
    expect(longest.rawStats).toEqual(before.rawStats);
    expect(longest.rawStats).toMatchObject({
      start: "2020-01", end: "2024-12", count: 59,
      mean: expect.closeTo(104.3922, 4), stdDev: expect.closeTo(2.8393, 4),
    });
    expect(longest.blockReason).toBeNull();
    expect(longest.effectiveStats).toMatchObject({
      start: "2022-03", end: "2024-12", count: 34,
      mean: expect.closeTo(105.9291, 4), stdDev: expect.closeTo(2.3512, 4),
    });
    expect(longest.payload.values).toEqual(before.payload.values);
  });

  it("分段只汇总有效相邻差分，第二段从四月开始且不含跨月跳变", () => {
    const segmented = modelData(gaps, a, "segmented-diff");
    expect(segmented.effectiveStats).toMatchObject({ count: 57, transform: "diff" });
    expect(segmented.effectiveStats!.max).toBeLessThan(4);
    expect(segmented.segments).toMatchObject([
      { interval: { count: 25 }, stats: { count: 24, start: "2020-02", end: "2022-01" } },
      { interval: { count: 34 }, stats: { count: 33, start: "2022-04", end: "2024-12" } },
    ]);
    const [first, second] = segmented.segments.map(segment => segment.stats);
    expect(segmented.effectiveStats!.mean).toBeCloseTo((first.mean! * 24 + second.mean! * 33) / 57, 12);
    expect(second).toEqual(modelData(gaps, a, "longest-contiguous", { transform: "diff" }).effectiveStats);
  });

  it("先按区间裁切，再求相邻对数收益率，模型仍收到区间内原值", () => {
    const range = { startDate: "2022-03", endDate: "2022-05" };
    const selection = modelData(gaps, a, undefined, { ...range, transform: "pct_return" });
    expect(selection.rawStats).toMatchObject({ start: "2022-03", count: 3 });
    expect(selection.effectiveStats).toMatchObject({ start: "2022-04", end: "2022-05", count: 2 });
    expect(selection.payload.dates).toEqual(["2022-03", "2022-04", "2022-05"]);
    const values = selection.payload.values.map(([value]) => value!);
    expect(selection.effectiveStats!.first).toBeCloseTo(100 * Math.log(values[1] / values[0]), 10);
    const invalid = modelData(parseMacroCsv("date,x\n2020,0\n2021,4"), ["x"], undefined, { transform: "pct_return" });
    expect(invalid.blockReason).toContain("大于零");
    expect(invalid.effectiveStats).toBeNull();
  });

  it("每次换列重新对齐，联合摘要按列给出统计量，零值不作为空值", () => {
    const data = fixture("missing_value");
    const b = ["series_b"];
    const selections = [a, b, a, [...a, ...b]].map(columns => modelData(data, columns));
    expect(selections.map(({ rawStats }) => rawStats.count)).toEqual([59, 60, 59, 59]);
    expect(selections.map(({ effectiveStats }) => effectiveStats?.count)).toEqual([undefined, 60, undefined, undefined]);
    const joint = modelData(data, [...a, ...b], "longest-contiguous");
    expect(joint.effectiveStats!.byColumn.series_b.count).toBe(34);
    expect(joint.rawStats.byColumn.series_b.count).toBe(59);
    expect(modelData(parseMacroCsv("date,x\n2020,0\n2021,4"), ["x"]).effectiveStats?.mean).toBe(2);
  });

  it("重复月份拦截，乱序文件重排后每列结果与连续样本相同", () => {
    expect(() => fixture("duplicate")).toThrow(/2022-02/);
    const keys = ["series_a", "series_b"];
    const regular = modelData(fixture("regular"), keys);
    const sorted = modelData(fixture("unsorted"), keys);
    expect(sorted.audit.wasUnsorted).toBe(true);
    expect(sorted.rawStats).toEqual(regular.rawStats);
    expect(sorted.effectiveStats).toEqual(regular.effectiveStats);
  });
});
