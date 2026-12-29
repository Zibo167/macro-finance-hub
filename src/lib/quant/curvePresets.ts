import { metadataComment } from "./metadata";
import { calculateScenarioCurve, nelsonSiegelBenchmark, type CurveResult } from "./monetary";

// Fixed coefficients from table 1. The policy sliders have no role in this calculation.
export const articleCurvePreset = Object.freeze({
  id: "article-table-1",
  ...calculateScenarioCurve(nelsonSiegelBenchmark, {
    kind: "article",
    label: "文章模型 · 零息即期 · 固定参数",
    source: "/knowledge/monetary/interest-rates-and-yield-curve/ 表 1",
    assumptions: "教学模型。固定四个参数，直接计算连续复利零息曲线与瞬时远期利率，无历史观测日期。",
  }),
});
export const articleCurveHref = `/sandbox/?preset=${articleCurvePreset.id}`;

/** Accept window.location.search or a read-only URLSearchParams. Ignore coefficient overrides. */
export function parseCurvePreset(query: string | Pick<URLSearchParams, "getAll">) {
  const params = typeof query === "string" ? new URLSearchParams(query) : query;
  const ids = params.getAll("preset");
  return ids.length === 1 && ids[0] === articleCurvePreset.id ? articleCurvePreset : null;
}

/** Cross-section by maturity, not a time series. Read with pandas.read_csv(..., comment="#"). */
export function curveCsv({ metadata, spreadBps, curve }: CurveResult): string {
  return [
    metadataComment(metadata),
    `# 10Y−2Y (bp) = ${spreadBps}`,
    "tau,yield,forward",
    ...curve.map(point => [point.tau, point.yield, point.forward].join(",")),
  ].join("\r\n");
}

export function curveReproductionCode({ metadata, curve }: CurveResult): string {
  const payload = { metadata, maturities: curve.map(point => point.tau) };
  const coefficients = metadata.kind === "policy"
    ? `neutral = params["neutralRealRate"] + params["inflationExpectation"]
target = (neutral + params["inflationWeight"] * (params["inflationExpectation"] - params["targetInflation"])
          + params["outputWeight"] * params["outputGap"])
b0 = neutral + params["termPremium"]
b1 = params["policyRate"] - b0
b2 = params["curvatureWeight"] * (params["policyRate"] - target)`
    : `b0, b1, b2 = (params[key] for key in ("beta0", "beta1", "beta2"))`;
  return `import json
import math

inputs = json.loads(${JSON.stringify(JSON.stringify(payload))})
metadata = inputs["metadata"]
params = metadata["parameters"]
scale = params["lambda"]
${coefficients}

def point(tau):
    x = tau / scale
    decay = math.exp(-x)
    loading = -math.expm1(-x) / x if x else 1.0
    spot = b0 + b1 * loading + b2 * (loading - decay)
    forward = b0 + b1 * decay + b2 * (x * decay if math.isfinite(x) else 0.0)
    return {"tau": tau, "yield": spot, "forward": forward}

spread_bps = (point(10)["yield"] - point(2)["yield"]) * 10000
result = dict(metadata=metadata, curve=[point(tau) for tau in inputs["maturities"]],
              spreadBps=spread_bps)
print(json.dumps(result, ensure_ascii=False, allow_nan=False))`;
}
