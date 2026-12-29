/** Deterministic references for the corresponding Pyodide estimators. */
import type { CriticalValues, IntegrationOrder, TestResult } from "../pyodide/types";

// TypeScript reference for the Worker. The UI consumes its returned verdicts directly.
export function decideAdf(statistic: number, criticalValues: CriticalValues, pValue: number) {
  if (![statistic, pValue, ...Object.values(criticalValues)].every(Number.isFinite) || pValue < 0 || pValue > 1) {
    throw new RangeError("无效的 ADF 统计量、临界值或近似 p 值。");
  }
  const reject5pct = statistic < criticalValues["5%"];
  const stars: TestResult["stars"] = statistic < criticalValues["1%"] ? "***"
    : reject5pct ? "**" : statistic < criticalValues["10%"] ? "*" : "";
  return { statistic, criticalValues, pValue, reject5pct, isStationary5pct: reject5pct, stars,
    disagreement: reject5pct !== (pValue < 0.05) };
}

export function integrationOrder(level: { reject5pct: boolean }, diff: { reject5pct: boolean }): IntegrationOrder {
  return level.reject5pct ? "I(0)" : diff.reject5pct ? "I(1)" : "undetermined";
}

type Series = readonly number[];

function checkSeries(values: Series) {
  if (values.length < 2 || !values.every(Number.isFinite)) {
    throw new RangeError("序列需要至少两个有限数值");
  }
}

function checkOrder(order: number, upper: number, lower = 0) {
  if (!Number.isInteger(order) || order < lower || order > upper) {
    throw new RangeError("阶数超出样本允许范围");
  }
}

function dot(x: Series, y: Series) {
  return x.reduce((sum, value, i) => sum + value * y[i], 0);
}

function demean(values: Series) {
  checkSeries(values);
  const mean = values.reduce((sum, x) => sum + x, 0) / values.length;
  const centered = values.map(x => x - mean);
  if (values.every(x => x === values[0]) || !(dot(centered, centered) > 0)) {
    throw new RangeError("常数序列无法估计");
  }
  return centered;
}

/** statsmodels acf(adjusted=False), including lag zero. */
export function computeAcf(series: Series, maxLag: number): number[] {
  checkOrder(maxLag, series.length - 1);
  const x = demean(series);
  const sumSquares = dot(x, x);
  const correlations = [1];
  for (let lag = 1; lag <= maxLag; lag++) {
    let sum = 0;
    for (let t = lag; t < x.length; t++) sum += x[t] * x[t - lag];
    correlations.push(sum / sumSquares);
  }
  return correlations;
}

/** Levinson–Durbin recursion, matching pacf(method="ywm") including lag zero. */
export function computePacf(series: Series, maxLag: number): number[] {
  const rho = computeAcf(series, maxLag);
  const partial = [1];
  let coefficients: number[] = [];
  let variance = 1;
  for (let k = 1; k <= maxLag; k++) {
    const prediction = coefficients.reduce((sum, a, j) => sum + a * rho[k - 1 - j], 0);
    const reflection = (rho[k] - prediction) / variance;
    coefficients = coefficients.map((a, j) => a - reflection * coefficients[k - 2 - j]);
    coefficients.push(reflection);
    variance *= 1 - reflection ** 2;
    partial.push(reflection);
  }
  return partial;
}

// Factor the design once per sample. Reorthogonalizing the columns avoids
// squaring the condition number as in the normal equations.
function factorDesign(columns: number[][]) {
  const n = columns[0].length;
  const k = columns.length;
  const df = n - k;
  if (df <= 0) throw new RangeError("回归残差自由度不足");
  const q: number[][] = [];
  const r = columns.map(() => Array<number>(k).fill(0));
  for (let j = 0; j < k; j++) {
    const v = columns[j].slice();
    const norm = Math.sqrt(dot(v, v));
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < j; i++) {
        const projection = dot(q[i], v);
        r[i][j] += projection;
        for (let t = 0; t < n; t++) v[t] -= projection * q[i][t];
      }
    }
    r[j][j] = Math.sqrt(dot(v, v));
    if (!(r[j][j] > Number.EPSILON * n * norm)) throw new RangeError("回归矩阵不满秩");
    q.push(v.map(value => value / r[j][j]));
  }

  function fit(y: Series) {
    const coefficients = q.map(column => dot(column, y));
    for (let i = k - 1; i >= 0; i--) {
      for (let j = i + 1; j < k; j++) coefficients[i] -= r[i][j] * coefficients[j];
      coefficients[i] /= r[i][i];
    }
    const residuals = y.map((value, t) =>
      coefficients.reduce((error, b, j) => error - b * columns[j][t], value));
    return { coefficients, residuals };
  }

  return { fit, df, lastNorm: r[k - 1][k - 1] };
}

/** t statistic of y[t-1] in a fixed-lag augmented Dickey–Fuller regression. */
export function computeDickeyFullerStat(
  series: Series, lag: number, trend: "n" | "c" | "ct",
): number {
  checkSeries(series);
  const deterministicTerms = { n: 0, c: 1, ct: 2 }[trend];
  checkOrder(lag, Math.floor(series.length / 2) - 1 - deterministicTerms);
  const changes = series.slice(1).map((x, i) => x - series[i]);
  const y = changes.slice(lag);
  const columns: number[][] = [];
  if (trend !== "n") columns.push(y.map(() => 1));
  if (trend === "ct") columns.push(y.map((_, i) => i + 1));
  for (let j = 1; j <= lag; j++) columns.push(changes.slice(lag - j, -j));
  // Ordering the level last gives Var(b_level) = s² / R[k,k]².
  columns.push(series.slice(lag, -1));
  const design = factorDesign(columns);
  const { coefficients, residuals } = design.fit(y);
  const rss = dot(residuals, residuals);
  if (!(rss > Number.EPSILON ** 2 * y.length ** 2 * dot(y, y))) {
    throw new RangeError("残差方差为零，无法计算 ADF 统计量");
  }
  return coefficients[columns.length - 1] * design.lastNorm / Math.sqrt(rss / design.df);
}

/** Closed-form benchmark for driftless ARIMA(0,1,0) with Gaussian innovations. */
export function forecastArima010(series: Series, horizons: number) {
  checkSeries(series);
  checkOrder(horizons, 24, 3);
  const innovations = series.slice(1).map((x, i) => x - series[i]);
  const variance = dot(innovations, innovations) / innovations.length;
  const forecast = Array<number>(horizons).fill(series[series.length - 1]);
  const widths = forecast.map((_, i) => 1.959963984540054 * Math.sqrt((i + 1) * variance));
  return {
    variance,
    forecast,
    lower: forecast.map((x, i) => x - widths[i]),
    upper: forecast.map((x, i) => x + widths[i]),
  };
}

export interface Garch11Parameters {
  mu: number;
  omega: number;
  alpha: number;
  beta: number;
}

export function evaluateGarch11Likelihood(
  returns: Series, { mu, omega, alpha, beta }: Garch11Parameters,
) {
  const persistence = alpha + beta;
  if (![mu, omega, alpha, beta].every(Number.isFinite)
    || omega <= 1e-8 || alpha < 0 || beta < 0 || persistence >= 0.999) {
    throw new RangeError("GARCH 参数不满足正定性或平稳性约束");
  }
  const centered = demean(returns);
  // np.var(returns, ddof=0) initializes the recursion independently of mu.
  let variance = dot(centered, centered) / returns.length;
  let logLikelihood = 0;
  const variances = [];
  for (const value of returns) {
    variances.push(variance);
    const squared = (value - mu) ** 2;
    logLikelihood -= 0.5 * (Math.log(2 * Math.PI * variance) + squared / variance);
    variance = omega + alpha * squared + beta * variance;
  }
  return {
    variances, logLikelihood, persistence,
    halfLife: persistence === 0 ? 0 : Math.log(0.5) / Math.log(persistence),
    unconditionalVolatility: Math.sqrt(omega / (1 - persistence)),
  };
}

export function computeEngleGrangerOls(y: Series, x: Series) {
  if (x.length !== y.length) throw new RangeError("协整序列长度必须一致");
  const centered = demean(y);
  checkSeries(x);
  const design = factorDesign([x.map(() => 1), x.slice()]);
  const { coefficients: [intercept, slope], residuals } = design.fit(y);
  const rSquared = 1 - dot(residuals, residuals) / dot(centered, centered);
  return { intercept, slope, rSquared, residuals };
}

function cholesky(matrix: number[][]) {
  const lower = matrix.map(row => row.map(() => 0));
  for (let i = 0; i < matrix.length; i++) {
    for (let j = 0; j <= i; j++) {
      const value = matrix[i][j] - dot(lower[i], lower[j]);
      if (i === j && !(value > Number.EPSILON * matrix.length * matrix[i][i])) {
        throw new RangeError("残差协方差矩阵非正定");
      }
      lower[i][j] = i === j ? Math.sqrt(value) : value / lower[j][j];
    }
  }
  return lower;
}

/** Input rows are observations. orthIrfs[h][response][shock] includes h = 0. */
export function computeVar1OrthogonalIrf(seriesMatrix: readonly Series[], horizons: number) {
  checkOrder(horizons, Number.MAX_SAFE_INTEGER);
  const k = seriesMatrix[0]?.length ?? 0;
  if (k < 2 || k > 4 || seriesMatrix.some(row => row.length !== k)) {
    throw new RangeError("VAR 需要 2 至 4 列等长序列");
  }
  const columns = seriesMatrix[0].map((_, j) => seriesMatrix.map(row => row[j]));
  columns.forEach(checkSeries);
  const design = factorDesign([
    columns[0].slice(1).map(() => 1), ...columns.map(column => column.slice(0, -1)),
  ]);
  if (design.df < k) throw new RangeError("残差自由度不足以识别正交冲击");
  const fits = columns.map(column => design.fit(column.slice(1)));
  const a1 = fits.map(fit => fit.coefficients.slice(1));
  const sigma = fits.map(a => fits.map(b => dot(a.residuals, b.residuals) / design.df));
  const p = cholesky(sigma);
  const orthIrfs = [p];
  for (let h = 1; h <= horizons; h++) {
    const previous = orthIrfs[h - 1];
    orthIrfs.push(a1.map(row => row.map((_, j) =>
      row.reduce((sum, a, i) => sum + a * previous[i][j], 0))));
  }
  return { a1, sigma, p, orthIrfs };
}
