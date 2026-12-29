// @vitest-environment jsdom
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { Results } from "@/components/workbench/Results";
import { computeSeriesStats, parseMacroCsv, prepareWorkbenchDataset } from "../../quant/csv";
import { annotateDataset, describeUpload, macroDatasets } from "../../quant/datasets";
import { decideAdf, integrationOrder } from "../../quant/econometrics";
import { prepareTimeSeries, type GapStrategy } from "../../quant/timeIndex";
import { modelData } from "../modelData";
import { pythonScripts, reproductionCode } from "../scripts";
import type { AdfSettings, ModelData, ModelIssue, ModelRequest, ModelResult } from "../types";

const read = (filename: string) => readFileSync(join("macro-handoff-v2", "fixtures", filename), "utf8");
const cases: {
  regression: "c" | "ct"; autolag: "AIC" | "BIC"; lag: number; nobs: number;
  statistic_display: number; critical_5pct_display: number; p_display: string;
  reject_by_critical_5pct: boolean; flag_disagreement: boolean;
}[] = JSON.parse(read("adf_cases.json").trimStart());
const critical = { "1%": -3.5, "5%": -2.9, "10%": -2.6 };

describe("ADF 的未舍入左尾临界规则", () => {
  it.each(cases)("$regression+$autolag 与交接判定样例相符", row => {
    const p = row.p_display === "<0.0001" ? 0.00001 : Number(row.p_display);
    const decision = decideAdf(row.statistic_display, { ...critical, "5%": row.critical_5pct_display }, p);
    expect(decision.reject5pct).toBe(row.reject_by_critical_5pct);
    expect(decision.disagreement).toBe(row.flag_disagreement);
    expect(integrationOrder({ reject5pct: false }, decision))
      .toBe(row.reject_by_critical_5pct ? "I(1)" : "undetermined");
  });

  it.each([
    [-3.50000001, 0.049, "***", false], [-3.5, 0.01, "**", false],
    [-2.90000001, 0.05, "**", true], [-2.9, 0.049, "*", true],
    [-2.89999999, 0.01, "*", true], [-2.6, 0.07, "", false],
  ] as const)("统计量 %s 与近似 p %s", (stat, p, stars, disagreement) => {
    expect(decideAdf(stat, critical, p)).toMatchObject({ stars, disagreement, reject5pct: stat < -2.9 });
  });

  it("原序列平稳优先，非法输入不生成判定", () => {
    expect(integrationOrder({ reject5pct: true }, { reject5pct: false })).toBe("I(0)");
    expect(() => decideAdf(NaN, critical, 0)).toThrow();
  });
});

const rates = macroDatasets[0];
const data = annotateDataset(parseMacroCsv(readFileSync(join("public", rates.path), "utf8")), rates);
const cpi = modelData(data, ["us_cpi_yoy"]).payload;
const withSpread = prepareWorkbenchDataset(data, { includeSpread: true });
const derived = modelData(withSpread, [withSpread.columns.at(-1)!], undefined, { startDate: "2023-01" }).payload;
const edited = structuredClone(derived);
edited.values[0][0] = edited.values[0][0]! + 1;
const aic: AdfSettings = { regression: "c", autolag: "AIC", lag: 1 };
const bic: AdfSettings = { ...aic, autolag: "BIC" };

function adf(input: ModelData, settings = aic): ModelRequest {
  return { task: "adf", payload: { ...input, ...settings } };
}
function joint(input: ModelData, adfSettings?: AdfSettings): ModelRequest {
  return { task: "coint_var", payload: {
    ...input, y: input.columns[0], x: input.columns[1], mode: "auto", lag: "auto", adfSettings,
  } };
}
function arima(input: ModelData, adfSettings: AdfSettings, d: 1 | "auto" = "auto"): ModelRequest {
  return { task: "arima", payload: { ...input, p: 1, d, q: 1, h: 12, adfSettings } };
}

function sample(name: string, columns = ["series_a"], strategy?: GapStrategy) {
  const raw = parseMacroCsv(read(name + ".csv"));
  return modelData(annotateDataset(raw, describeUpload(name + ".csv", raw)), columns, strategy).payload;
}
const gaps = sample("missing_month");
const segmented = sample("missing_value", ["series_a", "series_b"], "segmented-diff");
const longest = sample("missing_value", ["series_a", "series_b"], "longest-contiguous");
const trimmed = sample("regular", ["series_a", "series_b"]);
trimmed.values[0][0] = null;
trimmed.values[trimmed.values.length - 1][1] = null;

it("复现代码包含 Worker 原文、未清洗样本、处理策略与实际区间", () => {
  for (const request of [adf(cpi), arima(cpi, bic), joint(segmented), joint(longest)]) {
    const code = reproductionCode(request);
    expect(code).toContain(pythonScripts[request.task]);
    expect(code).toContain('stat < critical["5%"]');
    const payload = code.split("\n").find(line => line.startsWith("payload_json = "))!;
    expect(JSON.parse(JSON.parse(payload.slice("payload_json = ".length)))).toEqual(request.payload);
    if (request.payload.gapStrategy) {
      expect(code).toContain("# 处理策略 " + request.payload.gapStrategy);
      expect(code).toContain("2022-03 至 2024-12（34 期）");
    }
  }
  expect(reproductionCode(joint(segmented))).toContain("2020-01 至 2022-01（25 期）");
  for (const script of Object.values(pythonScripts)) {
    expect(script).toContain("frame, selection = prepare_sample(options)");
    expect(script).not.toContain(".dropna()");
  }
});

// Run the actual exports in a single local interpreter. Plain Node installations still run the reference tests.
const python = ["python", "python3"].find(cmd => spawnSync(cmd, ["-c",
  "import statsmodels.api, pandas, scipy, numpy"], { timeout: 30_000 }).status === 0);
const driver = `
import contextlib, io, json, sys
results = {}
for name, code in json.load(sys.stdin).items():
    scope = {}
    with contextlib.redirect_stdout(io.StringIO()) as output:
        exec(code, scope)
    results[name] = json.loads(output.getvalue())
    if name == "cpi":
        decision = scope["adf_decision"]
        critical = {"1%": -3.5, "5%": -2.9, "10%": -2.6}
        results["boundary"] = [decision(t, p, critical, "原序列") for t, p in
                               [(-2.9, 0.049), (-2.90000001, 0.05)]]
print(json.dumps(results, ensure_ascii=False, allow_nan=False))
`;

function rawSingle(name: string): ModelData {
  const records = read(name + ".csv").trim().split(/\r?\n/).slice(1).map(line => line.split(","));
  return { columns: ["series_a"], dates: records.map(r => r[0]), values: records.map(r => [Number(r[1])]) };
}

const noise = (i: number) => Math.sin(1.72 * i * i + 0.19 * i);
const stationary: ModelData = {
  dates: cpi.dates.slice(1), columns: ["x", "y"],
  values: cpi.dates.slice(1).map((_, i) => [noise(i), noise(i + 93)]),
};
// The original borderline difference becomes the level. A p-driven VAR would choose levels here.
const borderline: ModelData = {
  ...stationary, values: stationary.values.map(([x], i) => [x, cpi.values[i + 1][0]! - cpi.values[i][0]!]),
};
const requests = {
  cpi: adf(cpi), bic: adf(cpi, bic), trend: adf(cpi, { ...aic, regression: "ct" }),
  spread: adf(derived), edited: adf(edited),
  fixed: adf(cpi, { ...aic, autolag: "fixed", lag: 0 }),
  regular: adf(rawSingle("regular")), unsorted: adf(rawSingle("unsorted")),
  duplicate: adf({ ...rawSingle("duplicate"), gapStrategy: "longest-contiguous" }),
  missing: adf(gaps), value: adf(sample("missing_value")), onlyB: adf(sample("missing_value", ["series_b"])),
  longest: adf({ ...gaps, gapStrategy: "longest-contiguous" }),
  segments: adf({ ...gaps, gapStrategy: "segmented-diff" }),
  jointGap: joint(sample("missing_value", ["series_a", "series_b"])),
  jointLong: joint(longest), jointSegments: joint(segmented),
  trimmed: joint(trimmed),
  unknown: joint(modelData(data, ["us_cpi_yoy", "us_10y"]).payload),
  unknownTrend: joint(modelData(data, ["us_cpi_yoy", "cn_10y"]).payload, { ...aic, regression: "ct" }),
  insufficient: adf({ ...cpi, metadata: { ...cpi.metadata!, modelBlock: "观察月不足，禁止拟合。" } }),
  jointBic: joint(modelData(data, ["us_cpi_yoy", "us_10y"]).payload, bic),
  eligible: joint(modelData(data, ["us_10y", "cn_10y"]).payload),
  extraVar: { task: "coint_var", payload: {
    ...modelData(data, ["us_cpi_yoy", "us_10y", "cn_10y"]).payload,
    y: "us_10y", x: "cn_10y", mode: "auto", lag: "auto",
  } },
  stationary: joint(stationary), borderline: joint(borderline),
  autoUnknown: arima(cpi, aic), autoOne: arima(cpi, bic), manual: arima(cpi, aic, 1),
  autoZero: arima({ ...stationary, columns: ["x"], values: stationary.values.map(([x]) => [x]) }, aic),
  arimaGap: arima(gaps, aic, 1),
  garchGap: { task: "garch", payload: { ...gaps, periodsPerYear: 12, transform: "diff" } },
  garch: { task: "garch", payload: {
    ...modelData(data, ["usdcny"]).payload, periodsPerYear: 12, transform: "pct_return",
  } },
  garchDiff: { task: "garch", payload: {
    ...modelData(data, ["usdcny"], undefined, { startDate: "2019-01", endDate: "2024-12" }).payload,
    periodsPerYear: 12, transform: "diff",
  } },
} satisfies Record<string, ModelRequest>;

type Key = keyof typeof requests;
type Output = ModelResult | ModelIssue;
type Runs = Record<Key, Output> & { boundary: ReturnType<typeof decideAdf>[] };
let runs: Runs;
function result(key: Key) {
  const value = runs[key];
  if ("headline" in value) throw new Error(key + " " + value.headline);
  return value;
}

// Exercise the reports with the same full-precision responses as the exported scripts.
function report(key: Key) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(createElement(Results, { result: result(key), request: requests[key] }));
  return root;
}

function tableRows(root: HTMLElement, title: string) {
  const rows = root.querySelectorAll<HTMLTableRowElement>(`table[aria-label^="${title}"] tbody tr`);
  return Array.from(rows, row => Array.from(row.cells, cell => cell.textContent.trim()));
}

describe.skipIf(!python)("本地 statsmodels 直接执行导出脚本", () => {
  beforeAll(() => {
    const scripts = Object.fromEntries(Object.entries(requests).map(([key, req]) => [key, reproductionCode(req)]));
    const run = spawnSync(python!, ["-X", "utf8", "-c", driver], {
      input: JSON.stringify(scripts), encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 90_000,
    });
    expect(run.status, run.stderr).toBe(0);
    runs = JSON.parse(run.stdout);
  }, 100_000);

  it("实际重估 132 期 CPI，三组并排结果与独立运行一致", () => {
    const first = result("cpi");
    if (first.kind !== "model" || first.task !== "adf") throw new Error("缺少 ADF 结果");
    expect(first.orderLabel).toBe("单整阶数未定");
    expect(first.sourceMetadata).toEqual(cpi.metadata);
    expect(first.metadata?.parameters).toMatchObject({ adfRegression: "c", adfAutolag: "AIC" });
    expect(first.warning).toMatch(/未检验二阶差分.*趋势项.*结构变化/);
    expect(first.diff.explanation).toContain("临界结果。按 5% 临界值，一阶差分仍不能拒绝单位根。请检查滞后阶数与趋势项。");
    expect(first.selectionNote).toContain("残差诊断");
    expect(first.comparisons).toHaveLength(3);
    const standalone = [first, result("bic"), result("trend")];
    for (const [i, row] of cases.entries()) {
      const comparison = first.comparisons[i];
      const { diff } = comparison;
      expect(standalone[i]).toMatchObject(comparison);
      expect(comparison).toMatchObject({
        regression: row.regression, autolag: row.autolag, sampleSize: 132,
        integrationOrder: i === 1 ? "I(1)" : "undetermined", level: { reject5pct: false },
      });
      expect(diff).toMatchObject({
        reject5pct: row.reject_by_critical_5pct, disagreement: row.flag_disagreement,
        nObs: row.nobs, usedLag: row.lag, stars: ["*", "***", ""][i],
      });
      expect(Math.abs(diff.statistic - row.statistic_display)).toBeLessThan(1e-4);
      expect(Math.abs(diff.criticalValues["5%"] - row.critical_5pct_display)).toBeLessThan(1e-4);
      expect(diff.pValue).toBeCloseTo([0.049660621455, 4.9323569e-9, 0.150778469087][i], 10);
      expect(diff).toMatchObject(decideAdf(diff.statistic, diff.criticalValues, diff.pValue));
    }
    expect(result("fixed")).toMatchObject({ lag: 0, diff: { usedLag: 0 } });
  });

  it("当前摘要、星号、差分判定与并排表一致，切换选阶仍解释对照组的分歧", () => {
    const root = report("cpi");
    expect(root.querySelector("h2")?.textContent).toBe("单位根检验 · 单整阶数未定");
    expect(root.querySelector('[role="alert"]')?.textContent).toMatch(/0\.0497.*一阶差分仍不能拒绝单位根/);
    expect(root.textContent).toMatch(/未检验二阶差分.*经济机制与残差诊断/);
    const diff = tableRows(root, "ADF 单位根检验")[1];
    expect(diff.slice(0, 4)).toEqual(["一阶差分边界分歧", "-2.8643*", "-2.8864", "0.0497"]);
    expect(diff.slice(-3)).toEqual(["12", "118", "不拒绝"]);
    const rows = tableRows(root, "多设定并排对照");
    expect(rows.map(row => row.slice(1))).toEqual([
      ["132", "12", "118", "-2.8643*", "-2.8864", "0.0497", "不拒绝", "单整阶数未定"],
      ["132", "0", "130", "-6.6578***", "-2.8840", "< 0.0001", "拒绝", "I(1)"],
      ["132", "12", "118", "-2.9363", "-3.4484", "0.1508", "不拒绝", "单整阶数未定"],
    ]);
    const other = report("bic");
    expect(other.querySelector("h2")?.textContent).toContain("I(1)");
    expect(other.querySelector('[data-current="true"]')?.textContent).toContain("BIC");
    expect(other.textContent).toMatch(/对照.*AIC.*一阶差分仍不能拒绝单位根/);
    expect(report("fixed").querySelectorAll('tr[data-current]')).toHaveLength(4);
    const trend = report("trend");
    expect(trend.querySelector("h2")?.textContent).toContain("单整阶数未定");
    for (const pane of [root, trend]) expect(pane.textContent).not.toContain("I(2+)");
  });

  it("相等不拒绝，反向分歧仍按严格左尾，含解释", () => {
    expect(runs.boundary[0]).toMatchObject(decideAdf(-2.9, critical, 0.049));
    expect(runs.boundary[1]).toMatchObject(decideAdf(-2.90000001, critical, 0.05));
    expect(runs.boundary[1]).toMatchObject({ explanation: expect.stringContaining("原序列拒绝单位根") });
  });

  it("未经过 TS 清洗的乱序数据按日历排序，重复数据即使选策略也被拦截", () => {
    const regular = result("regular"), sorted = result("unsorted");
    expect(sorted.sample.audit.wasUnsorted).toBe(true);
    expect(sorted.sample.differenceSegments).toEqual(regular.sample.differenceSegments);
    expect(sorted.sample.differenceSegments[0]).toHaveLength(59);
    expect(runs.duplicate).toMatchObject({
      kind: "statistical_block", headline: expect.stringMatching(/2022-02.*106.65.*102.4/),
    });
  });

  it("单选 B 保留 60 期，所有模型拒绝未处理断点", () => {
    expect(result("onlyB").sample.audit.after).toMatchObject({ count: 60, gapCount: 0 });
    for (const key of ["missing", "value", "jointGap", "garchGap", "arimaGap"] as const) {
      expect(runs[key]).toMatchObject({
        kind: "statistical_block", code: "time_gap", suggestedAction: "inspect_diagnostics",
        headline: expect.stringMatching(/2022-02.*不自动插值/),
      });
    }
  });

  it("原始样本与实际区间分开，跨语言审计和分段月差逐值一致", () => {
    for (const key of ["longest", "segments", "jointLong", "jointSegments"] as const) {
      const { columns, gapStrategy } = requests[key].payload;
      const raw = parseMacroCsv(read(key.startsWith("joint") ? "missing_value.csv" : "missing_month.csv"));
      const { audit, strategy, intervals, differenceSegments } = prepareTimeSeries(raw.rows, columns, gapStrategy);
      const value = result(key);
      expect(value.sample).toEqual({ audit, strategy, intervals, differenceSegments });
      expect(value.sourceMetadata?.sample?.count).toBe(raw.rows.length);
      if (gapStrategy === "segmented-diff") {
        expect(value.kind).toBe("segmented-diff");
        expect(value.metadata?.sample).toBeNull();
        expect(value).not.toHaveProperty("integrationOrder");
        expect(value).not.toHaveProperty("irf");
        expect(differenceSegments.flat()).toHaveLength(57);
      } else {
        expect(value.metadata?.sample).toEqual({ start: "2022-03", end: "2024-12", count: 34 });
      }
    }
    expect(result("jointLong")).toMatchObject({ varTransform: {
      strategy: "longest-contiguous", interval: { count: 34 }, inputInterval: { start: "2022-04", count: 33 },
    } });
  });

  it("首尾缺失分列记录对齐损失，变换口径与原始单位分别保留", () => {
    const value = result("trimmed");
    expect(value.sample.audit).toMatchObject({
      before: { count: 60 }, after: { count: 58, gapCount: 0 }, trimmedStart: 1, trimmedEnd: 1,
      alignmentLoss: 2, alignmentLossByColumn: { series_a: 1, series_b: 1 },
    });
    expect(value.metadata?.sample).toEqual({ start: "2020-02", end: "2024-11", count: 58 });
    const garch = result("garch");
    expect(garch.metadata).toMatchObject({
      parameters: { periodsPerYear: 12, transform: "pct_return" },
      units: { usdcny: "元", volatility: "%" }, transformation: expect.stringContaining("对数收益率"),
    });
    expect(garch.sourceMetadata?.units).toEqual({ usdcny: "元" });
  });

  it.each(["segments", "jointSegments"] as const)("%s 报告分别列出两段，没有三月跨缺口差分或模型推断", key => {
    const root = report(key);
    expect(root.querySelector("h2")?.textContent).toContain("分段差分完成");
    expect(root.textContent).toContain("57 个有效相邻差分");
    expect(tableRows(root, "各连续分段").map(row => row.slice(1))).toEqual([
      ["2020-01 至 2022-01", "25", "24", "2020-02", "2022-01"],
      ["2022-03 至 2024-12", "34", "33", "2022-04", "2024-12"],
    ]);
    const dates = Array.from(root.querySelectorAll("details tbody th"), th => th.textContent);
    expect(dates).toContain("2022-04");
    expect(dates).not.toContain("2022-03");
    expect(root.textContent).toContain("见分段表");
    expect(root.textContent).not.toMatch(/期限截面模型|无成对有效值|单位根检验|脉冲响应/);
  });

  it("协整只对两个 I(1) 开放，平稳和未定均返回证据、警示及独立 VAR 变换", () => {
    for (const key of ["unknown", "stationary", "borderline"] as const) {
      const value = result(key);
      if (value.kind !== "model" || value.task !== "coint_var") throw new Error("缺少 VAR 结果");
      expect(value.cointegrationPrerequisiteMet).toBe(false);
      expect(value.cointegrationWarning).toContain("前提未满足");
      expect(value.coint.statistic).toBeNull();
      expect(value.varTransform.shockOrder).toEqual(requests[key].payload.columns);
      expect(value.varTransform.interpretation).toContain("不能直接推断因果关系");
      expect(value.varTransform.mode).toBe(key === "stationary" ? "level" : "diff");
      const root = report(key);
      expect(root.textContent).toContain("前提未满足");
      expect(root.textContent).not.toContain("拒绝无协整的原假设");
      expect(tableRows(root, "Engle–Granger 两步协整检验")).toHaveLength(0);
    }
    expect(result("unknown")).toMatchObject({
      varPaused: true, autoGate: "pause", exploratory: false, irf: null,
      uncertainVariables: ["us_cpi_yoy"],
      integrationEvidence: {
        us_cpi_yoy: { integrationOrder: "undetermined", diff: { disagreement: true } },
      },
    });
    expect(result("stationary")).toMatchObject({ integrationEvidence: {
      x: { integrationOrder: "I(0)" }, y: { integrationOrder: "I(0)" },
    } });
    expect(result("borderline")).toMatchObject({ integrationEvidence: {
      y: { level: { reject5pct: false, disagreement: true } },
    } });
    expect(result("eligible")).toMatchObject({
      cointegrationPrerequisiteMet: true, cointegrationWarning: null, coint: { statistic: expect.anything() },
      integrationEvidence: { us_10y: { integrationOrder: "I(1)" }, cn_10y: { integrationOrder: "I(1)" } },
      varTransform: { requested: "auto", mode: "diff", inputInterval: { count: 131 } },
    });
  });

  it("协整报告先列单整证据，再按所选设定决定是否给出检验，VAR 保留独立区间和排序", () => {
    const blocked = report("unknown");
    const evidence = tableRows(blocked, "前置步骤");
    expect(evidence[0]).toContain("单整阶数未定");
    expect(evidence[0]).toContain("未满足");
    expect(blocked.textContent).toMatch(/一阶差分仍不能拒绝单位根/);
    expect(blocked.textContent).toMatch(/单整阶数未定.*前提未满足.*描述性水平 OLS/);
    const transform = blocked.querySelector('[aria-label="VAR 输入变换与冲击说明"]')?.textContent;
    expect(transform).toMatch(/自动检测.*一阶差分.*2015-02 至 2025-12（131 期）/);
    expect(transform).toMatch(/Cholesky.*us_cpi_yoy → us_10y.*不能直接推断因果关系/);
    expect(report("jointLong").textContent).toContain("2022-04 至 2024-12（33 期）");
    expect(result("jointBic")).toMatchObject({
      integrationEvidence: { us_cpi_yoy: { autolag: "BIC", integrationOrder: "I(1)" } },
      metadata: { parameters: { adfAutolag: "BIC", requestedMode: "auto", requestedLag: "auto" } },
    });
    expect(tableRows(report("eligible"), "Engle–Granger 两步协整检验")).toHaveLength(1);
  });

  it("ARIMA 自动阶数受同一 ADF 约束，保留手动输入", () => {
    expect(runs.autoUnknown).toMatchObject({
      kind: "statistical_block", code: "undetermined_order", suggestedAction: "return_adf",
      headline: "暂时无法自动确定差分阶数，请检查趋势项和滞后设定。", guidance: expect.stringContaining("返回 ADF"),
      diagnosticDetails: { raw: expect.stringMatching(/单整阶数未定.*不能自动.*一阶差分仍不能拒绝单位根/) },
    });
    expect(result("autoOne")).toMatchObject({ d: 1, adfEvidence: { integrationOrder: "I(1)", autolag: "BIC" } });
    expect(result("autoZero")).toMatchObject({ d: 0, adfEvidence: { integrationOrder: "I(0)" } });
    expect(result("manual")).toMatchObject({ d: 1, adfEvidence: null });
    expect(report("autoOne").textContent).toMatch(/自动差分依据.*BIC.*I\(1\).*自动取差分阶数 d = 1/);
    expect(report("manual").textContent).not.toContain("自动差分依据");
  });

  it("R1、F2、F3 自动选阶的诊断保留未舍入的 ADF 双行证据、滞后和回归观测数", () => {
    const standalone = result("cpi");
    if (standalone.kind !== "model" || standalone.task !== "adf") throw new Error("缺少 ADF 结果");
    expect(runs.autoUnknown).toMatchObject({ diagnosticDetails: { adfEvidence: standalone.comparisons[0] } });
    expect(standalone.diff.nObs).toBe(standalone.sampleSize - 1 - 1 - standalone.diff.usedLag);
    const longestRun = result("longest");
    if (longestRun.kind !== "model" || longestRun.task !== "adf") throw new Error("缺少最长区间结果");
    expect(longestRun.sample.audit.after.count).toBe(59);
    expect(longestRun.sampleSize).toBe(34);
    expect(longestRun.level.nObs).toBe(34 - 1 - longestRun.level.usedLag);
    expect(longestRun.diff.nObs).toBe(34 - 2 - longestRun.diff.usedLag);
  });

  it("R4 含趋势 AIC 的 CPI 与中国国债只能做描述性回归，保留 VAR 变换与排序", () => {
    expect(result("unknownTrend")).toMatchObject({
      varPaused: true, autoGate: "pause", irf: null,
      cointegrationPrerequisiteMet: false, coint: { statistic: null },
      integrationEvidence: { us_cpi_yoy: { regression: "ct", autolag: "AIC", integrationOrder: "undetermined" } },
      varTransform: { mode: "diff", shockOrder: ["us_cpi_yoy", "cn_10y"] },
    });
    expect(tableRows(report("unknownTrend"), "Engle–Granger 两步协整检验")).toHaveLength(0);
  });

  it("来源声明样本不足时即使跳过界面仍阻止运行", () => {
    expect(runs.insufficient).toMatchObject({
      kind: "statistical_block", code: "insufficient_sample", headline: "观察月不足，禁止拟合。",
    });
  });

  it("D1 只选择派生列建模时仍保留两腿的顺序、输入与单位，独立脚本拒绝改值", () => {
    expect(derived.metadata?.units).toEqual({ [derived.columns[0]]: "bp", us_10y: "%", us_2y: "%" });
    expect(derived.spreadInputs).toHaveLength(36);
    expect(derived.spreadInputs!.at(-1)).toEqual([data.rows.at(-1)!.values.us_10y, data.rows.at(-1)!.values.us_2y]);
    expect(result("spread")).toMatchObject({
      task: "adf", sampleSize: 36, level: { values: derived.values.flat() },
      metadata: { spread: { columnId: derived.columns[0], left: "us_10y", right: "us_2y" } },
    });
    expect(runs.edited).toMatchObject({ kind: "statistical_block", code: "invalid_spread" });
  });

  it.each(["garch", "garchDiff"] as const)("F2 %s 变换后统计与 Python 实际收益序列一致", key => {
    const { columns, dates, transform } = requests[key].payload;
    const preview = modelData(data, columns, undefined, { startDate: dates[0], endDate: dates.at(-1), transform });
    const run = result(key);
    if (run.kind !== "model" || run.task !== "garch") throw new Error("缺少 GARCH 结果");
    const summary = computeSeriesStats(run.returns);
    expect(preview.rawStats.count).toBe(run.returns.length + 1);
    expect(preview.effectiveStats).toMatchObject({
      start: run.dates[0], end: run.dates.at(-1), count: run.returns.length, transform,
      mean: expect.closeTo(summary.mean!, 10), stdDev: expect.closeTo(summary.stdDev!, 10),
    });
  });

  it("额外 VAR 变量阶数未定时，仅提示 VAR 风险，协整证据按 Y、X 排列且不改变冲击顺序", () => {
    const root = report("extraVar");
    expect(tableRows(root, "前置步骤").map(row => [row[0], row[1], row.at(-1)])).toEqual([
      ["us_10y", "协整 Y", "满足 I(1)"],
      ["cn_10y", "协整 X", "满足 I(1)"],
      ["us_cpi_yoy", "VAR 变量", "仅用于 VAR"],
    ]);
    expect(tableRows(root, "Engle–Granger 两步协整检验")).toHaveLength(1);
    expect(root.querySelector(".wb-transform-card")?.textContent)
      .toMatch(/us_cpi_yoy → us_10y → cn_10y.*us_cpi_yoy 单整阶数未定/);
  });
});
