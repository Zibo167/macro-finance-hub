import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildNelsonSiegelCurve,
  calculateMoneyMultiplier,
  calculateTaylorRule,
  multiplierBenchmark,
  naturalCubicSplineYield,
  nelsonSiegelBenchmark,
  nelsonSiegelForward,
  nelsonSiegelYield,
  simulateCentralBankPolicy,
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

describe("自然三次样条", () => {
  const knots = [
    { tau: 0.25, yield: -0.002 }, { tau: 1, yield: 0.01 },
    { tau: 3, yield: 0.012 }, { tau: 10, yield: 0.027 },
  ];

  it("每个节点均精确返回原报价", () => {
    for (const point of knots) {
      expect(naturalCubicSplineYield(point.tau, knots)).toBe(point.yield);
    }
  });

  it("两节点退化为线性插值，多节点精确还原一次多项式", () => {
    const line = (t: number) => 0.006 * t - 0.004;
    for (const grid of [[0, 10], [0, 0.25, 2, 8, 10]]) {
      const quotes = grid.map((tau) => ({ tau, yield: line(tau) }));
      for (const tau of [0.1, 1.75, 5.5, 9.9]) {
        expect(naturalCubicSplineYield(tau, quotes)).toBeCloseTo(line(tau), 12);
      }
    }
  });

  it("不等距网格还原二阶连续且两端二阶导数为零的分段三次多项式", () => {
    // 非线性全局三次多项式无法同时满足两个自然边界条件。
    const cubic = (x: number) => 0.03 - 0.002 * x + 0.001 * (
      x ** 3 - 2 * Math.max(0, x - 1) ** 3 + 2 * Math.max(0, x - 3) ** 3
    );
    const quotes = [0, 1, 3, 4].map((tau) => ({ tau, yield: cubic(tau) }));
    for (let t = 0; t <= 4; t += 0.125) {
      expect(naturalCubicSplineYield(t, quotes)).toBeCloseTo(cubic(t), 12);
    }
  });

  it("拒绝外推、非法节点、重复期限和未排序输入，命中首节点也校验全表", () => {
    for (const target of [-1, 0, 10.1, NaN, Infinity]) {
      expect(() => naturalCubicSplineYield(target, knots)).toThrow(RangeError);
    }
    for (const invalid of [
      [], [knots[0]], [...knots, knots[3]], [knots[0], knots[2], knots[1]],
      [{ tau: -1, yield: 0.01 }, ...knots], [...knots, { tau: NaN, yield: 0.02 }],
      [...knots, { tau: 20, yield: Infinity }],
    ]) {
      expect(() => naturalCubicSplineYield(0.25, invalid)).toThrow(RangeError);
    }
  });
});

describe("央行政策模拟", () => {
  const base = {
    ...multiplierBenchmark, monetaryBase: 340, policyRate: 0.0275,
    inflationExpectation: 0.02, outputGap: 0,
  };

  it("按统一口径复核货币余额、泰勒缺口和期限结构三因子", () => {
    const result = simulateCentralBankPolicy(base);
    expect(result.multiplier).toBeCloseTo(60 / 17, 12);
    expect(result.moneySupply).toBeCloseTo(1200, 9);
    expect(result.taylorTargetRate).toBeCloseTo(0.035, 12);
    expect(result.policyDeviationBps).toBeCloseTo(-75, 9);
    const { beta0, beta1, beta2 } = result.params;
    expect(beta0).toBeCloseTo(0.043, 12);
    expect(beta0 + beta1).toBeCloseTo(base.policyRate, 12);
    expect(beta2).toBeCloseTo(-0.0045, 12);
    expect(result.curve.map(({ tau }) => tau)).toEqual(Array.from({ length: 120 }, (_, i) => (i + 1) / 4));
    for (const [index, spot, forward] of [
      [0, 0.028243221786258, 0.028966013795937],
      [7, 0.032406842225678, 0.036251543749938],
      [39, 0.039431313953130, 0.042843430234351],
      [119, 0.041800000329332, 0.042999994771138],
    ]) {
      expect(result.curve[index].yield).toBeCloseTo(spot, 12);
      expect(result.curve[index].forward).toBeCloseTo(forward, 12);
    }
  });

  it.each([
    [0.015, 0.02, 130.729622519, "陡峭化"],
    [0.0275, 0.02, 70.244717275, "正常"],
    [0.039, 0.02, 14.598604450, "平坦化"],
    [0.065, 0.03, -59.849220995, "倒挂"],
  ] as const)("利率 %s 和通胀预期 %s 的 10Y−2Y 利差与形态", (policyRate, inflationExpectation, bps, shape) => {
    const result = simulateCentralBankPolicy({ ...base, policyRate, inflationExpectation });
    expect(result.spread10Y2Y).toBeCloseTo(bps / 10_000, 12);
    expect(result.spreadBps).toBeCloseTo(bps, 8);
    expect(result.curveShape).toBe(shape);
  });

  it("单独降准 50 bp 只增加货币供给，产出缺口和期限溢价各自改变对应的利率", () => {
    const cut = simulateCentralBankPolicy({ ...base, demandReserveRatio: 0.095 });
    expect(cut.moneySupply).toBeCloseTo(340 * 1.2 / 0.335, 9);
    expect(cut.curve).toEqual(simulateCentralBankPolicy(base).curve);
    const slump = simulateCentralBankPolicy({
      ...base, outputGap: -0.03, neutralRealRate: 0.01, termPremium: 0.012, targetInflation: 0.025,
    });
    expect(slump.taylorTargetRate).toBeCloseTo(0.0125, 12);
    expect(slump.params.beta0).toBeCloseTo(0.042, 12);
    expect(slump.params.beta2).toBeCloseTo(0.009, 12);
  });

  it.each([
    { monetaryBase: -1 }, { outputGap: NaN }, { policyRate: Infinity },
    { inflationExpectation: NaN }, { termPremium: Infinity }, { lambda: 0 },
  ])("拒绝非法模拟参数 %o", (changes) => {
    expect(() => simulateCentralBankPolicy({ ...base, ...changes })).toThrow(RangeError);
  });
});
