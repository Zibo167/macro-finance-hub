import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  calculateCoveredInterestParity,
  calculatePurchasingPowerParity,
  cipBenchmark,
  evaluateCoveredArbitrage,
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
