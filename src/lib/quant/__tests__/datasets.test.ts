import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeCorrelationMatrix, computeSeriesStats } from "@/lib/quant/csv";
import { loadMacroDataset, macroDatasets, type DatasetMeta } from "@/lib/quant/datasets";
import {
  computeAcf, computeDickeyFullerStat, computeEngleGrangerOls, computeVar1OrthogonalIrf,
  evaluateGarch11Likelihood, forecastArima010,
} from "@/lib/quant/econometrics";

function loadSample(meta: DatasetMeta) {
  return loadMacroDataset(meta, path => readFile(join("public", path), "utf8"));
}

function changes(values: number[]) {
  return values.slice(1).map((value, i) => value - values[i]);
}

describe("内置教学样本", () => {
  it.each(macroDatasets)("$name 的预设变量可用于五种模型的参考核", async meta => {
    const { rows } = await loadSample(meta);
    const sample = rows.map(row => meta.defaultSeries.map(key => row.values[key]!));
    const y = sample.map(row => row[0]);
    const x = sample.map(row => row[1]);
    expect(Number.isFinite(computeDickeyFullerStat(y, 1, "c"))).toBe(true);
    const { variance } = forecastArima010(y, 12);
    expect(variance).toBeGreaterThan(0);
    const fit = evaluateGarch11Likelihood(changes(y), { mu: 0, omega: variance * 0.1, alpha: 0.15, beta: 0.75 });
    expect(Number.isFinite(fit.logLikelihood)).toBe(true);
    const { residuals } = computeEngleGrangerOls(y, x);
    expect(Number.isFinite(computeDickeyFullerStat(residuals, 1, "n"))).toBe(true);
    const { orthIrfs } = computeVar1OrthogonalIrf(sample, 12);
    expect(orthIrfs.flat(2).every(Number.isFinite)).toBe(true);
  });

  it("联储全期净流动性配平，扩表后逆回购余额下降缓冲缩表", async () => {
    const meta = macroDatasets.find(item => item.id === "fed_balance_sheet_liquidity_monthly")!;
    const { rows } = await loadSample(meta);
    const errors = rows.map(({ values: v }) =>
      Math.abs(v.net_liquidity_tn! - (v.fed_assets_tn! - v.tga_tn! - v.on_rrp_tn!)));
    expect(Math.max(...errors)).toBeLessThan(1e-9);
    const at = (date: string) => rows.find(row => row.date === date)!.values;
    expect(at("2020-12").fed_assets_tn! - at("2020-02").fed_assets_tn!).toBeGreaterThan(3);
    const early = at("2022-06"), late = at("2024-12");
    expect(early.fed_assets_tn! - late.fed_assets_tn!).toBeGreaterThan(1.5);
    expect(early.on_rrp_tn! - late.on_rrp_tn!).toBeGreaterThan(1.5);
    expect(Math.abs(early.reserves_tn! - late.reserves_tn!)).toBeLessThan(0.5);
    const spread = changes(rows.map(row => row.values.hy_oas_bps!));
    const returns = changes(rows.map(row => Math.log(row.values.sp500!)));
    const pairs = spread.map((value, i) => ({
      date: rows[i + 1].date, values: { spread: value, returns: returns[i] },
    }));
    expect(computeCorrelationMatrix(["spread", "returns"], pairs)[0][1]).toBeLessThan(-0.5);
  });

  it("中国信用样本覆盖剪刀差转负、利率中枢下移和制造业量价联动", async () => {
    const meta = macroDatasets.find(item => item.id === "china_credit_macro_monthly")!;
    expect(meta.defaultSpread).toEqual(["m1_yoy", "m2_yoy"]);
    expect(meta.alternativeSpread).toEqual(["cn_10y", "dr007"]);
    const { rows } = await loadSample(meta);
    const gap = rows.map(({ values }) => values.m1_yoy! - values.m2_yoy!);
    expect(Math.max(...gap)).toBeGreaterThan(10);
    expect(Math.min(...gap)).toBeLessThan(-10);
    for (const key of ["dr007", "lpr_1y", "tsf_yoy"]) {
      const values = rows.map(row => row.values[key]);
      expect(computeSeriesStats(values.slice(-12)).mean).toBeLessThan(computeSeriesStats(values.slice(0, 12)).mean!);
    }
    expect(computeCorrelationMatrix(["pmi_mfg", "ppi_yoy"], rows)[0][1]).toBeGreaterThan(0.25);
  });

  it("按上月墨日利差与当月交叉汇率复算套息，验证负偏度与波动聚集", async () => {
    const meta = macroDatasets.find(item => item.id === "fx_carry_volatility_monthly")!;
    expect(meta.defaultSpread).toEqual(["us_jp_2y_spread", "us_mx_2y_spread"]);
    const { rows } = await loadSample(meta);
    const returns = rows.map(row => row.values.carry_excess_ret!);
    const fx = rows.map(row => Math.log(row.values.usdjpy! / row.values.usdmxn!));
    for (const [i, move] of changes(fx).entries()) {
      const previous = rows[i].values;
      const annualBps = previous.us_jp_2y_spread! - previous.us_mx_2y_spread!;
      expect(returns[i + 1]).toBeCloseTo(100 * move + annualBps / 1200, 4);
    }
    const { mean, stdDev } = computeSeriesStats(returns);
    const skewness = returns.reduce((sum, value) => sum + ((value - mean!) / stdDev!) ** 3, 0) / returns.length;
    expect(skewness).toBeLessThan(-1);
    expect(computeAcf(returns.map(value => value ** 2), 1)[1]).toBeGreaterThan(0.2);
    expect(computeAcf(rows.map(row => row.values.fx_vol_index!), 1)[1]).toBeGreaterThan(0.7);
  });
});
