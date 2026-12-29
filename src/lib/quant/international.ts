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

export interface MundellFlemingInput {
  regime: "floating" | "fixed";
  capitalMobility: "low" | "moderate" | "perfect";
  /** Changes in government spending and nominal money, in index units. */
  fiscalShock?: number;
  monetaryShock?: number;
  /** Decimal change in the world rate. */
  foreignRateShock?: number;
}

interface Equilibrium {
  Y: number;
  r: number;
  e: number;
  M: number;
  A0: number;
  rStar: number;
}

export interface MundellFlemingState extends Equilibrium {
  /** Coordinates are [output, decimal interest rate]. */
  lines: Record<"IS" | "LM" | "BP", [number, number][]>;
}

// Open-economy multiplier 1 / (1 − c + m), with c = 19/30.
// A0, b and nu in IS are already normalized. A higher e is a depreciation.
const calibration = {
  openMultiplier: 1.5, b: 600, nu: 10, k: 0.8, h: 1000, P: 1, m: 0.3, NX0: -40,
};

export interface MundellFlemingResult {
  baseline: MundellFlemingState;
  shocked: MundellFlemingState;
  /** A null kappa denotes the perfect-mobility constraint r = rStar. */
  parameters: typeof calibration & { kappa: number | null };
  /** Change in money due to FX intervention alone. */
  intervention: number;
  summary: string;
}

export function solveMundellFleming({
  regime, capitalMobility, fiscalShock = 0, monetaryShock = 0, foreignRateShock = 0,
}: MundellFlemingInput): MundellFlemingResult {
  if (regime !== "fixed" && regime !== "floating") throw new RangeError("未知汇率制度");
  if (capitalMobility !== "low" && capitalMobility !== "moderate" && capitalMobility !== "perfect") {
    throw new RangeError("未知资本流动程度");
  }
  finite(fiscalShock, "fiscalShock");
  finite(monetaryShock, "monetaryShock");
  finite(foreignRateShock, "foreignRateShock");
  const kappa = capitalMobility === "perfect" ? null : capitalMobility === "low" ? 100 : 600;
  const { openMultiplier, b, nu, k, h, P, m, NX0 } = calibration;

  function equilibrium(dG: number, dM: number, drStar: number): Equilibrium {
    const A0 = finite(48 + openMultiplier * dG, "A0");
    const rStar = 0.03 + drStar;
    let Y, r, e, M;
    if (regime === "fixed") {
      // IS + BP determine activity at the peg. LM then determines the money stock.
      e = 7;
      if (kappa === null) {
        r = rStar;
        Y = A0 - b * r + nu * e;
      } else {
        Y = (kappa * (A0 - b * rStar + nu * e) + b * (NX0 + nu * e)) / (kappa + b * m);
        r = rStar + (m * Y - NX0 - nu * e) / kappa;
      }
      M = P * (k * Y - h * r);
    } else {
      M = 50 + dM;
      if (kappa === null) {
        r = rStar;
        Y = (M / P + h * r) / k;
      } else {
        // Eliminate nu*e: (1−m)Y + (b+kappa)r = A0 − NX0 + kappa*rStar.
        Y = (A0 - NX0 + kappa * rStar + (b + kappa) * M / (P * h))
          / (1 - m + (b + kappa) * k / h);
        r = (k * Y - M / P) / h;
      }
      e = (Y - A0 + b * r) / nu;
    }
    return {
      Y: positive(Y, "均衡产出"), r: finite(r, "均衡利率"), e: positive(e, "均衡汇率"),
      M: positive(M, "均衡货币供给"), A0, rStar,
    };
  }

  const start = equilibrium(0, 0, 0);
  const end = equilibrium(fiscalShock, monetaryShock, foreignRateShock);
  const margin = Math.max(8, Math.abs(end.Y - start.Y) * 0.35);
  const domain = [Math.min(start.Y, end.Y) - margin, Math.max(start.Y, end.Y) + margin];

  function withLines(state: Equilibrium): MundellFlemingState {
    const { A0, e, M, rStar } = state;
    return {
      ...state,
      lines: {
        IS: domain.map((Y) => [Y, (A0 + nu * e - Y) / b]),
        LM: domain.map((Y) => [Y, (k * Y - M / P) / h]),
        BP: domain.map((Y) => [Y, kappa === null ? rStar : rStar + (m * Y - NX0 - nu * e) / kappa]),
      },
    };
  }

  const summary = regime === "fixed"
    ? kappa === null
      ? "固定汇率与资本完全流动锁定了国内利率。央行干预抵消独立货币冲击，财政支出则按开放经济乘数拉动产出。"
      : "央行为守住汇率而调整货币供给，独立货币冲击最终被抵消。财政扩张会推高利率，资本越易流入，利率升幅越小，产出增幅越大。"
    : kappa === null
      ? "资本完全流动使国内利率跟随海外利率。财政扩张引起本币升值，净出口等额挤出新增需求。货币扩张则通过本币贬值提高产出。"
      : "汇率浮动使央行能独立调节货币供给。财政与货币扩张均能提高产出，资本流动性越高，汇率调整越削弱财政乘数、放大货币乘数。";
  return {
    baseline: withLines(start), shocked: withLines(end), parameters: { ...calibration, kappa },
    intervention: regime === "fixed" ? end.M - start.M - monetaryShock : 0,
    summary,
  };
}
