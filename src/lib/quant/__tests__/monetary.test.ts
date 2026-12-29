import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildNelsonSiegelCurve,
  calculateMoneyMultiplier,
  calculateTaylorRule,
  multiplierBenchmark,
  nelsonSiegelBenchmark,
  nelsonSiegelForward,
  nelsonSiegelYield,
  taylorBenchmark,
} from "@/lib/quant/monetary";

describe("货币乘数", () => {
  it("未计定期准备金时，按基础式计算", () => {
    const result = calculateMoneyMultiplier({
      currencyRatio: 0.2, demandReserveRatio: 0.1, excessReserveRatio: 0.02,
    });
    expect(result.multiplier).toBeCloseTo(3.75, 6);
    expect(result.moneySupply).toBeUndefined();
  });

  it("用资产负债表复核扩展乘数与货币供给", () => {
    const result = calculateMoneyMultiplier({ ...multiplierBenchmark, monetaryBase: 340 });
    expect(result.multiplier).toBeCloseTo(3.529411764706, 10);
    expect(result.moneySupply).toBeCloseTo(1200, 6);
    expect(calculateMoneyMultiplier({ ...multiplierBenchmark, monetaryBase: 0 }).moneySupply).toBe(0);
  });

  it("准备金从法定转成超额时，乘数不变", () => {
    const result = calculateMoneyMultiplier({
      ...multiplierBenchmark, demandReserveRatio: 0.09, excessReserveRatio: 0.025,
    });
    expect(result.multiplier).toBeCloseTo(1200 / 340, 10);
  });

  it.each([
    "demandReserveRatio", "timeReserveRatio", "timeDepositRatio",
    "excessReserveRatio", "currencyRatio", "monetaryBase",
  ])("拒绝 %s 为负数或非有限数", (name) => {
    for (const value of [-0.01, NaN, Infinity]) {
      expect(() => calculateMoneyMultiplier({ ...multiplierBenchmark, [name]: value }))
        .toThrow(RangeError);
    }
  });

  it("拒绝分母为零", () => {
    expect(() => calculateMoneyMultiplier({
      demandReserveRatio: 0, excessReserveRatio: 0, currencyRatio: 0,
    })).toThrow(/分母/);
  });
});

describe("泰勒规则", () => {
  it("使用标准双 0.5 权重", () => {
    const result = calculateTaylorRule(taylorBenchmark);
    expect(result.targetRate).toBeCloseTo(0.0525, 6);
    expect(result.policyRate).toBeCloseTo(0.0525, 6);
  });

  it("对目标与上期利率做部分调整", () => {
    const result = calculateTaylorRule({
      ...taylorBenchmark, previousPolicyRate: 0.045, smoothingRho: 0.8,
    });
    expect(result.targetRate).toBeCloseTo(0.0525, 6);
    expect(result.policyRate).toBeCloseTo(0.0465, 6);
  });

  it("区分反馈系数，保留负利率", () => {
    const result = calculateTaylorRule({
      ...taylorBenchmark, inflationRate: -0.01, inflationWeight: 0.25, outputWeight: 1,
    });
    expect(result.policyRate).toBeCloseTo(-0.0025, 6);
  });

  it.each([
    { smoothingRho: -0.1 }, { smoothingRho: 1 }, { smoothingRho: NaN },
    { outputWeight: -0.5 }, { inflationWeight: Infinity }, { outputGap: NaN },
    { neutralRealRate: -Infinity }, { previousPolicyRate: NaN },
  ])("拒绝非法参数 %o", (input) => {
    expect(() => calculateTaylorRule({ ...taylorBenchmark, ...input })).toThrow(RangeError);
  });

  it("启用平滑时不可省略上期利率", () => {
    expect(() => calculateTaylorRule({ ...taylorBenchmark, smoothingRho: 0.5 }))
      .toThrow(/previousPolicyRate/);
  });
});

describe("Nelson-Siegel 期限结构", () => {
  const params = nelsonSiegelBenchmark;
  const maturities = [0.25, 1, 2, 5, 10, 30];

  it.each([
    [0.25, 0.027948129890333, 0.029767102464675],
    [1, 0.032432964424331, 0.037282471873937],
    [2, 0.036183845548744, 0.041853692005419],
    [5, 0.040454295760986, 0.043423151549840],
    [10, 0.041587268849298, 0.042238827955283],
    [30, 0.041879999198049, 0.042000012556973],
  ])("核算 %s 年的即期与瞬时远期", (tau, spot, forward) => {
    expect(nelsonSiegelYield(tau, params)).toBeCloseTo(spot, 12);
    expect(nelsonSiegelForward(tau, params)).toBeCloseTo(forward, 12);
  });

  it("按输入顺序生成曲线，独立计算未列出的 10Y−2Y 利差", () => {
    const curve = buildNelsonSiegelCurve([30, 0.25, 5], params);
    expect(curve.points.map(({ tau }) => tau)).toEqual([30, 0.25, 5]);
    expect(curve.spread10Y2Y * 10_000).toBeCloseTo(54.03423300554, 6);
  });

  it("远期利率等于负对数贴现因子的导数", () => {
    const h = 1e-5;
    const discountExponent = (tau: number) => tau * nelsonSiegelYield(tau, params);
    for (const tau of maturities) {
      const derivative = (discountExponent(tau + h) - discountExponent(tau - h)) / (2 * h);
      expect(nelsonSiegelForward(tau, params)).toBeCloseTo(derivative, 9);
    }
  });

  it.each([0, Number.MIN_VALUE, 1e-12])("在短端 %s 年保持数值稳定", (tau) => {
    expect(nelsonSiegelYield(tau, params)).toBeCloseTo(0.026, 12);
    expect(nelsonSiegelForward(tau, params)).toBeCloseTo(0.026, 12);
  });

  it("极小时间尺度下仍收敛于长期水平", () => {
    const fastDecay = { ...params, lambda: Number.MIN_VALUE };
    expect(nelsonSiegelYield(1, fastDecay)).toBeCloseTo(0.042, 12);
    expect(nelsonSiegelForward(1, fastDecay)).toBeCloseTo(0.042, 12);
  });

  it("校验期限、参数和非空期限列表", () => {
    for (const rate of [nelsonSiegelYield, nelsonSiegelForward]) {
      for (const tau of [-1, Infinity, NaN]) {
        expect(() => rate(tau, params)).toThrow(RangeError);
      }
      for (const lambda of [-1, 0, Infinity]) {
        expect(() => rate(1, { ...params, lambda })).toThrow(RangeError);
      }
      expect(() => rate(1, { ...params, beta2: NaN })).toThrow(RangeError);
    }
    expect(() => buildNelsonSiegelCurve([], params)).toThrow(RangeError);
  });

  it("逐格复核文章中的百分比及按未舍入利率计算的基点数", () => {
    const mdx = readFileSync("content/monetary/interest-rates-and-yield-curve.mdx", "utf8");
    const rows = mdx.match(/rows=\{(\[[\s\S]*?\])\}/)?.[1];
    expect(rows).toBeDefined();
    const { points, spread10Y2Y } = buildNelsonSiegelCurve(maturities, params);
    const percent = (rate: number) => `${(rate * 100).toFixed(6)}%`;
    expect(JSON.parse(rows ?? "[]")).toEqual([
      ...points.map((point) => [
        point.tau === 0.25 ? "3M" : `${point.tau}Y`,
        percent(point.yield),
        percent(point.forward),
      ]),
      ["10Y−2Y", `${(spread10Y2Y * 10_000).toFixed(6)} bp`, "—"],
    ]);
  });
});
