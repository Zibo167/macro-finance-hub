import { describe, expect, it } from "vitest";
import {
  computeAcf,
  computeDickeyFullerStat,
  computeEngleGrangerOls,
  computePacf,
  computeVar1OrthogonalIrf,
  evaluateGarch11Likelihood,
  forecastArima010,
} from "@/lib/quant/econometrics";

function close(actual: number, expected: number) {
  expect(Math.abs(actual - expected)).toBeLessThan(1e-9);
}

function checkVector(actual: number[], expected: number[]) {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((x, i) => close(actual[i], x));
}

function checkMatrix(actual: number[][], expected: number[][]) {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((row, i) => checkVector(actual[i], row));
}

describe("ACF 与 Levinson–Durbin PACF", () => {
  it("等差序列按全样本方差归一化", () => {
    const x = [1, 2, 3, 4, 5];
    checkVector(computeAcf(x, 4), [1, 2 / 5, -1 / 10, -2 / 5, -2 / 5]);
    checkVector(computePacf(x, 3), [1, 2 / 5, -13 / 42, -94 / 319]);
  });

  it("交替序列的 Yule–Walker 闭式解匹配全部 12 阶", () => {
    const n = 28;
    const x = Array.from({ length: n }, (_, i) => 10 + 3 * (-1) ** i);
    const acf = computeAcf(x, 12);
    const pacf = computePacf(x, 12);
    close(pacf[1], -(n - 1) / n);
    for (let h = 1; h <= 12; h++) {
      close(acf[h], (-1) ** h * (n - h) / n);
      if (h > 1) close(pacf[h], (-1) ** (h + 1) / (2 * n - h + 1));
    }
  });

  it("拒绝非法阶数、非有限值和零方差", () => {
    for (const f of [computeAcf, computePacf]) {
      expect(() => f([1, 2, 3], 3)).toThrow(RangeError);
      expect(() => f([1, 2, 3], 0.5)).toThrow(RangeError);
      expect(() => f([1, 2, NaN], 1)).toThrow(RangeError);
      expect(() => f([1, 1, 1], 1)).toThrow(RangeError);
    }
  });
});

describe("固定滞后 ADF 统计量", () => {
  const sample = [2, 4, 1, 0, 2, 3, 1, 4, 2, 5, 1, 2];
  // Exact nested-regression F ratios: df × (RSS_restricted / RSS_full − 1).
  // The lagged level coefficient is negative in each regression.
  it.each([
    ["n", 0, 310 / 131],
    ["c", 0, 3069 / 191],
    ["ct", 0, 11444689 / 765110],
    ["n", 1, 63001 / 52887],
    ["c", 1, 2436721 / 510777],
    ["ct", 1, 216153125 / 28729028],
    ["n", 2, 113188321 / 388407040],
    ["c", 2, 528289205 / 176818383],
    ["ct", 2, 34455225032 / 4961508957],
  ] as const)("设定 %s，滞后 %i 阶", (trend, lag, f) => {
    close(computeDickeyFullerStat(sample, lag, trend), -Math.sqrt(f));
  });

  it("拒绝过高阶数、共线回归和零残差", () => {
    expect(() => computeDickeyFullerStat(sample, 4, "ct")).toThrow(RangeError);
    expect(() => computeDickeyFullerStat([1, 2, 3, 4, 5, 6], 0, "ct")).toThrow(RangeError);
    expect(() => computeDickeyFullerStat([1, 2, 4, 8, 16], 0, "n")).toThrow(RangeError);
  });
});

describe("无漂移 ARIMA(0,1,0)", () => {
  it("预测均值为末值，误差方差随期数线性增长", () => {
    // Innovations [1, −2, 1, 2] have uncentered second moment 5/2.
    const result = forecastArima010([10, 11, 9, 10, 12], 24);
    close(result.variance, 2.5);
    checkVector(result.forecast, Array(24).fill(12));
    close(result.lower[0], 8.90102483847719);
    close(result.upper[0], 15.09897516152281);
    close(result.upper[23] - 12, Math.sqrt(24) * (12 - result.lower[0]));
  });

  it("预测步数只接受 3 至 24 之间的整数", () => {
    for (const steps of [2, 3.5, 25]) {
      expect(() => forecastArima010([10, 11, 9, 10, 12], steps)).toThrow(RangeError);
    }
  });
});

describe("高斯 GARCH(1,1) 条件似然", () => {
  const params = { mu: 0.5, omega: 0.25, alpha: 0.25, beta: 0.5 };
  const returns = [1, -1, 3, 1];
  it("按样本总体方差初始化，使用上期平方扰动递推", () => {
    const result = evaluateGarch11Likelihood(returns, params);
    checkVector(result.variances, [2, 21 / 16, 47 / 32, 163 / 64]);
    const logDet = Math.log(2 * 21 * 47 * 163 / (16 * 32 * 64));
    const quadratic = 1 / 8 + 36 / 21 + 200 / 47 + 16 / 163;
    close(result.logLikelihood, -2 * Math.log(2 * Math.PI) - 0.5 * (logDet + quadratic));
    close(result.persistence, 0.75);
    close(result.unconditionalVolatility, 1);
    close(result.halfLife, 2.409420839653209);
  });

  it("零持续性时半衰期为零，后续方差等于常数项", () => {
    const result = evaluateGarch11Likelihood(returns, { ...params, alpha: 0, beta: 0 });
    close(result.halfLife, 0);
    checkVector(result.variances, [2, 0.25, 0.25, 0.25]);
  });

  it.each([
    { omega: 1e-8 }, { beta: -0.1 }, { alpha: -0.1 },
    { alpha: 0.499 }, { beta: 0.8 }, { mu: Infinity },
  ])("拒绝非法或非平稳参数 %o", overrides => {
    expect(() => evaluateGarch11Likelihood(returns, { ...params, ...overrides })).toThrow(RangeError);
  });
});

describe("Engle–Granger 长期回归", () => {
  it("残差与常数项及解释变量正交，R² = 20/24", () => {
    const fit = computeEngleGrangerOls([4, 4, 6, 10], [0, 1, 2, 3]);
    close(fit.intercept, 3);
    close(fit.slope, 2);
    close(fit.rSquared, 5 / 6);
    checkVector(fit.residuals, [1, -1, -1, 1]);
  });

  it("拒绝未对齐和常数序列", () => {
    expect(() => computeEngleGrangerOls([1, 2, 3], [1, 2])).toThrow(RangeError);
    expect(() => computeEngleGrangerOls([1, 2, 3], [2, 2, 2])).toThrow(RangeError);
  });
});

describe("含截距 VAR(1) 正交脉冲响应", () => {
  it("按响应行、冲击列核对非对称 A₁、无偏 Σ、Cholesky P 及全部 13 个时点", () => {
    // Centered lag columns are orthogonal with squared norms 4. A₁² = (3/16) I.
    const sample = [[9, 19], [9, 20], [10, 21], [11, 20], [11, 19], [10, 21], [9, 19]];
    const fit = computeVar1OrthogonalIrf(sample, 12);
    checkMatrix(fit.a1, [[1 / 2, 1 / 4], [-1 / 4, -1 / 2]]);
    checkMatrix(fit.sigma, [[11 / 12, 1 / 3], [1 / 3, 11 / 12]]);
    const a = Math.sqrt(11 / 12);
    const b = 1 / (3 * a);
    const c = Math.sqrt(35 / 44);
    const p = [[a, 0], [b, c]];
    const ap = [[a / 2 + b / 4, c / 4], [-a / 4 - b / 2, -c / 2]];
    checkMatrix(fit.p, p);
    expect(fit.orthIrfs).toHaveLength(13);
    fit.orthIrfs.forEach((matrix, h) => {
      const scale = (3 / 16) ** Math.floor(h / 2);
      checkMatrix(matrix, (h % 2 === 0 ? p : ap).map(row => row.map(x => x * scale)));
    });
  });

  it("拒绝列数不一致、解释变量共线和冲击不可识别的样本", () => {
    expect(() => computeVar1OrthogonalIrf([[1, 2], [3]], 1)).toThrow(RangeError);
    const collinear = Array.from({ length: 9 }, (_, i) => [i, 2 * i]);
    expect(() => computeVar1OrthogonalIrf(collinear, 1)).toThrow(RangeError);
    const singular = [[0, 0], [1, 0], [0, 1], [1, 1], [2, 2]];
    expect(() => computeVar1OrthogonalIrf(singular, 1)).toThrow(RangeError);
  });

  it("两个方程的创新完全一致时不能分解协方差", () => {
    // x[t] − x[t−1] = y[t] + y[t−1] despite linearly independent lag columns.
    const sample = [[1, 0], [2, 1], [0, -3], [1, 4], [1, -4], [2, 5], [1, -6], [2, 7], [5, -4]];
    expect(() => computeVar1OrthogonalIrf(sample, 12)).toThrow(/非正定/);
  });
});
