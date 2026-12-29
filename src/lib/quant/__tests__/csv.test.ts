import { describe, expect, it } from "vitest";
import {
  computeCorrelationMatrix,
  computeDerivedSpread,
  computeSeriesStats,
  filterRowsByDateRange,
  normalizeBase100,
  parseMacroCsv,
  periodEnd,
  periodStart,
  recentStartDate,
  serializeDatasetToCsv,
} from "@/lib/quant/csv";

describe("宏观 CSV 解析与导出", () => {
  it("处理 BOM、CRLF、空行、千分位、引号内逗号与换行，并按日期升序排列", () => {
    const data = parseMacroCsv([
      '\uFEFF"说明","Period","收益率, ""年化""",成交额',
      '"北美,\r\n欧洲",2024-Q2,"2.1","1,234.50"',
      " ",
      "日本,2024-Q1,+.5,-1e-2",
      "",
    ].join("\r\n"));
    expect(data.dateColumn).toBe("Period");
    expect(data.columns).toEqual(['收益率, "年化"', "成交额"]);
    expect(data.ignoredColumns).toEqual(["说明"]);
    expect(data.rows).toEqual([
      { date: "2024-Q1", values: { '收益率, "年化"': 0.5, 成交额: -0.01 } },
      { date: "2024-Q2", values: { '收益率, "年化"': 2.1, 成交额: 1234.5 } },
    ]);
  });

  it.each(["date", "Period", "MONTH", "Quarter", "time"])("识别非首列日期字段 %s", key => {
    const data = parseMacroCsv(`x,地区,${key}\n2,美国,2020-01`);
    expect(data.dateColumn).toBe(key);
    expect(data.columns).toEqual(["x"]);
  });

  it("没有标准日期列名时回退至首个非数值列", () => {
    const data = parseMacroCsv("value,月份,说明\n1,2024/2,新\n2,2023/12,旧");
    expect(data.dateColumn).toBe("月份");
    expect(data.rows.map(row => row.date)).toEqual(["2023/12", "2024/2"]);
  });

  it("逐列计数缺失值，保留全空指标和零值", () => {
    const missing = ['""', "NA", "N/A", "null", "NaN", "-", "", " NULL "];
    const lines = missing.map((cell, i) => `202${i},${cell},,0`);
    const data = parseMacroCsv(["date,x,y,z", ...lines, "2028,1,,NA"].join("\n"));
    expect(data.missingCounts).toEqual({ x: 8, y: 9, z: 1 });
    expect(data.rows.slice(0, 8).every(row => row.values.x === null)).toBe(true);
    expect(data.rows[0].values.z).toBe(0);
  });

  it("上传的特殊列名不会改变对象原型或污染缺失计数", () => {
    const data = parseMacroCsv("date,__proto__,constructor\n2024,,1\n2025,2,3");
    expect(data.missingCounts["__proto__"]).toBe(1);
    expect(data.rows[1].values["__proto__"]).toBe(2);
    expect(data.rows[0].values["constructor"]).toBe(1);
  });

  it.each([
    ["", /至少需要 2 行/],
    ["date,x\n\n", /至少需要 2 行/],
    ["date,\n2020,1", /列名/],
    ["date,x,x\n2020,1,2", /重复/],
    ["date,x\n2020,1,2", /列数/],
    ["date,x,y\n2020,1", /列数/],
    ["date,x\n2020,\"2", /未闭合/],
    ['date,x\n2020,"2"x', /双引号/],
    ["date,文本\n2020,货币", /数值列/],
    ["date,文本\n2020,NA", /数值列/],
    ["date,x\n2020,1e999", /数值列/],
    ["a,b\n1,2", /日期列/],
    ["date,x\n,1", /缺少日期/],
    ["date,x\n2023-02-29,1", /无效日期/],
    ["date,x\n2023-Q5,1", /无效日期/],
  ])("拦截非法 CSV %s 并给出中文提示", (raw, message) => {
    expect(() => parseMacroCsv(raw)).toThrow(message);
  });

  it("仅导出所选区间，保留日期列名、转义字符和缺失单元格", () => {
    const data = parseMacroCsv('month,"x,""y""",z\n2025-01,1,2\n2025-02,3,NA\n2025-03,4,5');
    const rows = filterRowsByDateRange(data, "2025-02");
    const csv = serializeDatasetToCsv({ ...data, rows });
    expect(csv).toBe('month,"x,""y""",z\r\n2025-02,3,\r\n2025-03,4,5\r\n');
    expect(parseMacroCsv(csv).rows).toEqual(rows);
  });
});

describe("时间区间", () => {
  it("兼容季度、闰月和自然年，并按交集保留区间两端的观测", () => {
    expect(periodStart("2024-Q3")).toBe("2024-07-01");
    expect(periodEnd("2024Q3")).toBe("2024-09-30");
    expect(periodEnd("2024-02")).toBe("2024-02-29");
    expect(periodEnd("2023")).toBe("2023-12-31");
    const data = parseMacroCsv("date,x\n2023-Q4,0\n2024-Q1,1\n2024-Q2,2\n2024-Q3,3");
    expect(filterRowsByDateRange(data, "2024-03-31", "2024-04-01")).toEqual(data.rows.slice(1, 3));
    expect(filterRowsByDateRange(data, "", "2024-Q1")).toEqual(data.rows.slice(0, 2));
    expect(filterRowsByDateRange(data, "2024-Q2", "2024-Q1")).toEqual([]);
    expect(filterRowsByDateRange(data)).toEqual(data.rows);
    expect(filterRowsByDateRange(data, "2030")).toEqual([]);
  });

  it.each([[12, 1], [12, 5], [4, 1], [4, 3]])("每年 %i 期时，近 %i 年保留恰当期数", (freq, years) => {
    const observations = Array.from({ length: freq * 6 + 2 }, (_, i) => {
      const year = 2018 + Math.floor(i / freq);
      const period = i % freq + 1;
      return `${year}-${freq === 4 ? "Q" + period : String(period).padStart(2, "0")},1`;
    });
    const data = parseMacroCsv(["date,x", ...observations].join("\n"));
    const start = recentStartDate(data.rows, years);
    expect(filterRowsByDateRange(data, start)).toHaveLength(freq * years);
    expect(recentStartDate(data.rows, 0)).toBe(data.rows[0].date);
  });

  it("闰日回溯以去年二月末为界，缺少观测时不虚构日期", () => {
    const data = parseMacroCsv("date,x\n2023-02-28,1\n2023-03-01,2\n2024-02-29,3");
    expect(recentStartDate(data.rows, 1)).toBe("2023-03-01");
    expect(recentStartDate(data.rows, 5)).toBe("2023-02-28");
    expect(recentStartDate([], 1)).toBe("");
  });
});

describe("样本统计与派生序列", () => {
  it("首末值按时间顺序，分位数按排序后线性插值，标准差使用 n−1", () => {
    const values = Object.freeze([null, 7, null, 1, 9, 3, null]);
    const stats = computeSeriesStats(values);
    expect(stats).toMatchObject({
      count: 4, missingCount: 3, mean: 5, min: 1, p25: 2.5, median: 5, p75: 7.5,
      max: 9, first: 7, latest: 3, change: -4,
    });
    expect(stats.stdDev).toBeCloseTo(3.651483716701, 9);
  });

  it("单样本标准差未定义，全缺失时所有数值统计量为空", () => {
    expect(computeSeriesStats([null, 0])).toMatchObject({ mean: 0, stdDev: null, change: 0, median: 0 });
    expect(computeSeriesStats([null, null])).toEqual({
      count: 0, missingCount: 2, mean: null, stdDev: null, min: null, p25: null, median: null,
      p75: null, max: null, first: null, latest: null, change: null,
    });
  });

  it("基点换算保留缺口，倒挂比例以成对有效样本为分母，零利差不计倒挂", () => {
    const spread = computeDerivedSpread([2, 2, 4, null, 1, 3], [3, 0, null, 1, 1, null], 100);
    expect(spread.values).toEqual([-100, 200, null, null, 0, null]);
    expect(spread).toMatchObject({ min: -100, max: 200, latest: 0 });
    expect(spread.mean).toBeCloseTo(100 / 3, 9);
    expect(spread.negativeRatio).toBeCloseTo(1 / 3, 9);
    expect(computeDerivedSpread([0.5], [0.25]).latest).toBe(0.25);
  });

  it("无成对观测不报告利差或倒挂比例", () => {
    expect(computeDerivedSpread([null, 1], [2, null])).toEqual({
      values: [null, null], latest: null, mean: null, min: null, max: null, negativeRatio: null,
    });
  });

  it("首个非零有效值为 100，保留零和缺口，防止除零及溢出", () => {
    expect(normalizeBase100([0, null, 4, 2, 0, 6])).toEqual([0, null, 100, 50, 0, 150]);
    expect(normalizeBase100([-2, 1])).toEqual([100, -50]);
    expect(normalizeBase100([0, null, 0])).toEqual([null, null, null]);
    expect(normalizeBase100([Number.MIN_VALUE, 1])).toEqual([100, null]);
  });
});

describe("两两完整观测的相关矩阵", () => {
  it("每对指标单独剔除缺失值，满足对称性与单位对角线", () => {
    const data = parseMacroCsv("date,a,b,c\n2021,1,1,9\n2022,2,3,8\n2023,3,2,7\n2024,4,6,6\n2025,,1000,");
    const matrix = computeCorrelationMatrix(data.columns, data.rows);
    expect(matrix[0][1]).toBeCloseTo(7 / Math.sqrt(70), 9);
    expect(matrix[0][2]).toBeCloseTo(-1, 9);
    expect(matrix[1][2]).toBeCloseTo(-7 / Math.sqrt(70), 9);
    matrix.forEach((row, i) => {
      expect(row[i]).toBe(1);
      row.forEach((value, j) => expect(value).toBe(matrix[j][i]));
    });
  });

  it("零方差或不足两个成对样本的非对角元为空", () => {
    const data = parseMacroCsv("date,a,b,c\n2024,1,3,\n2025,2,3,8");
    expect(computeCorrelationMatrix(data.columns, data.rows)).toEqual([
      [1, null, null], [null, 1, null], [null, null, 1],
    ]);
    expect(computeCorrelationMatrix(["a", "b"], [])).toEqual([[1, null], [null, 1]]);
  });
});
