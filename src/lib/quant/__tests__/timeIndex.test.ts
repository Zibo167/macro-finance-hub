import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { filterRowsByDateRange, parseMacroCsv, selectDataset, serializeDatasetToCsv } from "../csv";
import { auditTimeIndex, prepareTimeSeries, TimeIndexConflictError } from "../timeIndex";

function fixture(name: string) {
  return readFileSync(join("macro-handoff", "05_测试样例", name + ".csv"), "utf8");
}

describe("真实交接样例的日历审计", () => {
  it("连续对照组有 59 个相邻月差，乱序样例在排序后与其逐值一致", () => {
    const regular = parseMacroCsv(fixture("regular"));
    const unsorted = parseMacroCsv(fixture("unsorted"));
    expect(regular.audit.wasUnsorted).toBe(false);
    expect(unsorted.audit.wasUnsorted).toBe(true);
    expect(unsorted.rows).toEqual(regular.rows);
    const prepared = prepareTimeSeries(regular.rows, regular.columns);
    expect(prepared).toMatchObject({
      strategy: "continuous", intervals: [{ start: "2020-01", end: "2024-12", count: 60 }],
      audit: { frequency: "monthly", before: { gapCount: 0 }, after: { gapCount: 0 }, alignmentLoss: 0 },
    });
    expect(prepared.differenceSegments[0]).toHaveLength(59);
    const reversed = prepareTimeSeries(regular.rows.slice().reverse(), regular.columns);
    expect(reversed.audit.wasUnsorted).toBe(true);
    expect(reversed.differenceSegments).toEqual(prepared.differenceSegments);
  });

  it.each(["missing_month", "missing_value"])("%s 在清洗前后分别定位缺口，禁止跨期差分", name => {
    const { audit, rows, columns } = parseMacroCsv(fixture(name));
    const missingRow = name === "missing_month";
    expect(audit.before).toMatchObject({
      count: missingRow ? 59 : 60, gaps: missingRow ? ["2022-02"] : [],
    });
    expect(audit.after).toMatchObject({ count: 59, gaps: ["2022-02"], gapCount: 1 });
    expect(audit.alignmentLoss).toBe(missingRow ? 0 : 1);
    expect(audit.alignmentLossByColumn).toEqual({ series_a: 0, series_b: missingRow ? 0 : 1 });
    expect(audit.missingByColumn).toEqual({ series_a: missingRow ? [] : ["2022-02"], series_b: [] });
    for (const selected of [["series_a"], columns]) {
      expect(() => prepareTimeSeries(rows, selected)).toThrow(/时间缺口.*2022-02.*最长连续区间.*分段差分/);
      const longest = prepareTimeSeries(rows, selected, "longest-contiguous");
      expect(longest.intervals).toEqual([{ start: "2022-03", end: "2024-12", count: 34 }]);
      expect(longest.rows).toHaveLength(34);
      expect(longest.differenceSegments[0]).toHaveLength(33);
      const segmented = prepareTimeSeries(rows, selected, "segmented-diff");
      expect(segmented.rows).toEqual([]);
      expect(segmented.intervals).toEqual([
        { start: "2020-01", end: "2022-01", count: 25 },
        ...longest.intervals,
      ]);
      const [first, second] = segmented.differenceSegments;
      expect(first.length + second.length).toBe(57);
      expect(first.at(-1)?.date).toBe("2022-01");
      expect(second[0].date).toBe("2022-04");
      expect(second[0].values.series_a).toBeCloseTo(103.1 - 104, 10);
      expect(segmented.differenceSegments.flat().some(d => d.date === "2022-03")).toBe(false);
    }
  });

  it("B 单列在看板传数并重读后仍有 60 期，缩小区间后重新审计", () => {
    const original = parseMacroCsv(fixture("missing_value"));
    const data = parseMacroCsv(serializeDatasetToCsv(original));
    const b = prepareTimeSeries(data.rows, ["series_b"]);
    expect(b.audit.after.count).toBe(60);
    expect(b.audit.alignmentLoss).toBe(0);
    expect(b.differenceSegments[0]).toHaveLength(59);
    expect(b.differenceSegments[0][24].date).toBe("2022-02");
    expect(Object.keys(b.differenceSegments[0][24].values)).toEqual(["series_b"]);
    expect(() => prepareTimeSeries(data.rows, ["series_a"])).toThrow("2022-02");
    const late = selectDataset(data, filterRowsByDateRange(data, "2022-03"));
    expect(late.audit.after).toMatchObject({ count: 34, gapCount: 0 });
    expect(late.missingCounts).toEqual({ series_a: 0, series_b: 0 });
  });

  it("重复月份在导入时展示两条冲突记录，清洗缺值和选择策略均不能绕过", () => {
    const duplicate = fixture("duplicate");
    expect(() => parseMacroCsv(duplicate)).toThrow(TimeIndexConflictError);
    expect(() => parseMacroCsv(duplicate)).toThrow(/2022-02.*106\.65.*40\.68.*102\.4.*44\.2/);
    const rows = [
      { date: "2022-02", values: { x: null } },
      { date: "2022/2", values: { x: 1 } },
      { date: "202202", values: { x: 1 } },
    ];
    expect(auditTimeIndex(rows, ["x"]).duplicates).toEqual([{ date: "2022-02", rows }]);
    for (const strategy of [undefined, "longest-contiguous", "segmented-diff"] as const) {
      expect(() => prepareTimeSeries(rows, ["x"], strategy)).toThrow(TimeIndexConflictError);
    }
  });
});

describe("日历边界与多列对齐", () => {
  it("记录首尾裁剪及不同列的对齐损失，首尾缺失不充当中间缺口", () => {
    const { rows, columns } = parseMacroCsv("date,a,b\n2020,,1\n2021,0,2\n2022,1,3\n2023,2,");
    const { audit, intervals } = prepareTimeSeries(rows, columns);
    expect(audit).toMatchObject({
      trimmedStart: 1, trimmedEnd: 1, alignmentLoss: 2, alignmentLossByColumn: { a: 1, b: 1 },
      before: { count: 4, gaps: [] }, after: { count: 2, gaps: [] },
    });
    expect(intervals).toEqual([{ start: "2021", end: "2022", count: 2 }]);
  });

  it.each([
    ["2020", "2022", "annual", "2021"],
    ["2020q4", "2021-Q2", "quarterly", "2021-Q1"],
    ["2020/12", "202102", "monthly", "2021-01"],
    ["2024-02-28", "2024/3/1", "daily", "2024-02-29"],
  ])("按日期格式检查 %s 至 %s 之间的真实缺口", (a, b, frequency, missing) => {
    const { rows, columns, audit } = parseMacroCsv(`date,x\n${a},1\n${b},2`);
    expect(audit).toMatchObject({ frequency, after: { gaps: [missing] } });
    expect(prepareTimeSeries(rows, columns, "longest-contiguous").rows).toEqual([rows[0]]);
    expect(prepareTimeSeries(rows, columns, "segmented-diff").differenceSegments).toEqual([[], []]);
  });

  it("空序列可审计但不可建模，不静默接受混频记录", () => {
    const { rows } = parseMacroCsv("date,x,y\n2024,,1\n2025,,2");
    expect(auditTimeIndex(rows, ["x"]).after).toMatchObject({ start: null, end: null, count: 0 });
    expect(() => prepareTimeSeries(rows, ["x"])).toThrow("没有完整观测");
    expect(() => parseMacroCsv("date,x\n2024-Q1,1\n2024-04,2")).toThrow("频率");
  });

  it("有限观测相减溢出时拦截非有限差分", () => {
    const { rows, columns } = parseMacroCsv("date,x\n2020,-1e308\n2021,1e308");
    expect(() => prepareTimeSeries(rows, columns, "segmented-diff")).toThrow("差分超出有限数值范围");
  });

  it("超长空档保留完整期数，限制列举日期的内存开销", () => {
    const { audit } = parseMacroCsv("date,x\n0001-01,1\n9999-12,2");
    expect(audit.after.gapCount).toBe(9999 * 12 - 2);
    expect(audit.after.gaps).toHaveLength(1000);
    expect(audit.after.gaps[0]).toBe("0001-02");
  });
});
