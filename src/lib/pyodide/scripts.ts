import { samplePython } from "./sample";
import { selectionComment } from "./modelData";
import { verifySpreadPython } from "../quant/metadata";
import type { ModelRequest, Task } from "./types";

// The Worker supplies a JSON string as a global. CSV fields never become Python source.
const common = `import json
import math
import numpy as np
import pandas as pd

# Only deliberate statistical and data guards use this exception. Library errors
# and unexpected programming failures propagate to the Worker as runtime errors.
class StatisticalBlock(ValueError):
    def __init__(self, reason, code="statistical_precondition", headline=None,
                 guidance="请查看诊断，核对样本区间、变量和模型设定后重新运行。", evidence=None):
        super().__init__(reason)
        details = dict(raw=f"ValueError: {reason}")
        if evidence is not None:
            details["adfEvidence"] = evidence
        self.issue = dict(kind="statistical_block", code=code, headline=headline or reason,
                          guidance=guidance, diagnosticDetails=details,
                          suggestedAction="return_adf" if evidence is not None else "inspect_diagnostics")

${verifySpreadPython}

def clean(value):
    if isinstance(value, dict):
        return {key: clean(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(item) for item in value]
    if isinstance(value, np.ndarray):
        return clean(value.tolist())
    if isinstance(value, np.generic):
        return clean(value.item())
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value

def has_variation(series):
    # 容忍固定步长序列差分时的浮点舍入误差。
    scale = np.max(np.abs(series))
    return np.isfinite(scale) and np.ptp(series) > 32 * np.finfo(float).eps * scale

def model_metadata(options, result, selection):
    source = options.get("metadata")
    if source is None:
        return None
    task = result["task"]
    strategy = selection["strategy"]
    segmented = strategy == "segmented-diff"
    interval = None if segmented else selection["intervals"][0]
    params = dict(source["parameters"], task=task, strategy=strategy)
    if source.get("sourceKind") == "private" and "transform" in params:
        params["inputTransform"] = params["transform"]
    audit_info = selection.get("audit") or {}
    if audit_info.get("frequency"):
        params["effectiveFrequency"] = audit_info["frequency"]
    if audit_info.get("observationOrderUsed"):
        params["calendarMode"] = "observation_order_unverified"
    units = dict(source["units"])
    if segmented:
        transform = "各连续区间内单独作一阶差分，未拟合模型"
        if "%" in units.values():
            transform += "。百分数列的差分单位为百分点"
    elif task == "adf":
        transform = "原序列与一阶差分分别作 ADF 检验，按左尾临界值判定"
    elif task == "arima":
        params.update(p=options["p"], d=result["d"], q=options["q"], h=options["h"], requestedD=options["d"])
        transform = f"ARIMA 模型内差分 {result['d']} 次，预测还原至原序列单位"
    elif task == "coint_var":
        params.update(y=options["y"], x=options["x"], mode=result["mode"],
                      requestedMode=options["mode"], requestedLag=options["lag"])
        if result["lag"] is not None:
            params["lag"] = result["lag"]
        if result["varPaused"]:
            params["varGate"] = "paused"
        elif result["exploratory"]:
            params["varGate"] = "exploratory"
        transform = (
            "水平回归，自动 VAR 因单整阶数未定已暂停"
            if result["varPaused"]
            else "水平回归，VAR 输入为" + ("原序列" if result["mode"] == "level" else "一阶差分")
        )
    else:
        params.update(periodsPerYear=options["periodsPerYear"], transform=options["transform"])
        returns = options["transform"] == "pct_return"
        transform = "对数收益率 × 100" if returns else "一阶差分"
        unit = units.get(options["columns"][0], "")
        units["volatility"] = "%" if returns else ("个百分点" if unit == "%" else unit)
    if not segmented:
        evidence = result if task == "adf" else result.get("adfEvidence")
        if task == "coint_var":
            evidence = result["integrationEvidence"][options["y"]]
        if evidence:
            params.update(adfRegression=evidence["regression"], adfAutolag=evidence["autolag"])
            if evidence["lag"] is not None:
                params["adfLag"] = evidence["lag"]
    metadata = dict(source, sample=interval, parameters=params, units=units,
                    transformation=source["transformation"] + "。" + transform)
    if source.get("spread"):
        metadata["spread"] = dict(source["spread"], sample=interval)
    return metadata
`;

const adfCore = `
from statsmodels.tsa.stattools import adfuller

def critical_test(stat, p, critical):
    if not np.isfinite([stat, p, *critical.values()]).all() or not 0 <= p <= 1:
        raise StatisticalBlock("统计量、临界值或近似 p 值无效，请检查序列与滞后阶数。")
    # 左尾，比较未舍入值。近似 p 值只作对照。
    reject = bool(stat < critical["5%"])
    stars = "***" if stat < critical["1%"] else "**" if reject else "*" if stat < critical["10%"] else ""
    return dict(statistic=stat, pValue=p, criticalValues=critical, reject5pct=reject, stars=stars)

def adf_decision(stat, p, critical, form):
    result = critical_test(stat, p, critical)
    reject = result["reject5pct"]
    different = reject != bool(p < 0.05)
    explanation = None
    if different:
        verdict = "拒绝" if reject else "仍不能拒绝" if form == "一阶差分" else "不能拒绝"
        explanation = (f"临界结果。按 5% 临界值，{form}{verdict}单位根。请检查滞后阶数与趋势项。"
                       "近似 p 值与样本临界值的判断不同，以未舍入统计量是否严格小于临界值为准。")
    return dict(**result, isStationary5pct=reject, disagreement=different, explanation=explanation)

def integration(values, settings):
    regression = settings.get("regression", "c")
    rule = settings.get("autolag", "AIC")
    fixed = rule == "fixed"
    lag = settings.get("lag") if fixed else None
    maximum = (len(values) - 1) // 2 - 1 - {"c": 1, "ct": 2, "n": 0}[regression]
    if fixed and (type(lag) is not int or not 0 <= lag <= maximum):
        raise StatisticalBlock(f"当前样本与回归设定下，固定滞后请选 0 至 {maximum} 阶。")

    def test(series, form):
        if not has_variation(series):
            raise StatisticalBlock(f"{form}为常数，无法进行 ADF 检验。")
        stat, p, used, n, critical = adfuller(
            series, regression=regression, maxlag=lag, autolag=None if fixed else rule)[:5]
        return dict(**adf_decision(stat, p, critical, form), usedLag=used, nObs=n)

    level = test(values, "原序列")
    diff = test(np.diff(values), "一阶差分")
    order = "I(0)" if level["reject5pct"] else "I(1)" if diff["reject5pct"] else "undetermined"
    warning = ("原序列与一阶差分均未拒绝单位根，未检验二阶差分。请检查趋势项与结构变化。"
               if order == "undetermined" else None)
    return dict(regression=regression, autolag=rule, lag=lag, sampleSize=len(values),
                level=level, diff=diff, integrationOrder=order, warning=warning,
                orderLabel="单整阶数未定" if warning else order)
`;

const adf = `
from statsmodels.tsa.stattools import acf, pacf

def analyze(options, frame):
    validate_sample(frame, 27)
    values = frame.iloc[:, 0].to_numpy()
    current = integration(values, options)
    comparisons = [current]
    for regression, rule in [("c", "AIC"), ("c", "BIC"), ("ct", "AIC")]:
        if (regression, rule) != (current["regression"], current["autolag"]):
            comparisons.append(integration(values, dict(regression=regression, autolag=rule)))

    def diagnostic(test, series):
        return dict(**test, values=series,
                    acf=acf(series, nlags=12, adjusted=False, fft=True)[1:],
                    pacf=pacf(series, nlags=12, method="ywm")[1:],
                    bound=1.96 / np.sqrt(len(series)))

    result = dict(**current, task="adf", dates=frame.index.tolist(), comparisons=comparisons,
                  selectionNote="请依据经济机制与残差诊断选择设定，避免只挑显著结果。")
    result.update(level=diagnostic(current["level"], values),
                  diff=diagnostic(current["diff"], np.diff(values)))
    return result
`;

const arima = `
import warnings
from statsmodels.tsa.arima.model import ARIMA
from statsmodels.stats.diagnostic import acorr_ljungbox
from statsmodels.tools.sm_exceptions import ConvergenceWarning

def analyze(options, frame):
    validate_sample(frame, 27 if options["d"] == "auto" else 16)
    series = frame.iloc[:, 0].to_numpy()
    p, d, q, h = (options[key] for key in ("p", "d", "q", "h"))
    evidence = None
    if d == "auto":
        evidence = integration(series, options.get("adfSettings", {}))
        if evidence["integrationOrder"] == "undetermined":
            explanation = "".join(evidence[form]["explanation"] or "" for form in ("level", "diff"))
            raise StatisticalBlock(
                "单整阶数未定，不能自动选取 ARIMA 差分阶数。" + evidence["warning"] + explanation,
                code="undetermined_order", evidence=evidence,
                headline="暂时无法自动确定差分阶数，请检查趋势项和滞后设定。",
                guidance="返回 ADF 比较原序列与一阶差分的统计量和临界值，再依据经济机制与残差诊断选择设定。")
        d = 0 if evidence["level"]["reject5pct"] else 1
    if not (0 <= p <= 3 and 0 <= d <= 2 and 0 <= q <= 2 and 3 <= h <= 24):
        raise StatisticalBlock("请检查 ARIMA 阶数与预测期数。")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", ConvergenceWarning)
        warnings.filterwarnings("ignore", message="Non-.*starting.*parameters.*")
        fit = ARIMA(series, order=(p, d, q)).fit()
    forecast = fit.get_forecast(steps=h)
    lower, upper = np.asarray(forecast.conf_int(alpha=0.05)).T
    if not np.isfinite([lower, upper, forecast.predicted_mean]).all():
        raise StatisticalBlock("预测区间不可估计，请降低阶数或更换变量。")
    # 跳过差分模型的初始扩散期，检验自由度扣除 p + q。
    residuals = fit.resid[d:]
    fitted = fit.fittedvalues.copy()
    fitted[:d] = np.nan
    lag = min(12, max(p + q + 1, len(residuals) // 5))
    lb = acorr_ljungbox(residuals, lags=[lag], model_df=p + q, return_df=True).iloc[0]
    if not np.isfinite(lb.lb_pvalue):
        raise StatisticalBlock("残差变化不足，无法进行 Ljung–Box 检验。")
    parameters = [dict(name=name, coef=coef, stdErr=se, z=z, pValue=prob)
                  for name, coef, se, z, prob in zip(
                      fit.param_names, fit.params, fit.bse, fit.zvalues, fit.pvalues)]
    return dict(task="arima", d=d, adfEvidence=evidence, dates=frame.index.tolist(), parameters=parameters,
                converged=fit.mle_retvals["converged"], logLikelihood=fit.llf,
                aic=fit.aic, bic=fit.bic, rmse=np.sqrt(np.mean(residuals ** 2)),
                mae=np.mean(np.abs(residuals)),
                ljungBox=dict(lag=lag, statistic=lb.lb_stat, pValue=lb.lb_pvalue),
                observed=series, fitted=fitted, forecast=forecast.predicted_mean,
                lower=lower, upper=upper)
`;

const garch = `
from scipy.optimize import minimize
from scipy.signal import lfilter
from scipy.stats import norm
from statsmodels.tools.numdiff import approx_hess3

def analyze(options, frame):
    validate_sample(frame, 20)
    series = frame.iloc[:, 0].to_numpy()
    if options["transform"] == "pct_return":
        if series.min() <= 0:
            raise StatisticalBlock("对数收益要求全部观测值大于零，请改用一阶差分。")
        returns = 100 * np.diff(np.log(series))
    else:
        returns = np.diff(series)
    n = len(returns)
    center = returns.mean()
    initial = np.var(returns, ddof=0)
    if not has_variation(returns) or not np.isfinite(initial) or initial <= 0:
        raise StatisticalBlock("变换后的序列没有有效波动，无法估计 GARCH。")
    scale = np.sqrt(initial)
    cap = 0.99899999
    # 标准化均值和方差参数，按剩余持续性份额参数化 β，严格满足约束。
    floor = 1.000001e-8 / initial
    bounds = [(None, None), (floor, None), (0, cap), (0, 1)]

    def unpack(z):
        m, w, alpha, share = z
        return center + scale * m, initial * w, alpha, (cap - alpha) * share

    def variance(z):
        mu, omega, alpha, beta = unpack(z)
        # σ²[0] 为收益样本方差；其后 σ²[t] = ω + α ε²[t-1] + β σ²[t-1]。
        base = np.r_[initial, omega + alpha * (returns[:-1] - mu) ** 2]
        return lfilter([1.0], [1.0, -beta], base)

    def nll(z):
        mu = unpack(z)[0]
        v = variance(z)
        return 0.5 * np.sum(np.log(2 * np.pi * v) + (returns - mu) ** 2 / v)

    fits = []
    for a, b in [(0.05, 0.91), (0.20, 0.65), (0.35, 0.25), (0.02, 0.08)]:
        start = [0.0, max(1 - a - b, floor), a, b / (cap - a)]
        fit = minimize(nll, start, method="L-BFGS-B", bounds=bounds,
                       options={"ftol": 1e-12, "maxiter": 400, "maxls": 40})
        if np.isfinite(fit.fun):
            fits.append(fit)
    if not fits:
        raise StatisticalBlock("无法得到有限似然值，请检查收益序列。")
    best = min(fits, key=lambda fit: (not fit.success, fit.fun))
    z = best.x
    mu, omega, alpha, beta = unpack(z)
    persistence = alpha + beta
    volatility = np.sqrt(variance(z))
    long_run = np.sqrt(omega / (1 - persistence))

    # 数值 Hessian 只扰动非边界参数，借助 Delta 法还原原始量纲。
    distance = np.array([np.inf, z[1] - floor, min(alpha, cap - alpha), min(z[3], 1 - z[3])])
    free = distance > 1e-7
    free[3] &= cap - alpha > 1e-7
    def restricted(u):
        point = z.copy()
        point[free] = u
        return nll(point)

    epsilon = np.minimum(1e-4 * np.maximum(1, np.abs(z)), distance / 3)[free]
    hessian = approx_hess3(z[free], restricted, epsilon=epsilon)
    jacobian = np.diag([scale, initial, 1.0, cap - alpha])
    jacobian[3, 2] = -z[3]
    try:
        root = np.linalg.cholesky(hessian)
        se = np.linalg.norm(np.linalg.solve(root, jacobian[:, free].T), axis=0)
    except np.linalg.LinAlgError:
        se = np.full(4, np.nan)
    parameters = []
    for name, coef, error in zip(["mu", "omega", "alpha", "beta"], unpack(z), se):
        error = error if error > 0 else None
        t = coef / error if error else None
        prob = 2 * norm.sf(abs(t)) if t is not None else None
        parameters.append(dict(name=name, coef=coef, stdErr=error, t=t, pValue=prob))
    return dict(task="garch", dates=frame.index[1:].tolist(), parameters=parameters,
                converged=best.success, persistence=persistence,
                halfLife=np.log(0.5) / np.log(persistence) if persistence > 0 else 0,
                unconditionalVolatility=long_run,
                annualizedVolatility=long_run * np.sqrt(options["periodsPerYear"]),
                logLikelihood=-best.fun, aic=2 * best.fun + 8,
                bic=2 * best.fun + 4 * np.log(n), returns=returns,
                volatility=volatility, standardizedResiduals=(returns - mu) / volatility)
`;

const cointVar = `
import statsmodels.api as sm
from statsmodels.tsa.stattools import coint
from statsmodels.tsa.api import VAR

def analyze(options, frame):
    validate_sample(frame, 27, multivariate=True)
    names = options["columns"]
    pair = [options["y"], options["x"]]
    if pair[0] == pair[1] or not set(pair).issubset(names):
        raise StatisticalBlock("协整回归的 Y 和 X 必须为所选列中的不同变量。")
    evidence = {key: integration(frame[key].to_numpy(), options.get("adfSettings", {})) for key in names}
    eligible = all(evidence[key]["integrationOrder"] == "I(1)" for key in pair)
    warning = None if eligible else (
        "标准 Engle–Granger 协整检验前提未满足。所选两列未同时判为 I(1)，"
        "仅报告水平回归描述，不推断长期均衡关系。")
    y, x = (frame[key].to_numpy() for key in pair)
    ols = sm.OLS(y, sm.add_constant(x)).fit()
    if ols.rsquared >= 1 - 100 * np.sqrt(np.finfo(float).eps):
        raise StatisticalBlock("两个变量接近完全共线，请更换协整对。")
    eg = dict(statistic=None, intercept=ols.params[0], slope=ols.params[1],
              rSquared=ols.rsquared, residuals=ols.resid)
    if eligible:
        stat, prob, critical = coint(y, x)
        eg.update(critical_test(stat, prob, dict(zip(["1%", "5%", "10%"], critical))))

    data = frame.to_numpy()
    mode = options["mode"]
    if mode == "auto":
        mode = "level" if all(e["level"]["reject5pct"] for e in evidence.values()) else "diff"
    if mode not in ("level", "diff"):
        raise StatisticalBlock("请选择有效的 VAR 输入变换。")
    if mode == "diff":
        data = np.diff(data, axis=0)
    uncertain = [key for key in names if evidence[key]["integrationOrder"] == "undetermined"]
    order_set = {evidence[key]["integrationOrder"] for key in names}
    auto_gate = (
        "pause" if options["mode"] == "auto" and uncertain
        else "review_transform" if options["mode"] == "auto" and len(order_set) > 1
        else "continue_diagnostics"
    )
    exploratory = bool(options.get("exploratory"))
    dates = frame.index.tolist()
    transformation = dict(requested=options["mode"], mode=mode, shockOrder=names,
        strategy=options.get("gapStrategy", "continuous"),
        interval=dict(start=dates[0], end=dates[-1], count=len(frame)),
        inputInterval=dict(start=dates[int(mode == "diff")], end=dates[-1], count=len(data)),
        interpretation="Cholesky 正交冲击依赖变量排序，不能直接推断因果关系。",
        warning=("、".join(uncertain) + " 单整阶数未定，请检查趋势项与结构变化，谨慎解释 VAR。")
                if uncertain else (
                "所选变量包含 I(0) 与 I(1) 混合阶数，请复核各列变换，避免盲目一律差分。"
                if auto_gate == "review_transform" else None))
    base_out = dict(task="coint_var", dates=dates, columns=options["columns"],
                    pearson=frame.corr(method="pearson").to_numpy(),
                    spearman=frame.corr(method="spearman").to_numpy(), coint=eg,
                    integrationEvidence=evidence, cointegrationPrerequisiteMet=eligible,
                    cointegrationWarning=warning, varTransform=transformation,
                    autoGate=auto_gate, uncertainVariables=uncertain, exploratory=exploratory, mode=mode)
    if auto_gate == "pause" and not exploratory:
        return dict(**base_out, varPaused=True, lag=None, stable=None, irf=None)
    if not all(has_variation(col) for col in data.T):
        raise StatisticalBlock("VAR 输入含常数序列，请更换变量或变换方式。")
    lag = options["lag"]
    try:
        model = VAR(data)
        if lag == "auto":
            # 同一起始样本比较 1 至 4 阶，跳过仅含截距的零阶模型。
            scores = model.select_order(maxlags=4).ics["aic"]
            lag = int(np.argmin(scores[1:]) + 1)
        fit = model.fit(lag)
        response = fit.irf(12)
        paths = response.orth_irfs
        stderr = response.stderr(orth=True)
    except np.linalg.LinAlgError as exc:
        raise StatisticalBlock("VAR 矩阵奇异，请减少变量、降低阶数或扩大样本。") from exc
    if not np.isfinite([paths, stderr]).all():
        raise StatisticalBlock("无法估计脉冲响应区间，请降低 VAR 阶数或扩大样本。")
    irf = dict(orth_irfs=paths, stderr=stderr,
               lower=paths - 1.96 * stderr, upper=paths + 1.96 * stderr)
    return dict(**base_out, varPaused=False, lag=lag, stable=fit.is_stable(), irf=irf)
`;

function program(task: Task, model: string) {
  return `${common}${samplePython}${task === "garch" ? "" : adfCore}${model}
options = json.loads(payload_json)
try:
    try:
        verify_spread(options)
    except ValueError as exc:
        raise StatisticalBlock(str(exc), code="invalid_spread") from exc
    reason = (options.get("metadata") or {}).get("modelBlock")
    if reason:
        raise StatisticalBlock(reason, code="insufficient_sample")
    frame, selection = prepare_sample(options)
    if frame is None:
        result = dict(task="${task}", kind="segmented-diff")
    else:
        result = analyze(options, frame)
        result["kind"] = "model"
except StatisticalBlock as block:
    result = dict(task="${task}", **block.issue)
else:
    result["sample"] = selection
    result["sourceMetadata"] = options.get("metadata")
    result["metadata"] = model_metadata(options, result, selection)
json.dumps(clean(result), allow_nan=False, ensure_ascii=False)`;
}

export const pythonScripts: Record<Task, string> = {
  adf: program("adf", adf),
  arima: program("arima", arima),
  garch: program("garch", garch),
  coint_var: program("coint_var", cointVar),
};

export function reproductionCode({ task, payload }: ModelRequest): string {
  // JSON escaping twice keeps quotes, newlines and backslashes literal in Python.
  const { dates, values, ...settings } = payload;
  const encoded = JSON.stringify(JSON.stringify({ ...settings, dates, values }));
  return `# Pyodide 0.27.5 · statsmodels 0.14.4 · SciPy 1.14.1
${selectionComment(payload)}
payload_json = ${encoded}
${pythonScripts[task]}
print(json.dumps(clean(result), ensure_ascii=False, allow_nan=False, indent=2))`;
}
