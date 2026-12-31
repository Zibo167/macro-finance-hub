import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { modelData } from "../../pyodide/modelData";
import { reproductionCode } from "../../pyodide/scripts";
import { parseMacroCsv, prepareWorkbenchDataset, serializeDatasetToCsv, type MacroDataset } from "../../quant/csv";
import {
  annotateDataset, dashboardSpread, describeUpload, loadMacroDataset, macroDatasets,
  spreadDefinition, spreadReproductionCode,
} from "../../quant/datasets";
import { readMetadata } from "../../quant/metadata";
import { monetaryDataset, officialMeta, treasuryDataset, verifyOfficialUpload } from "../datasets";
import { loadOfficial, type OfficialReader } from "../snapshot";
import { createDashboardTransfer, restoreDashboardTransfer } from "../transfer";

const read: OfficialReader = path => readFile(join("public", path));
const seed = await loadOfficial(read, "hub-v2-20261229");
if (!seed.snapshot) throw new Error(seed.error);
const snapshot = seed.snapshot;
const china = macroDatasets.find(m => m.id === "china_credit_macro_monthly")!;
const rates = macroDatasets.find(m => m.id === "us_cn_rates_fx_monthly")!;
const load = (meta: typeof china) => loadMacroDataset(meta, path => readFile(join("public", path), "utf8"));
const selected = { start: "2023-01", end: "2025-12" };
const included = { ...selected, includeSpread: true };
const teaching = await load(china);
const usRates = await load(rates);
const cnId = "derived_m1_yoy_minus_m2_yoy";
const usId = "derived_ust_10y_pct_minus_ust_2y_pct";

function python(code: string): unknown {
  const output = spawnSync(process.platform === "win32" ? "python" : "python3", ["-X", "utf8", "-"], {
    input: code, encoding: "utf8", timeout: 30_000, maxBuffer: 5_000_000,
  });
  expect(output.status, output.stderr || output.error?.message).toBe(0);
  return JSON.parse(output.stdout);
}

describe("D1 · 来源、区间、单位及派生列", () => {
  it("会话传数可核对原始版本并选中第九列，伪造会话不能冒充内置数据", async () => {
    const saved = createDashboardTransfer(china, teaching, included);
    const source = await restoreDashboardTransfer(saved, [teaching]);
    expect(source.data.sourceKind).toBe("simulation");
    expect(source.meta.columns[8]).toMatchObject({ key: cnId, unit: "个百分点" });
    expect(modelData(source.data, [cnId]).effectiveStats).toMatchObject({ count: 36, latest: -3.55 });
    const altered = await restoreDashboardTransfer(saved.replace("84ed514", "forged"), [teaching]);
    expect(altered.data.metadata?.sourceKind).toBe("upload");
    for (const aggregation of ["eom", "mean"] as const) {
      const data = treasuryDataset(snapshot, aggregation);
      const message = createDashboardTransfer(officialMeta(data), data, { start: "2025-12", includeSpread: true });
      const restored = await restoreDashboardTransfer(message, [], read);
      expect(restored.data.metadata).toMatchObject({ sourceKind: "official", validCount: 22, aggregation });
      expect(restored.data.rows[0].values[usId]).toBe(aggregation === "mean" ? 1413 / 22 : 71);
      await expect(restoreDashboardTransfer(message.replace("Department", "Fake"), [], read)).rejects.toThrow("快照");
    }
    const limited = monetaryDataset(snapshot, "legacy", "2025-02-14");
    expect(() => createDashboardTransfer(officialMeta(limited), limited, included)).toThrow("样本不足");
  });

  it("未勾选保留八列；勾选后仅追加一列，反复切换与重导只换算一次", () => {
    const raw = prepareWorkbenchDataset(teaching, { ...selected, includeSpread: false });
    const nine = prepareWorkbenchDataset(raw, included);
    expect(raw.columns).toHaveLength(8);
    expect(nine.rows).toHaveLength(36);
    expect(nine.columns).toEqual([...raw.columns, cnId]);
    expect(nine.rows.at(-1)?.values).toMatchObject({ m1_yoy: 5.11, m2_yoy: 8.66, [cnId]: -3.55 });
    expect(nine.metadata?.spread).toMatchObject({
      sample: { start: "2023-01", end: "2025-12", count: 36 },
      title: "增速差与负值区间", unit: "个百分点", multiplier: 1,
    });
    expect(prepareWorkbenchDataset(nine, included)).toEqual(nine);
    const bp = spreadDefinition(china.columns[0], china.columns[1], true);
    const converted = prepareWorkbenchDataset(nine, { ...included, spread: bp });
    const reloaded = parseMacroCsv(serializeDatasetToCsv(converted));
    expect(reloaded.metadata?.spread).toMatchObject({ unit: "bp", multiplier: 100 });
    expect(reloaded.rows.at(-1)?.values[cnId]).toBe(-355);
    expect(prepareWorkbenchDataset(reloaded, { ...included, spread: bp }).rows).toEqual(converted.rows);
    expect(prepareWorkbenchDataset(reloaded, { ...included, spread: nine.metadata!.spread }).rows).toEqual(nine.rows);
    expect(prepareWorkbenchDataset(nine, { includeSpread: false })).toEqual(raw);
    expect(teaching.columns).toHaveLength(8);
  });

  it("跨国利差依照用户顺序，任一腿缺失即置空，不覆盖已有指标", () => {
    const [two, ten, cn] = rates.columns;
    const forward = spreadDefinition(cn, ten);
    const reverse = spreadDefinition(ten, cn);
    expect(spreadDefinition(ten, two).title).toBe("利差与倒挂区间");
    expect(forward.title).toContain("中国国债 10Y − 美债 10Y");
    expect(reverse.title).toContain("美债 10Y − 中国国债 10Y");
    const data = prepareWorkbenchDataset(usRates, { ...included, end: "2024-12", spread: forward });
    expect(data.rows.at(-1)?.values.derived_cn_10y_minus_us_10y).toBeCloseTo(-290, 10);
    const reversed = prepareWorkbenchDataset(data, { ...included, spread: reverse });
    expect(reversed.columns).toEqual([...usRates.columns, "derived_us_10y_minus_cn_10y"]);
    expect(reversed.rows.at(-1)?.values.derived_us_10y_minus_cn_10y).toBeCloseTo(290, 10);
    for (const leg of [ten, cn]) {
      const missing = structuredClone(data);
      missing.rows.at(-1)!.values[leg.key] = null;
      const result = prepareWorkbenchDataset(missing, included);
      expect(result.rows.at(-1)?.values.derived_cn_10y_minus_us_10y).toBeNull();
      expect(result.metadata?.spread?.sample?.end).toBe("2024-11");
    }
    const conflict = { ...teaching, columns: [...teaching.columns, cnId] };
    expect(() => prepareWorkbenchDataset(conflict, included)).toThrow("重名");
  });

  it("P1-05 · 异量纲指标默认禁止直接相减并送入工作台，显式自定义定义须附带风险标记", async () => {
    const cn10y = rates.columns.find(c => c.key === "cn_10y")!;
    const usdcny = rates.columns.find(c => c.key === "usdcny")!;
    const blocked = spreadDefinition(cn10y, usdcny);
    expect(blocked.dimensionCompatible).toBe(false);
    expect(dashboardSpread(usRates.rows, blocked, usRates.metadata).latest).toBeNull();
    const blockedRaw = prepareWorkbenchDataset(usRates, { includeSpread: false, spread: blocked });
    expect(() => spreadReproductionCode(blockedRaw)).toThrow("异量纲");
    expect(() => prepareWorkbenchDataset(usRates, { includeSpread: true, spread: blocked })).toThrow("异量纲");
    expect(() => createDashboardTransfer(rates, usRates, { includeSpread: true, spread: blocked })).toThrow("异量纲");

    // 原始 8 列不带入异量纲差值时仍可正常传数
    const rawOnly = createDashboardTransfer(rates, usRates, { includeSpread: false, spread: blocked });
    const restoredRaw = await restoreDashboardTransfer(rawOnly, [usRates]);
    expect(restoredRaw.data.columns).toHaveLength(8);

    // 显式提供自定义单位、公式、变换与风险标记时允许并完整保留风险元数据
    const custom = spreadDefinition(cn10y, usdcny, false, {
      unit: "自定义组合单位",
      formula: "cn_10y - usdcny",
      transformation: "探索性显式定义",
      riskNote: "异量纲组合风险标记",
    });
    const withCustom = prepareWorkbenchDataset(usRates, { ...selected, includeSpread: true, spread: custom });
    expect(withCustom.columns).toHaveLength(9);
    const csv = serializeDatasetToCsv(withCustom);
    expect(() => parseMacroCsv(csv.replace('"dimensionCompatible":false', '"dimensionCompatible":true'))).toThrow("异量纲");
    expect(() => parseMacroCsv(csv.replaceAll("cn_10y - usdcny", "cn_10y / usdcny"))).toThrow("异量纲");
    expect(withCustom.metadata?.spread?.customDefinition?.riskNote).toBe("异量纲组合风险标记");
    const transferred = createDashboardTransfer(rates, usRates, { ...selected, includeSpread: true, spread: custom });
    const restoredCustom = await restoreDashboardTransfer(transferred, [usRates]);
    expect(restoredCustom.data.columns).toHaveLength(9);
    expect(restoredCustom.data.metadata?.spread?.customDefinition?.riskNote).toBe("异量纲组合风险标记");
  });

  it("同月不同源互不污染，历史月均不允许用月末收益率替换配对均值", () => {
    const us = treasuryDataset(snapshot, "eom", true);
    const cn = monetaryDataset(snapshot, "m1_2025", "2026-01-15", true);
    const sim = prepareWorkbenchDataset(usRates, included);
    expect(sim.rows.at(-1)?.values.derived_us_10y_minus_us_2y).toBeCloseTo(70, 10);
    expect(us.rows.at(-1)?.values[usId]).toBe(71);
    expect(cn.rows.at(-1)?.values.derived_cn_m1_yoy_minus_cn_m2_yoy).toBe(-4.7);
    expect(prepareWorkbenchDataset(teaching, included).rows.at(-1)?.values[cnId]).toBe(-3.55);
    const mean = treasuryDataset(snapshot, "mean", true);
    expect(mean.rows.at(-1)?.values[usId]).toBe(1413 / 22);
    expect(() => dashboardSpread(us.rows, mean.metadata!.spread!, mean.metadata)).toThrow("同日配对");
    mean.metadata!.coverage!.at(-1)!.pairs!.pop();
    expect(() => serializeDatasetToCsv(mean)).toThrow("同日配对");
  });
});

describe("X1 · 文件声明与已核对快照隔离", () => {
  it("普通 CSV 的来源和类型列只能作为声明，不能授予官方身份", () => {
    const data = parseMacroCsv("date,sourceKind,来源,yield\n2025-12,official,官方报表,4.18");
    const meta = describeUpload("raw.csv", data);
    expect(meta.sourceKind).toBe("upload");
    expect(annotateDataset(data, meta).metadata).toMatchObject({
      sourceKind: "upload", claimedSource: "官方报表 · official", label: "用户导入",
    });
  });

  it.each([{ kind: "official" }, { sourceKind: "official" }, { kind: "history" }, { kind: "upload" }])(
    "不信任自称官方的文件头 %j", async claim => {
      const input = { ...claim, source: "官方央行", verifiedAgainstSnapshot: true, snapshotId: snapshot.snapshotId,
        contentHash: snapshot.contentHash, seriesId: "cn_monetary_vintages", definition: "legacy", asOf: "bogus" };
      const raw = "# macro-finance-v1 " + JSON.stringify(input) + "\ndate,x\n2024-01,42";
      const parsed = parseMacroCsv(raw);
      const meta = describeUpload("official.csv", parsed);
      expect(meta).toMatchObject({ id: "upload", sourceKind: "upload", claimedSource: "官方央行" });
      for (const data of [parsed, annotateDataset(parsed, meta), await verifyOfficialUpload(raw, read)]) {
        expect(data.metadata).toMatchObject({ kind: "upload", sourceKind: "upload", claimedSource: "官方央行" });
        expect(data.metadata?.verifiedAgainstSnapshot).not.toBe(true);
      }
    });

  it("逐字节核对原始宽表，换表头、改一个值或改来源均不能继承可信标志", async () => {
    const raw = Buffer.from(await read("/official/snapshots/" + snapshot.snapshotId + "/us/ust_daily.csv")).toString();
    const verified = await verifyOfficialUpload(raw, read);
    expect(verified.metadata).toMatchObject({ sourceKind: "upload", verifiedAgainstSnapshot: true });
    expect(parseMacroCsv(serializeDatasetToCsv(verified)).metadata?.verifiedAgainstSnapshot).not.toBe(true);
    for (const changed of [raw.replace("ust_2y_pct", "other"), raw.replace("3.47", "3.46")]) {
      expect((await verifyOfficialUpload(changed, read)).metadata?.verifiedAgainstSnapshot).not.toBe(true);
    }
    const csv = serializeDatasetToCsv(treasuryDataset(snapshot, "mean", true));
    const altered = csv.replace("U.S. Department", "Unofficial Department");
    expect((await verifyOfficialUpload(altered, read)).metadata?.verifiedAgainstSnapshot).not.toBe(true);
  });

  it("派生值变化、单位冲突和日配对缺失均在读入时拦截", () => {
    const csv = serializeDatasetToCsv(prepareWorkbenchDataset(teaching, included));
    expect(() => parseMacroCsv(csv.replace(/,-3\.55\r\n$/, ",-355\r\n"))).toThrow("派生列");
    expect(() => parseMacroCsv(csv.replace('"multiplier":1', '"multiplier":100'))).toThrow("单位");
    const official = serializeDatasetToCsv(treasuryDataset(snapshot, "mean", true));
    expect(() => parseMacroCsv(official.replace('"pairs":', '"omitted":'))).toThrow("同日配对");
  });

  it.each(["eom", "mean", "cn", "simulation"] as const)("逐期复算 %s，重导保留原始两腿和可复核依据", async mode => {
    const data = mode === "simulation" ? prepareWorkbenchDataset(teaching, included) :
      mode === "cn" ? monetaryDataset(snapshot, "m1_2025", "2026-01-15", true) : treasuryDataset(snapshot, mode, true);
    const csv = serializeDatasetToCsv(data);
    const imported = await verifyOfficialUpload("\uFEFF" + csv, read);
    const key = data.columns.at(-1)!;
    expect(imported.metadata?.verifiedAgainstSnapshot === true).toBe(mode !== "simulation");
    expect(imported.rows).toEqual(data.rows);
    expect(imported.metadata?.spread).toEqual(data.metadata?.spread);
    expect(imported.metadata?.inputVersions).toEqual(data.metadata?.inputVersions);
    expect(imported.metadata?.coverage).toEqual(data.metadata?.coverage);
    expect(imported.metadata?.sourceKind).toBe("upload");
    expect(readMetadata(csv).metadata?.sourceKind).toBe(data.metadata?.sourceKind);
    expect(python(spreadReproductionCode(imported))).toEqual({
      values: imported.rows.map(row => [row.date, row.values[key]]),
      latest: imported.rows.at(-1)?.values[key], metadata: imported.metadata,
    });
  });

  it("工作台单选派生列后实跑 Python，复核日值、两腿及实际输入，伪造派生列和稀疏序列被拦截", () => {
    function adf(data: MacroDataset, alter = false) {
      const { payload } = modelData(data, [data.columns.at(-1)!]);
      if (alter) payload.values[0][0] = 999;
      return reproductionCode({ task: "adf", payload: { ...payload, regression: "c", autolag: "AIC", lag: 1 } });
    }
    const mean = treasuryDataset(snapshot, "mean", true);
    const eom = treasuryDataset(snapshot, "eom", true);
    const cn = monetaryDataset(snapshot, "m1_2025", "2026-01-15", true);
    const sim = parseMacroCsv(serializeDatasetToCsv(prepareWorkbenchDataset(teaching, included)));
    const cases = [adf(mean), adf(eom), adf(sim), adf(mean, true), adf(cn)];
    const results = python(`import io, json, contextlib
out = []
for code in json.loads(${JSON.stringify(JSON.stringify(cases))}):
    with contextlib.redirect_stdout(io.StringIO()) as output:
        exec(code, {})
    out.append(json.loads(output.getvalue()))
print(json.dumps(out, ensure_ascii=False))`);
    expect(results).toMatchObject([
      ...[mean, eom, sim].map(data => ({
        kind: "model", level: { values: data.rows.map(r => r.values[data.columns.at(-1)!]) },
        sourceMetadata: { formulaId: data.metadata?.formulaId, inputVersions: data.metadata?.inputVersions },
      })),
      { kind: "statistical_block", code: "invalid_spread" },
      { kind: "statistical_block", code: "insufficient_sample" },
    ]);
  }, 30_000);
});
