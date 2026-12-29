import type { MetricMetadata } from "./metadata";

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

/** Natural spline on an increasing maturity grid. Extrapolation is intentionally undefined. */
export function naturalCubicSplineYield(
  targetMaturity: number,
  knots: readonly { tau: number; yield: number }[],
): number {
  nonNegative("targetMaturity", targetMaturity);
  const n = knots.length;
  if (n < 2) throw new RangeError("样条插值至少需要两个期限节点");
  for (let i = 0; i < n; i++) {
    nonNegative("tau", knots[i].tau);
    finite("yield", knots[i].yield);
    if (i > 0 && knots[i].tau <= knots[i - 1].tau) {
      throw new RangeError("样条节点期限必须严格递增");
    }
  }
  const right = knots.findIndex(({ tau }) => tau >= targetMaturity);
  if (right < 0 || targetMaturity < knots[0].tau) {
    throw new RangeError("目标期限超出样条节点范围");
  }
  if (knots[right].tau === targetMaturity) return knots[right].yield;

  // Solve the tridiagonal system for knot second derivatives in O(n).
  // The first and last entries stay zero, imposing the natural boundaries.
  const upper = new Float64Array(n);
  const second = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) {
    const leftGap = knots[i].tau - knots[i - 1].tau;
    const rightGap = knots[i + 1].tau - knots[i].tau;
    const leftSlope = (knots[i].yield - knots[i - 1].yield) / leftGap;
    const rightSlope = (knots[i + 1].yield - knots[i].yield) / rightGap;
    const pivot = 2 * (leftGap + rightGap) - leftGap * upper[i - 1];
    upper[i] = rightGap / pivot;
    second[i] = (6 * (rightSlope - leftSlope) - leftGap * second[i - 1]) / pivot;
  }
  for (let i = n - 2; i > 0; i--) second[i] -= upper[i] * second[i + 1];

  const left = right - 1;
  const width = knots[right].tau - knots[left].tau;
  const a = (knots[right].tau - targetMaturity) / width;
  const b = (targetMaturity - knots[left].tau) / width;
  const linear = a * knots[left].yield + b * knots[right].yield;
  const curvature = (1 + a) * second[left] + (1 + b) * second[right];
  return finite("样条收益率", linear - a * b * curvature * width * width / 6);
}

export interface CentralBankPolicyInput extends MoneyMultiplierInput {
  monetaryBase: number;
  policyRate: number;
  inflationExpectation: number;
  outputGap: number;
  neutralRealRate?: number;
  targetInflation?: number;
  termPremium?: number;
  lambda?: number;
}

export const steadyPolicy = Object.freeze({
  demandReserveRatio: 0.1, policyRate: 0.0275, inflationExpectation: 0.02, outputGap: 0,
  currencyRatio: 0.12, excessReserveRatio: 0.015, monetaryBase: 40,
} satisfies CentralBankPolicyInput);

export const policyPresets = [
  ["基准稳健", steadyPolicy, "steady"],
  ["激进加息抗通胀", { ...steadyPolicy, policyRate: 0.065, inflationExpectation: 0.03, outputGap: 0.01 }, "hike"],
  ["全面降准稳增长", { ...steadyPolicy, demandReserveRatio: 0.095 }, "rrr-cut"],
  ["滞胀冲击", { ...steadyPolicy, policyRate: 0.045, inflationExpectation: 0.06, outputGap: -0.035 }, "stagflation"],
] as const;

export function classifyCurveSlope(spreadBps: number) {
  finite("spreadBps", spreadBps);
  return spreadBps < 0 ? "倒挂" : spreadBps < 25 ? "较平坦" : spreadBps < 100 ? "正常" : "较陡峭";
}

/** The label identifies a comparison date or an explicitly named scenario. */
export function compareCurveSlope(currentBps: number, baseline: { label: string; spreadBps: number }) {
  const label = baseline.label.trim();
  if (!label) throw new RangeError("比较利差时请明确基期日期或基准情景。");
  const delta = finite("changeBps", finite("currentBps", currentBps) - finite("baseline", baseline.spreadBps));
  // Subtracting rates before converting to bp can magnify roundoff even near a zero spread.
  const tolerance = Number.EPSILON * Math.max(10_000, Math.abs(currentBps), Math.abs(baseline.spreadBps));
  const changeBps = Math.abs(delta) <= tolerance ? 0 : delta;
  return {
    baseline: { label, spreadBps: baseline.spreadBps },
    changeBps,
    direction: changeBps > 0 ? "走陡" : changeBps < 0 ? "走平" : "不变",
  } as const;
}

export interface CurveResult {
  params: NelsonSiegelParams;
  curve: NelsonSiegelPoint[];
  spread10Y2Y: number;
  spreadBps: number;
  curveShape: ReturnType<typeof classifyCurveSlope>;
  metadata: MetricMetadata;
}

export interface CentralBankPolicyResult extends CurveResult {
  multiplier: number;
  moneySupply: number;
  taylorTargetRate: number;
  /** Actual policy rate less the rule-implied rate, in basis points. */
  policyDeviationBps: number;
}

const quarterlyMaturities = Array.from({ length: 120 }, (_, index) => (index + 1) / 4);

export function calculateScenarioCurve(
  params: NelsonSiegelParams,
  scenario: Pick<MetricMetadata, "label" | "source" | "assumptions"> & {
    kind: "article" | "policy";
    parameters?: Record<string, number>;
  },
): CurveResult {
  const { points, spread10Y2Y } = buildNelsonSiegelCurve(quarterlyMaturities, params);
  const spreadBps = finite("spreadBps", spread10Y2Y * 10_000);
  const parameters = { ...scenario.parameters, ...params };
  const units = Object.fromEntries(Object.keys(parameters).map(key =>
    [key, key === "monetaryBase" ? "万亿元" : key === "lambda" ? "年" : "小数"] as const));
  return {
    params, curve: points, spread10Y2Y, spreadBps, curveShape: classifyCurveSlope(spreadBps),
    metadata: {
      ...scenario, sourceKind: scenario.kind, parameters,
      version: "nelson-siegel-v1", sample: null, observationDate: null,
      units: { ...units, tau: "年", yield: "小数", forward: "小数", spread10Y2Y: "小数", spreadBps: "bp" },
      transformation: "Nelson–Siegel 连续复利零息即期利率，10Y−2Y = (y(10) − y(2)) × 10000 bp，先相减再舍入。",
    },
  };
}

export function simulateCentralBankPolicy(input: CentralBankPolicyInput): CentralBankPolicyResult {
  const {
    policyRate, inflationExpectation, outputGap, neutralRealRate = 0.015,
    targetInflation = 0.02, termPremium = 0.008, lambda = 1.8,
  } = input;
  const { multiplier, moneySupply } = calculateMoneyMultiplier(input);
  if (moneySupply === undefined) throw new RangeError("政策模拟需要基础货币 monetaryBase");
  const weights = { inflationWeight: 0.5, outputWeight: 0.5, curvatureWeight: 0.6 };
  const { targetRate } = calculateTaylorRule({
    neutralRealRate, inflationRate: inflationExpectation, targetInflation, outputGap,
    inflationWeight: weights.inflationWeight, outputWeight: weights.outputWeight,
  });
  const deviation = finite("policyRate", policyRate) - targetRate;
  const beta0 = neutralRealRate + inflationExpectation + finite("termPremium", termPremium);
  // Teaching calibration: tightening relative to Taylor raises intermediate yields.
  const params = { beta0, beta1: policyRate - beta0, beta2: weights.curvatureWeight * deviation, lambda };
  const scenario = policyPresets.find(([, preset]) =>
    Object.keys(input).length === Object.keys(preset).length &&
    (Object.keys(preset) as (keyof typeof steadyPolicy)[]).every(key => input[key] === preset[key]));
  const curve = calculateScenarioCurve(params, {
    kind: "policy", label: `政策情景 · 零息即期 · ${scenario?.[0] ?? "自定义"}`,
    source: "/sandbox/ 货币银行学 · 央行政策与利率模拟器",
    parameters: {
      ...input, neutralRealRate, targetInflation, termPremium, ...weights,
      timeDepositRatio: input.timeDepositRatio ?? 0, timeReserveRatio: input.timeReserveRatio ?? 0,
    },
    assumptions: "教学情景。利率和缺口用小数，基础货币用万亿元。短端取政策利率，长端为中性实际利率加通胀预期与期限溢价，曲率取政策利率偏离泰勒目标的 0.6 倍。",
  });
  return {
    ...curve,
    multiplier, moneySupply, taylorTargetRate: targetRate,
    policyDeviationBps: finite("policyDeviationBps", deviation * 10_000),
  };
}
