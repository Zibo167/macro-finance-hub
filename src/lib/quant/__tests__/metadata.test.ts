import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { modelData } from "../../pyodide/modelData";
import { reproductionCode } from "../../pyodide/scripts";
import { parseMacroCsv, selectDataset, serializeDatasetToCsv } from "../csv";
import {
  annotateDataset, dashboardSpread, describeUpload, loadMacroDataset, macroDatasets,
  spreadDefinition, spreadReproductionCode,
} from "../datasets";
import { articleCurvePreset } from "../curvePresets";
import { simulateCentralBankPolicy, steadyPolicy } from "../monetary";
import { asUpload, metadataComment, readMetadata, type MetricMetadata } from "../metadata";

const read = (path: string) => readFile(join("public", path), "utf8");
const python = ["python", "python3"].find(cmd => spawnSync(cmd, ["-V"]).status === 0);

describe("页面、CSV 与复现脚本使用相同的来源与口径", () => {
  it.each(macroDatasets)("$name 缩小区间后保留原单位、来源、模拟假设和当前终点", async meta => {
    const data = await loadMacroDataset(meta, read);
    const rows = data.rows.slice(2, -1);
    const selected = selectDataset(data, rows);
    const csv = serializeDatasetToCsv({ ...data, rows });
    expect(csv).toMatch(/^# macro-finance-v1 [^\r\n]+\r\ndate,/);
    const parsed = parseMacroCsv("\uFEFF" + csv);
    const imported = { ...selected, sourceKind: "upload" as const, metadata: asUpload(selected.metadata!) };
    expect(parsed).toEqual(imported);
    expect(spreadReproductionCode(parsed)).toBe(spreadReproductionCode(imported));
    const metadata = readMetadata(csv).metadata!;
    expect(metadata).toMatchObject({
      kind: "simulation", source: meta.path, version: "84ed514",
      sample: { start: rows[0].date, end: rows.at(-1)?.date, count: rows.length },
      units: Object.fromEntries(meta.columns.map(c => [c.key, c.unit])),
      parameters: { frequency: meta.frequency }, observationDate: null,
    });
    expect(metadata.assumptions).toContain("教学模拟");
    const { payload } = modelData(parsed, meta.defaultSpread);
    expect(Object.keys(payload.metadata!.units)).toEqual(meta.defaultSpread);
    const code = reproductionCode({ task: "coint_var", payload: {
      ...payload, mode: "auto", lag: "auto", y: meta.defaultSpread[0], x: meta.defaultSpread[1],
    } });
    expect(code).toContain(JSON.stringify(JSON.stringify(payload.metadata)).slice(1, -1));
    expect(code).toContain(rows[0].date + " 至 " + rows.at(-1)?.date);
  });

  it("三种 10Y−2Y 从各自的参数或同期观测计算，保留精度和来源", async () => {
    const data = await loadMacroDataset(macroDatasets[0], read);
    const metadata = data.metadata!;
    const dashboard = dashboardSpread(data.rows, metadata.spread!, metadata);
    const steady = simulateCentralBankPolicy(steadyPolicy);
    expect(dashboard.metadata).toEqual(metadata);
    expect(metadata.spread).toMatchObject({
      left: "us_10y", right: "us_2y", multiplier: 100, unit: "bp", sample: { end: "2025-12", count: 132 },
    });
    expect(dashboard.latest).toBeCloseTo(70, 10);
    expect([articleCurvePreset.spreadBps.toFixed(2), steady.spreadBps.toFixed(1), dashboard.latest!.toFixed(1)])
      .toEqual(["54.03", "70.2", "70.0"]);
    expect([articleCurvePreset.metadata.kind, steady.metadata.kind, metadata.kind])
      .toEqual(["article", "policy", "simulation"]);
  });

  it.skipIf(!python)("复算切换指标后的利差，缺值不按零、终点按最后成对值", async () => {
    const meta = macroDatasets[0];
    const data = await loadMacroDataset(meta, read);
    const spread = spreadDefinition(meta.columns[2], meta.columns[1]);
    const rows = data.rows.slice(-4);
    rows[1].values.cn_10y = null;
    rows[3].values.us_10y = null;
    const shown = dashboardSpread(rows, spread, data.metadata);
    const csv = serializeDatasetToCsv({ ...data, rows, metadata: shown.metadata });
    const imported = parseMacroCsv(csv);
    expect(imported.metadata).toEqual(asUpload(shown.metadata!));
    expect(imported.metadata?.spread?.sample).toEqual({ start: "2025-09", end: "2025-11", count: 2 });
    expect(describeUpload("rates.csv", imported).defaultSpread).toEqual(["cn_10y", "us_10y"]);
    expect(describeUpload("rates.csv", imported).alternativeSpread).toEqual(["us_10y", "us_2y"]);
    const run = spawnSync(python!, ["-X", "utf8", "-"], { input: spreadReproductionCode(imported), encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      metadata: imported.metadata, latest: shown.latest, values: rows.map((row, i) => [row.date, shown.values[i]]),
    });
  });

  it("用户列名与内置列重合也不声明历史或模拟来源，排序记录随传数保留", () => {
    const data = parseMacroCsv("date,us_10y,us_2y\n2022-02,4,3\n2022-01,,2");
    const local = annotateDataset(data, describeUpload('a,"b".csv', data));
    const parsed = parseMacroCsv(serializeDatasetToCsv(local));
    expect(parsed.metadata).toMatchObject({ kind: "upload", source: 'a,"b".csv', units: { us_10y: "%" } });
    const { payload, audit } = modelData(parsed, ["us_2y"]);
    expect(payload.sourceWasUnsorted && audit.wasUnsorted).toBe(true);
    expect(audit.after.count).toBe(2);
    expect(payload.metadata?.spread).toBeUndefined();
  });

  it("历史口径保留原始出处和观测日，另列裁剪后的区间终点", () => {
    const history: MetricMetadata = {
      kind: "history", label: "测试数据", source: "测试表 1", version: "v1", parameters: {},
      observationDate: "2024-02-29", units: { x: "%" }, transformation: "月末值",
      sample: null, assumptions: "测试用历史口径声明",
    };
    const csv = metadataComment(history) + "\ndate,x\n2024-01,2\n2024-02,3";
    const data = parseMacroCsv(csv);
    expect(selectDataset(data, data.rows.slice(0, 1)).metadata).toMatchObject({
      observationDate: "2024-02-29", sample: { end: "2024-01" },
    });
    expect(() => metadataComment({ ...history, source: "" })).toThrow();
    expect(() => metadataComment({ ...history, observationDate: null })).toThrow();
    expect(() => parseMacroCsv("# macro-finance-v1 {}\ndate,x\n2022-01,2")).toThrow("口径");
  });
});
