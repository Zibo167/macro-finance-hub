/** Exchange rates are domestic units per foreign unit. Rates are decimals. */
export interface CoveredInterestParityInput {
  spotRate: number;
  domesticRate: number;
  foreignRate: number;
  tenorYears: number;
}

export interface CoveredInterestParityResult {
  forwardRate: number;
  /** One pip equals 0.0001 units of the quoted rate. */
  swapPoints: number;
  annualizedPremium: number;
}

export const cipBenchmark = Object.freeze({
  spotRate: 7.2,
  domesticRate: 0.02,
  foreignRate: 0.045,
  tenorYears: 1,
} satisfies CoveredInterestParityInput);

export interface CoveredArbitrageInput {
  spotBid: number;
  spotAsk: number;
  forwardBid: number;
  forwardAsk: number;
  domesticBid: number;
  domesticAsk: number;
  foreignBid: number;
  foreignAsk: number;
  tenorYears: number;
  /** Single haircut on converted proceeds at maturity, not an annual rate. */
  transactionCostRate?: number;
}

export type ArbitrageDirection = "borrow-domestic" | "borrow-foreign" | "no-arbitrage";

export interface CoveredArbitrageResult {
  noArbLower: number;
  noArbUpper: number;
  direction: ArbitrageDirection;
  /** Simple annualized net profit per unit of borrowed principal. */
  annualizedProfitBps: number;
}

export interface PurchasingPowerParityInput {
  spotRate: number;
  domesticPriceLevel: number;
  foreignPriceLevel: number;
  domesticInflation: number;
  foreignInflation: number;
}

export interface PurchasingPowerParityResult {
  absolutePPP: number;
  relativeChange: number;
  realExchangeRate: number;
}

function finite(value: number, name: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${name} 必须为有限数`);
  return value;
}

function positive(value: number, name: string): number {
  if (finite(value, name) <= 0) throw new RangeError(`${name} 必须大于 0`);
  return value;
}

function gross(rate: number, years: number, name: string): number {
  return positive(1 + finite(rate, name) * years, `${name} 对应的本利和系数`);
}

function ordered(bid: number, ask: number, name: string): void {
  if (bid > ask) throw new RangeError(`${name} 的 bid 不得高于 ask`);
}

export function calculateCoveredInterestParity({
  spotRate,
  domesticRate,
  foreignRate,
  tenorYears,
}: CoveredInterestParityInput): CoveredInterestParityResult {
  positive(spotRate, "spotRate");
  positive(tenorYears, "tenorYears");
  const domestic = gross(domesticRate, tenorYears, "domesticRate");
  const foreign = gross(foreignRate, tenorYears, "foreignRate");
  // Avoid subtracting near-identical spot and forward quotes at short tenors.
  const annualizedPremium = finite((domesticRate - foreignRate) / foreign, "annualizedPremium");
  return {
    forwardRate: positive(spotRate * (domestic / foreign), "forwardRate"),
    swapPoints: finite(spotRate * (annualizedPremium * tenorYears) * 10_000, "swapPoints"),
    annualizedPremium,
  };
}

export function evaluateCoveredArbitrage({
  spotBid,
  spotAsk,
  forwardBid,
  forwardAsk,
  domesticBid,
  domesticAsk,
  foreignBid,
  foreignAsk,
  tenorYears,
  transactionCostRate = 0,
}: CoveredArbitrageInput): CoveredArbitrageResult {
  positive(tenorYears, "tenorYears");
  ordered(positive(spotBid, "spotBid"), positive(spotAsk, "spotAsk"), "spot");
  ordered(positive(forwardBid, "forwardBid"), positive(forwardAsk, "forwardAsk"), "forward");
  ordered(domesticBid, domesticAsk, "domestic");
  ordered(foreignBid, foreignAsk, "foreign");
  if (finite(transactionCostRate, "transactionCostRate") < 0 || transactionCostRate >= 1) {
    throw new RangeError("transactionCostRate 必须在 [0, 1) 内");
  }

  const keep = 1 - transactionCostRate;
  const domesticDeposit = gross(domesticBid, tenorYears, "domesticBid");
  const domesticDebt = gross(domesticAsk, tenorYears, "domesticAsk");
  const foreignDeposit = gross(foreignBid, tenorYears, "foreignBid");
  const foreignDebt = gross(foreignAsk, tenorYears, "foreignAsk");

  const noArbLower = positive(spotBid * (domesticDeposit / foreignDebt) * keep, "noArbLower");
  const noArbUpper = positive(spotAsk * (domesticDebt / foreignDeposit) / keep, "noArbUpper");

  // At the boundary, converted proceeds exactly cover the debt. Measuring
  // deviations from it also avoids spurious profits on break-even quotes.
  let direction: ArbitrageDirection = "no-arbitrage";
  let profit = 0;
  if (forwardBid > noArbUpper) {
    direction = "borrow-domestic";
    profit = domesticDebt * ((forwardBid - noArbUpper) / noArbUpper);
  } else if (forwardAsk < noArbLower) {
    direction = "borrow-foreign";
    profit = foreignDebt * ((noArbLower - forwardAsk) / forwardAsk);
  }

  return {
    noArbLower,
    noArbUpper,
    direction,
    annualizedProfitBps: finite((profit / tenorYears) * 10_000, "annualizedProfitBps"),
  };
}

export function calculatePurchasingPowerParity({
  spotRate,
  domesticPriceLevel,
  foreignPriceLevel,
  domesticInflation,
  foreignInflation,
}: PurchasingPowerParityInput): PurchasingPowerParityResult {
  positive(spotRate, "spotRate");
  positive(domesticPriceLevel, "domesticPriceLevel");
  positive(foreignPriceLevel, "foreignPriceLevel");
  gross(domesticInflation, 1, "domesticInflation");
  const foreignGrowth = gross(foreignInflation, 1, "foreignInflation");
  const absolutePPP = positive(domesticPriceLevel / foreignPriceLevel, "absolutePPP");
  return {
    absolutePPP,
    relativeChange: finite((domesticInflation - foreignInflation) / foreignGrowth, "relativeChange"),
    realExchangeRate: positive(spotRate / absolutePPP, "realExchangeRate"),
  };
}
