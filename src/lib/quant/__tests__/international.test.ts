import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  calculateCoveredInterestParity,
  calculatePurchasingPowerParity,
  cipBenchmark,
  evaluateCoveredArbitrage,
  solveMundellFleming,
  type MundellFlemingState,
} from "@/lib/quant/international";

describe("抛补利率平价", () => {
  it("复核一年期美元付款的人民币复制成本、掉期点与年化贴水", () => {
    const result = calculateCoveredInterestParity(cipBenchmark);
    expect(result.forwardRate).toBeCloseTo(7.027751196172249, 12);
    expect(result.swapPoints).toBeCloseTo(-1722.48803827751, 6);
    expect(result.annualizedPremium).toBeCloseTo(-0.023923444976077, 12);
  });

  it("按实际期限进行简单年化，保留负利率", () => {
    const result = calculateCoveredInterestParity({
      spotRate: 2, domesticRate: 0.04, foreignRate: -0.04, tenorYears: 0.25,
    });
    expect(result.forwardRate).toBeCloseTo(202 / 99, 10);
    expect(result.swapPoints).toBeCloseTo(40_000 / 99, 6);
    expect(result.annualizedPremium).toBeCloseTo(8 / 99, 10);
  });

  it("极短期限也能分辨年化利差", () => {
    const result = calculateCoveredInterestParity({ ...cipBenchmark, tenorYears: 1e-15 });
    expect(result.annualizedPremium).toBeCloseTo(-0.025, 12);
  });

  it.each([
    { spotRate: 0 }, { spotRate: -1 }, { tenorYears: 0 }, { tenorYears: -1 },
    { foreignRate: -0.5, tenorYears: 2 }, { domesticRate: -1 }, { foreignRate: Infinity },
    { domesticRate: NaN }, { spotRate: Number.MAX_VALUE, domesticRate: 2 },
  ])("拒绝非法汇率、期限和本利和 %o", (input) => {
    expect(() => calculateCoveredInterestParity({ ...cipBenchmark, ...input })).toThrow(RangeError);
  });
});

describe("抛补套利边界", () => {
  const quotes = {
    spotBid: 7.1995, spotAsk: 7.2005, forwardBid: 7.029, forwardAsk: 7.031,
    domesticBid: 0.0195, domesticAsk: 0.0205, foreignBid: 0.0445, foreignAsk: 0.0455,
    tenorYears: 1, transactionCostRate: 0.0002,
  };

  it("即期、利率和远期价差以及交易成本均为零时，区间退化为 CIP 理论值", () => {
    const { forwardRate } = calculateCoveredInterestParity(cipBenchmark);
    const result = evaluateCoveredArbitrage({
      spotBid: 7.2, spotAsk: 7.2, forwardBid: forwardRate, forwardAsk: forwardRate,
      domesticBid: 0.02, domesticAsk: 0.02, foreignBid: 0.045, foreignAsk: 0.045, tenorYears: 1,
    });
    expect(result.noArbLower).toBeCloseTo(forwardRate, 12);
    expect(result.noArbUpper).toBeCloseTo(forwardRate, 12);
    expect(result.direction).toBe("no-arbitrage");
    expect(result.annualizedProfitBps).toBe(0);
  });

  it("中间价偏离 CIP 时仍可能没有可成交的套利", () => {
    const result = evaluateCoveredArbitrage(quotes);
    expect(result.noArbLower).toBeCloseTo(7.019055257723577, 12);
    expect(result.noArbUpper).toBeCloseTo(7.036457794191677, 12);
    expect(result.direction).toBe("no-arbitrage");
    expect(result.annualizedProfitBps).toBe(0);
  });

  it("边界上及远期买卖价跨越整个区间时均无套利", () => {
    const { noArbLower, noArbUpper } = evaluateCoveredArbitrage(quotes);
    for (const [forwardBid, forwardAsk] of [[noArbLower, noArbLower], [noArbUpper, noArbUpper], [7, 7.1]]) {
      const result = evaluateCoveredArbitrage({ ...quotes, forwardBid, forwardAsk });
      expect(result.direction).toBe("no-arbitrage");
      expect(result.annualizedProfitBps).toBe(0);
    }
  });

  it.each([
    [1, 7.05, 7.051, "borrow-domestic", 19.640309700715],
    [1, 7.009, 7.01, "borrow-foreign", 13.505380813124],
    [0.25, 7.18, 7.181, "borrow-domestic", 116.78612318589],
    [0.25, 7.019, 7.02, "borrow-foreign", 759.533578276353],
  ] as const)("按 %s 年期报价 %s / %s 复核借入币种与净收益", (tenorYears, forwardBid, forwardAsk, direction, bps) => {
    const result = evaluateCoveredArbitrage({ ...quotes, tenorYears, forwardBid, forwardAsk });
    expect(result.direction).toBe(direction);
    expect(result.annualizedProfitBps).toBeCloseTo(bps, 6);
  });

  it.each([
    { spotBid: 0 }, { forwardBid: -1 }, { spotAsk: 7.1 }, { forwardAsk: 7 },
    { domesticBid: 0.03 }, { foreignAsk: 0.01 }, { tenorYears: 0 }, { domesticBid: -1 },
    { foreignBid: -1 }, { forwardAsk: NaN }, { domesticAsk: Infinity },
    { transactionCostRate: -0.1 }, { transactionCostRate: 1 }, { transactionCostRate: NaN },
  ])("拒绝倒置价格和无效参数 %o", (input) => {
    expect(() => evaluateCoveredArbitrage({ ...quotes, ...input })).toThrow(RangeError);
  });

  it("逐格复核文章表 2.1 的期限、利率、掉期点与套利边界", () => {
    const mdx = readFileSync("content/international/exchange-rate-parity-and-trilemma.mdx", "utf8");
    const rows = mdx.match(/rows=\{(\[[\s\S]*?\])\}/)?.[1];
    expect(rows).toBeDefined();
    const scenarios = [
      [1, 0.02, 0.045], [0.25, 0.02, 0.045], [0.5, 0.02, 0.045],
      [1, 0.025, 0.035], [1, 0.03, 0.03], [1, 0.04, 0.03],
    ];
    const values = scenarios.map(([tenorYears, domesticRate, foreignRate]) => {
      const { forwardRate, swapPoints } = calculateCoveredInterestParity({
        spotRate: 7.2, tenorYears, domesticRate, foreignRate,
      });
      const { noArbLower, noArbUpper } = evaluateCoveredArbitrage({
        ...quotes, tenorYears, forwardBid: forwardRate, forwardAsk: forwardRate,
        domesticBid: domesticRate - 0.0005, domesticAsk: domesticRate + 0.0005,
        foreignBid: foreignRate - 0.0005, foreignAsk: foreignRate + 0.0005,
      });
      return [
        tenorYears === 1 ? "1Y" : tenorYears * 12 + "M",
        (domesticRate * 100).toFixed(2) + "%", (foreignRate * 100).toFixed(2) + "%",
        ...[forwardRate, swapPoints, noArbLower, noArbUpper].map((value) => value.toFixed(6)),
      ];
    });
    expect(JSON.parse(rows ?? "[]")).toEqual(values);
  });
});

describe("购买力平价", () => {
  const prices = {
    spotRate: 7.2, domesticPriceLevel: 700, foreignPriceLevel: 100,
    domesticInflation: 0.02, foreignInflation: 0.04,
  };

  it("保持直接标价法，区分绝对 PPP、相对变动及实际汇率", () => {
    const result = calculatePurchasingPowerParity(prices);
    expect(result.absolutePPP).toBeCloseTo(7, 6);
    expect(result.relativeChange).toBeCloseTo(-1 / 52, 10);
    expect(result.realExchangeRate).toBeCloseTo(36 / 35, 10);
  });

  it.each([
    { spotRate: -1 }, { domesticPriceLevel: 0 }, { foreignPriceLevel: 0 },
    { domesticInflation: -1 }, { foreignInflation: -1 }, { domesticInflation: NaN },
  ])("拒绝零分母、负价格与无效通胀 %o", (input) => {
    expect(() => calculatePurchasingPowerParity({ ...prices, ...input })).toThrow(RangeError);
  });
});

describe("蒙代尔–弗莱明均衡", () => {
  const mixed = { fiscalShock: 4, monetaryShock: -2, foreignRateShock: 0.005 };
  const cases = [
    ["fixed", "low", 101.07142857143, 0.038214285714, 7, 42.64285714286],
    ["fixed", "moderate", 102.30769230769, 0.036153846154, 7, 45.69230769231],
    ["fixed", "perfect", 103, 0.035, 7, 47.4],
    ["floating", "low", 104.04761904762, 0.035238095238, 7.11904761905, 48],
    ["floating", "moderate", 103.97590361446, 0.035180722892, 7.10843373494, 48],
    ["floating", "perfect", 103.75, 0.035, 7.075, 48],
  ] as const;

  function checkEquations(state: MundellFlemingState, kappa: number | null) {
    const { A0, M, rStar, e, lines } = state;
    const residuals = {
      IS: (Y: number, r: number) => Y - A0 + 600 * r - 10 * e,
      LM: (Y: number, r: number) => M - 0.8 * Y + 1000 * r,
      BP: (Y: number, r: number) => kappa === null
        ? r - rStar : -40 - 0.3 * Y + 10 * e + kappa * (r - rStar),
    };
    for (const name of ["IS", "LM", "BP"] as const) {
      expect(Math.abs(residuals[name](state.Y, state.r))).toBeLessThan(1e-8);
      const line = lines[name];
      expect(line[0][0]).toBeLessThan(state.Y);
      expect(line[line.length - 1][0]).toBeGreaterThan(state.Y);
      for (const [Y, r] of line) expect(Math.abs(residuals[name](Y, r))).toBeLessThan(1e-8);
    }
  }

  it.each(cases)("%s / %s 基线、复合冲击、三条直线和干预金额", (regime, capitalMobility, Y, r, e, M) => {
    const { baseline, shocked, intervention, parameters } = solveMundellFleming({
      regime, capitalMobility, ...mixed,
    });
    const kappa = { low: 100, moderate: 600, perfect: null }[capitalMobility];
    expect(parameters.kappa).toBe(kappa);
    expect(baseline).toMatchObject({ A0: 48, rStar: 0.03 });
    expect(baseline.Y).toBeCloseTo(100, 10);
    expect(baseline.r).toBeCloseTo(0.03, 10);
    expect(baseline.e).toBeCloseTo(7, 10);
    expect(baseline.M).toBeCloseTo(50, 10);
    expect(shocked.A0).toBe(54);
    expect(shocked.rStar).toBeCloseTo(0.035, 10);
    expect(shocked.Y).toBeCloseTo(Y, 9);
    expect(shocked.r).toBeCloseTo(r, 9);
    expect(shocked.e).toBeCloseTo(e, 9);
    expect(shocked.M).toBeCloseTo(M, 9);
    expect(shocked.M - baseline.M).toBeCloseTo(mixed.monetaryShock + intervention, 10);
    checkEquations(baseline, kappa);
    checkEquations(shocked, kappa);
  });

  it.each(["low", "moderate", "perfect"] as const)("固定汇率下干预消除货币冲击，财政乘数为正 · %s", (capitalMobility) => {
    const model = { regime: "fixed", capitalMobility } as const;
    const money = solveMundellFleming({ ...model, monetaryShock: 5 });
    expect(money.shocked).toEqual(money.baseline);
    expect(money.intervention).toBe(-5);
    const fiscal = solveMundellFleming({ ...model, fiscalShock: 4 });
    const multiplier = { low: 15 / 28, moderate: 15 / 13, perfect: 1.5 }[capitalMobility];
    expect(fiscal.shocked.Y - fiscal.baseline.Y).toBeCloseTo(4 * multiplier, 10);
    expect(fiscal.shocked.e).toBe(7);
    if (capitalMobility === "perfect") expect(fiscal.intervention).toBeCloseTo(4.8, 10);
  });

  it("浮动汇率与资本完全流动下，财政完全挤出、货币扩张提高产出并使本币贬值", () => {
    const model = { regime: "floating", capitalMobility: "perfect" } as const;
    const fiscal = solveMundellFleming({ ...model, fiscalShock: 4 });
    expect(fiscal.shocked.Y).toBe(fiscal.baseline.Y);
    expect(fiscal.shocked.e).toBeCloseTo(6.4, 10);
    const money = solveMundellFleming({ ...model, monetaryShock: 4 });
    expect(money.shocked.Y).toBeCloseTo(105, 10);
    expect(money.shocked.e).toBeCloseTo(7.5, 10);
    expect(money.shocked.r).toBe(money.baseline.r);
    expect(money.intervention).toBe(0);
  });

  it.each([
    { fiscalShock: NaN }, { monetaryShock: Infinity }, { foreignRateShock: -Infinity },
    { monetaryShock: -50 }, { fiscalShock: 100 },
  ])("拒绝非有限冲击与非正的均衡货币或汇率 %o", (shock) => {
    expect(() => solveMundellFleming({
      regime: "floating", capitalMobility: "perfect", ...shock,
    })).toThrow(RangeError);
  });
});
