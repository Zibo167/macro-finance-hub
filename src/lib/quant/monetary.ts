/** Rates and gaps are decimals. Maturities and the Nelson–Siegel scale are in years. */
export interface MoneyMultiplierInput {
  currencyRatio: number;
  demandReserveRatio: number;
  excessReserveRatio: number;
  timeDepositRatio?: number;
  timeReserveRatio?: number;
  monetaryBase?: number;
}

export interface MoneyMultiplierResult {
  multiplier: number;
  moneySupply?: number;
}

export interface TaylorRuleInput {
  neutralRealRate: number;
  inflationRate: number;
  targetInflation: number;
  outputGap: number;
  inflationWeight?: number;
  outputWeight?: number;
  smoothingRho?: number;
  previousPolicyRate?: number;
}

export interface TaylorRuleResult {
  targetRate: number;
  policyRate: number;
}

export interface NelsonSiegelParams {
  beta0: number;
  beta1: number;
  beta2: number;
  lambda: number;
}

export interface NelsonSiegelPoint {
  tau: number;
  yield: number;
  forward: number;
}

export interface NelsonSiegelCurve {
  points: NelsonSiegelPoint[];
  /** Decimal yield difference before conversion to basis points. */
  spread10Y2Y: number;
}

export const multiplierBenchmark = Object.freeze({
  currencyRatio: 0.2,
  demandReserveRatio: 0.1,
  excessReserveRatio: 0.015,
  timeDepositRatio: 0.5,
  timeReserveRatio: 0.05,
} satisfies MoneyMultiplierInput);

export const taylorBenchmark = Object.freeze({
  neutralRealRate: 0.02,
  inflationRate: 0.03,
  targetInflation: 0.02,
  outputGap: -0.005,
} satisfies TaylorRuleInput);

export const nelsonSiegelBenchmark: Readonly<NelsonSiegelParams> = Object.freeze({
  beta0: 0.042,
  beta1: -0.016,
  beta2: 0.014,
  lambda: 1.8,
});

function finite(name: string, value: number): number {
  if (!Number.isFinite(value)) throw new RangeError(`${name} 必须为有限数值`);
  return value;
}

function nonNegative(name: string, value: number) {
  if (finite(name, value) < 0) throw new RangeError(`${name} 不能为负数`);
}

export function calculateMoneyMultiplier({
  currencyRatio,
  demandReserveRatio,
  excessReserveRatio,
  timeDepositRatio = 0,
  timeReserveRatio = 0,
  monetaryBase,
}: MoneyMultiplierInput): MoneyMultiplierResult {
  nonNegative("currencyRatio", currencyRatio);
  nonNegative("demandReserveRatio", demandReserveRatio);
  nonNegative("excessReserveRatio", excessReserveRatio);
  nonNegative("timeDepositRatio", timeDepositRatio);
  nonNegative("timeReserveRatio", timeReserveRatio);
  const denominator = demandReserveRatio + timeReserveRatio * timeDepositRatio
    + excessReserveRatio + currencyRatio;
  if (finite("货币乘数分母", denominator) === 0) {
    throw new RangeError("货币乘数分母必须大于零");
  }

  const multiplier = finite("multiplier", (1 + currencyRatio) / denominator);
  if (monetaryBase === undefined) return { multiplier };
  nonNegative("monetaryBase", monetaryBase);
  return { multiplier, moneySupply: finite("moneySupply", multiplier * monetaryBase) };
}

export function calculateTaylorRule({
  neutralRealRate,
  inflationRate,
  targetInflation,
  outputGap,
  inflationWeight = 0.5,
  outputWeight = 0.5,
  smoothingRho = 0,
  previousPolicyRate,
}: TaylorRuleInput): TaylorRuleResult {
  finite("neutralRealRate", neutralRealRate);
  finite("inflationRate", inflationRate);
  finite("targetInflation", targetInflation);
  finite("outputGap", outputGap);
  nonNegative("inflationWeight", inflationWeight);
  nonNegative("outputWeight", outputWeight);
  if (finite("smoothingRho", smoothingRho) < 0 || smoothingRho >= 1) {
    throw new RangeError("smoothingRho 必须在 [0, 1) 范围内");
  }
  if (smoothingRho > 0 && previousPolicyRate === undefined) {
    throw new RangeError("利率平滑需要上期政策利率 previousPolicyRate");
  }
  if (previousPolicyRate !== undefined) finite("previousPolicyRate", previousPolicyRate);

  const targetRate = neutralRealRate + inflationRate
    + inflationWeight * (inflationRate - targetInflation) + outputWeight * outputGap;
  const policyRate = smoothingRho * (previousPolicyRate ?? 0) + (1 - smoothingRho) * targetRate;
  return {
    targetRate: finite("targetRate", targetRate),
    policyRate: finite("policyRate", policyRate),
  };
}

function curvePoint(tau: number, { beta0, beta1, beta2, lambda }: NelsonSiegelParams): NelsonSiegelPoint {
  nonNegative("tau", tau);
  finite("beta0", beta0);
  finite("beta1", beta1);
  finite("beta2", beta2);
  if (finite("lambda", lambda) <= 0) throw new RangeError("lambda 必须大于零");

  const x = tau / lambda;
  if (x === 0) {
    const shortRate = finite("shortRate", beta0 + beta1);
    return { tau, yield: shortRate, forward: shortRate };
  }
  // The scaled maturity can overflow for a positive but extremely small lambda.
  if (x === Infinity) return { tau, yield: beta0, forward: beta0 };

  const decay = Math.exp(-x);
  const loading = -Math.expm1(-x) / x;
  return {
    tau,
    yield: finite("yield", beta0 + beta1 * loading + beta2 * (loading - decay)),
    forward: finite("forward", beta0 + beta1 * decay + beta2 * (x * decay)),
  };
}

export function nelsonSiegelYield(tau: number, params: NelsonSiegelParams): number {
  return curvePoint(tau, params).yield;
}

export function nelsonSiegelForward(tau: number, params: NelsonSiegelParams): number {
  return curvePoint(tau, params).forward;
}

export function buildNelsonSiegelCurve(
  maturities: readonly number[],
  params: NelsonSiegelParams,
): NelsonSiegelCurve {
  if (!maturities.length) throw new RangeError("maturities 至少需要一个期限");
  const points = maturities.map((tau) => curvePoint(tau, params));
  const spread10Y2Y = nelsonSiegelYield(10, params) - nelsonSiegelYield(2, params);
  return { points, spread10Y2Y: finite("spread10Y2Y", spread10Y2Y) };
}
