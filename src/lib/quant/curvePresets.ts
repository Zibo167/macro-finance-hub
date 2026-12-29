import { metadataComment } from "./metadata";
import {
  calculateScenarioCurve, nelsonSiegelBenchmark, policyPresets, simulateCentralBankPolicy, steadyPolicy,
  type CentralBankPolicyResult, type CurveResult,
} from "./monetary";

// Fixed coefficients from table 1. The policy sliders have no role in this calculation.
export const articleCurvePreset = Object.freeze({
  id: "article-table-1" as const,
  ...calculateScenarioCurve(nelsonSiegelBenchmark, {
    kind: "article",
    label: "文章模型 · 零息即期 · 固定参数",
    source: "/knowledge/monetary/interest-rates-and-yield-curve/ 表 1",
    assumptions: "教学模型。固定四个参数，直接计算连续复利零息曲线与瞬时远期利率，无历史观测日期。",
  }),
});
// Slider range and grid are in display units. Pct keys carry percentages, Tn carries 万亿元.
export const policyControls = [
  ["demandReserveRatio", "存款准备金率", 1, 20, 0.5, "demandReserveRatioPct"],
  ["policyRate", "央行政策利率", -1, 10, 0.05, "policyRatePct"],
  ["inflationExpectation", "通胀预期", -2, 10, 0.1, "inflationExpectationPct"],
  ["outputGap", "产出缺口", -6, 6, 0.1, "outputGapPct"],
  ["currencyRatio", "现金漏损率", 0, 40, 0.5, "currencyRatioPct"],
  ["excessReserveRatio", "超额准备金率", 0, 6, 0.1, "excessReserveRatioPct"],
  ["monetaryBase", "基础货币", 10, 80, 1, "monetaryBaseTn"],
] as const;

export type CurvePresetId = typeof articleCurvePreset.id | (typeof policyPresets)[number][2];
export type CurveSelection = { preset: CurvePresetId } | { preset: null; input: typeof steadyPolicy };
export type CurveState = CurveSelection & {
  input: typeof steadyPolicy;
  activeCurve: CurveResult;
  policyResult: CentralBankPolicyResult;
  query: string;
  status: "default" | "resolved" | "fallback";
  guidance: string | null;
};
type CurveQuery = string | Pick<URLSearchParams, "getAll">;

export function sliderScale(key: keyof typeof steadyPolicy) {
  return key === "monetaryBase" ? 1 : 100;
}

const defaultPolicy = policyPresets.find(([, , id]) => id === "hike")!;

function presetState(id: string, status: CurveState["status"] = "resolved"): CurveState {
  const policy = policyPresets.find(([, , preset]) => preset === id);
  const article = id === articleCurvePreset.id;
  if (!policy && !article) status = "fallback";
  const [, input, policyId] = policy ?? defaultPolicy;
  const preset = article ? articleCurvePreset.id : policyId;
  const policyResult = simulateCentralBankPolicy(input);
  return {
    preset, input, policyResult, activeCurve: article ? articleCurvePreset : policyResult,
    query: `?preset=${preset}`, status,
    guidance: status === "fallback"
      ? `链接中的预设或参数无效，已恢复「${defaultPolicy[0]}」。请检查参数范围、单位和步长。` : null,
  };
}

/** Construct a fresh allowlisted object before both simulation and URL encoding. */
export function resolveCurveState(selection: CurveSelection): CurveState {
  if (selection.preset !== null) return presetState(selection.preset);
  const input = { ...steadyPolicy };
  const params = new URLSearchParams();
  for (const [key, , min, max, step, name] of policyControls) {
    const value = selection.input[key];
    const scaled = value * sliderScale(key);
    const onGrid = Number((min + Math.round((scaled - min) / step) * step).toFixed(2));
    if (!Number.isFinite(value) || onGrid < min || onGrid > max || Math.abs(scaled - onGrid) > 1e-10) {
      return presetState(defaultPolicy[2], "fallback");
    }
    input[key] = Number((onGrid / sliderScale(key)).toFixed(4));
    params.set(name, String(onGrid));
  }
  const policyResult = simulateCentralBankPolicy(input);
  // A hand-adjusted scenario stays custom even if it coincides with a named calibration.
  policyResult.metadata.label = "政策情景 · 零息即期 · 自定义";
  return {
    preset: null, input, policyResult, activeCurve: policyResult, query: `?${params}`,
    status: "resolved", guidance: null,
  };
}

/** A custom link must specify all seven controls, with no competing preset or implicit defaults. */
export function parseCurveState(query: CurveQuery): CurveState {
  const params = typeof query === "string" ? new URLSearchParams(query) : query;
  const ids = params.getAll("preset");
  const custom = policyControls.some(([, , , , , name]) => params.getAll(name).length > 0);
  if (policyControls.some(([key]) => params.getAll(key).length > 0)) return presetState(defaultPolicy[2], "fallback");
  if (!custom && ids.length === 1) return presetState(ids[0]);
  if (ids.length) return presetState(defaultPolicy[2], "fallback");
  if (!custom) return presetState(defaultPolicy[2], "default");
  const input = { ...steadyPolicy };
  for (const [key, , , , , name] of policyControls) {
    const values = params.getAll(name);
    if (values.length !== 1 || !/^-?\d{1,2}(?:\.\d{1,2})?$/.test(values[0])) {
      return presetState(defaultPolicy[2], "fallback");
    }
    input[key] = Number(values[0]) / sliderScale(key);
  }
  return resolveCurveState({ preset: null, input });
}

export function serializeCurveState(selection: CurveSelection) {
  return resolveCurveState(selection).query;
}

export const articleCurveHref = "/sandbox/" + serializeCurveState({ preset: articleCurvePreset.id });

/** Accept window.location.search or a read-only URLSearchParams. Ignore coefficient overrides. */
export function parseCurvePreset(query: CurveQuery) {
  return parseCurveState(query).preset === articleCurvePreset.id ? articleCurvePreset : null;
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
