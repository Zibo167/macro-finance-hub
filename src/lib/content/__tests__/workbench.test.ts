import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Script } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { init, use } from "echarts/core";
import type { EChartsOption } from "echarts";
import { SVGRenderer } from "echarts/renderers";
import { describe, expect, it, vi } from "vitest";
import WorkbenchPage from "@/app/workbench/page";
import { seriesOptions } from "@/components/charts/macroOptions";
import { ModelPanel } from "@/components/workbench/ModelPanel";
import { loadMacroDataset, macroDatasets } from "@/lib/quant/datasets";
import { PyodideClient } from "@/lib/pyodide/client";
import { pythonScripts, reproductionCode } from "@/lib/pyodide/scripts";
import type { ModelRequest, WorkerRequest, WorkerResponse } from "@/lib/pyodide/types";
import {
  adfSeriesOptions, arimaOptions, correlogramOptions, garchOptions,
  irfOptions, matrixOptions, residualOptions,
} from "@/components/charts/workbenchOptions";
import type { AdfResult, AdfTest, ArimaResult, CointVarResult, GarchResult } from "@/lib/pyodide/types";

use(SVGRenderer);

describe("工作台静态导出与 Python 接口", () => {
  it("初始页面直接显示内置样本、四个模型和待机引擎", async () => {
    const html = renderToStaticMarkup(await WorkbenchPage());
    for (const label of [...macroDatasets.map(meta => meta.name),
      "2015-01", "2025-12", "132", "运行模型", "预热引擎", "待机", "tabular-nums", "样本概览"]) {
      expect(html).toContain(label);
    }
    expect(html.match(/role="tab"/g)).toHaveLength(4);
    expect(html).not.toContain("cdn.jsdelivr.net");
  });

  it.each(macroDatasets)("$name 的工作台预览与多变量图使用实际样本", async meta => {
    const data = await loadMacroDataset(meta, path => readFile(join("public", path), "utf8"));
    const source = { data, meta, key: meta.id };
    const html = renderToStaticMarkup(createElement(ModelPanel, {
      source, busy: false, loading: false, run: vi.fn(),
    }));
    expect(html).toContain("建模前的样本时序图");
    expect(html).toContain(`${data.rows.length} 期`);
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
    const columns = meta.defaultSeries.map(key => meta.columns.find(c => c.key === key)!);
    const primary = columns[0];
    expect(html).toContain(data.rows.at(-1)!.values[primary.key]!.toFixed(primary.digits) + primary.unit);
    for (const group of [[primary], columns]) {
      const option = seriesOptions(group, data.rows, false);
      expect(option.series).toMatchObject(group.map(c => ({
        name: c.label, data: data.rows.map(row => row.values[c.key]),
      })));
      for (const width of [260, 960]) draw(option, width);
    }
  });

  it.each([
    ["adf", ["adfuller(", "acf(", "pacf(", "np.diff(", 'method="ywm"', "1.96 / np.sqrt"]],
    ["arima", ["statsmodels.tsa.arima.model", "ARIMA(", ".fit()", "get_forecast(", ".conf_int(", "acorr_ljungbox("]],
    ["garch", ["scipy.optimize", "minimize(", "L-BFGS-B", "approx_hess3(", "lfilter(", "np.var(", "np.log("]],
    ["coint_var", ["coint(", "sm.OLS(", "VAR(", "select_order(", ".irf(12)", ".orth_irfs", ".stderr(orth=True)"]],
  ] as const)("%s 包含所需计算入口及递归 JSON 清洗", (task, calls) => {
    const program = pythonScripts[task];
    for (const call of [...calls, "json.loads(payload_json)", "math.isfinite", "json.dumps(clean(result)", "allow_nan=False"]) {
      expect(program).toContain(call);
    }
    expect(program).not.toMatch(/^\s*(?:pass|\.\.\.|raise NotImplementedError)\s*$/m);
  });

  it("复现脚本对特殊列名和缺失值进行无损 JSON 转义", () => {
    const payload: Extract<ModelRequest, { task: "adf" }>["payload"] = {
      dates: ["2026"], columns: ['x"\\\n#'], values: [[null]], regression: "ct", autolag: "fixed", lag: 2,
    };
    const code = reproductionCode({ task: "adf", payload });
    const line = code.split("\n").find(row => row.startsWith("payload_json = "))!;
    expect(JSON.parse(JSON.parse(line.slice("payload_json = ".length)))).toEqual(payload);
    expect(code).toContain(pythonScripts.adf);
  });

  it("桥接层按需建线程，重置时撤销运行并忽略旧线程的迟到消息", async () => {
    class Thread {
      postMessage = vi.fn();
      terminate = vi.fn();
      onmessage?: (event: { data: WorkerResponse }) => void;
      constructor() { threads.push(this); }
    }
    const threads: Thread[] = [];
    const status = vi.fn(), error = vi.fn();
    const request: ModelRequest = {
      task: "garch", payload: { dates: [], columns: ["x"], values: [], periodsPerYear: 12, transform: "diff" },
    };
    vi.stubGlobal("Worker", Thread);
    const client = new PyodideClient(status, error);
    try {
      expect(threads).toHaveLength(0);
      client.initialize();
      const first = client.run(request);
      expect(threads).toHaveLength(1);
      expect(threads[0].postMessage.mock.calls.flat()).toEqual([
        { type: "init", scripts: pythonScripts }, { type: "run", requestId: 1, ...request },
      ]);
      await expect(client.run(request)).rejects.toThrow("请等待当前任务完成");
      client.reset();
      await expect(first).rejects.toMatchObject({ name: "AbortError" });
      expect(threads[0].terminate).toHaveBeenCalledOnce();
      const second = client.run(request);
      const failure = {
        type: "error", fatal: true, kind: "runtime_error", code: "engine_load", headline: "加载失败",
        guidance: "重新加载", diagnosticDetails: { raw: "网络断开" }, suggestedAction: "reset_engine",
      } as const;
      threads[0].onmessage!({ data: failure });
      expect(error).not.toHaveBeenCalled();
      const block = {
        type: "error", fatal: false, requestId: 2, kind: "statistical_block", code: "insufficient_sample",
        headline: "样本过短", guidance: "请扩大样本范围", diagnosticDetails: { raw: "少于 20 期" },
        suggestedAction: "inspect_diagnostics",
      } as const;
      threads[1].onmessage!({ data: block });
      await expect(second).rejects.toMatchObject({ message: "样本过短", issue: block });
      expect(threads[1].terminate).not.toHaveBeenCalled();
      const third = client.run(request);
      threads[1].onmessage!({ data: failure });
      await expect(third).rejects.toMatchObject({ kind: "runtime_error", issue: failure });
      expect(threads[1].terminate).toHaveBeenCalledOnce();
    } finally {
      client.reset();
      vi.unstubAllGlobals();
    }
  });

  it("Classic Worker 懒加载，回退后复用引擎、串行处理任务并释放每个命名空间", async () => {
    const worker = new Script(readFileSync("public/workers/pyodide-worker.js", "utf8"));
    const messages: WorkerResponse[] = [];
    const destroy = vi.fn();
    const clear = vi.fn();
    const loadPackage = vi.fn();
    const toPy = vi.fn(() => ({ clear, destroy }));
    const runPythonAsync = vi.fn(async (script: string) => {
      if (script === pythonScripts.arima) throw new Error("ValueError: 无效数据");
      if (script === pythonScripts.adf) return JSON.stringify({ task: "adf", value: null });
    });
    const loadPyodide = vi.fn(() => ({ loadPackage, runPythonAsync, toPy }));
    const importScripts = vi.fn((url: string) => {
      if (url.includes("jsdelivr")) throw new Error("主源不可用");
    });
    const self = {
      postMessage: (message: WorkerResponse) => messages.push(message),
      loadPyodide,
      onmessage: (_: { data: WorkerRequest }) => {},
    };
    worker.runInNewContext({ self, importScripts });
    expect(importScripts).not.toHaveBeenCalled();
    self.onmessage({ data: { type: "init", scripts: pythonScripts } });
    const data = { dates: ["2026"], columns: ["x"], values: [[null]] };
    self.onmessage({ data: { type: "run", requestId: 1, task: "arima", payload: { ...data, p: 1, d: 0, q: 0, h: 4 } } });
    self.onmessage({ data: { type: "run", requestId: 2, task: "adf",
      payload: { ...data, lag: 2, regression: "ct", autolag: "BIC" } } });
    await vi.waitFor(() => expect(destroy).toHaveBeenCalledTimes(2));
    expect(importScripts.mock.calls.flat()).toEqual([
      "https://cdn.jsdelivr.net/pyodide/v0.27.5/full/pyodide.js", "https://unpkg.com/pyodide@0.27.5/pyodide.js",
    ]);
    expect(loadPyodide).toHaveBeenCalledOnce();
    expect(loadPackage).toHaveBeenCalledWith(["numpy", "pandas", "scipy", "statsmodels"]);
    expect(clear).toHaveBeenCalledTimes(2);
    expect(messages.filter(m => m.type !== "status")).toEqual([
      {
        type: "error", requestId: 1, fatal: false, kind: "runtime_error", code: "execution",
        headline: "本地计算发生异常。", guidance: expect.stringContaining("重置引擎"), suggestedAction: "reset_engine",
        diagnosticDetails: { raw: "ValueError: 无效数据" },
      },
      { type: "result", requestId: 2, result: { task: "adf", value: null } },
    ]);
    const statuses = messages.filter(m => m.type === "status");
    expect(statuses.map(s => s.stage)).toEqual(expect.arrayContaining(["loading-runtime", "loading-packages", "running", "ready"]));
    expect(statuses.every(s => s.message && s.progress >= 0 && s.progress <= 100)).toBe(true);
    expect(statuses.at(-1)?.stage).toBe("ready");
  });
});

function draw(option: EChartsOption, width: number) {
  const chart = init(null, null, { renderer: "svg", ssr: true, width, height: 280 });
  try {
    chart.setOption({ ...option, animation: false });
    const svg = chart.renderToSVGString();
    expect(svg).not.toMatch(/NaN|Infinity|undefined/);
    expect(svg).toContain("<path");
    return svg;
  } finally {
    chart.dispose();
  }
}

function checkBand(option: EChartsOption, lower: number[], upper: number[], history = 0) {
  if (!Array.isArray(option.series)) throw new Error("缺少区间图层");
  const padding = Array(history).fill(null);
  // Stacking by sign would misplace the upper edge whenever the lower edge is negative.
  expect(option.series.slice(-2)).toMatchObject([
    { stack: "interval", data: [...padding, ...lower.map(v => expect.closeTo(v, 8))] },
    {
      stack: "interval", stackStrategy: "all", areaStyle: { opacity: 0.15 },
      data: [...padding, ...upper.map((v, i) => expect.closeTo(v - lower[i], 8))],
    },
  ]);
}

const dates = Array.from({ length: 36 }, (_, i) =>
  (2023 + Math.floor(i / 12)) + "-" + String(i % 12 + 1).padStart(2, "0"));
const observed = dates.map((_, i) => Math.sin(i / 3) + i / 30);
const changes = observed.slice(1).map((value, i) => value - observed[i]);
const criticalValues = { "1%": -3.6, "5%": -2.95, "10%": -2.61 };
const fit = { converged: true, logLikelihood: -13, aic: 34, bic: 40 };

function diagnostic(values: number[], stationary: boolean): AdfTest {
  const rho = stationary ? -0.2 : 0.91;
  return {
    statistic: stationary ? -4.8 : -1.3, pValue: stationary ? 0.001 : 0.61, criticalValues,
    usedLag: 1, nObs: values.length - 2, isStationary5pct: stationary, values,
    stars: stationary ? "***" : "", reject5pct: stationary, disagreement: false, explanation: null,
    acf: Array.from({ length: 12 }, (_, i) => rho ** (i + 1)),
    pacf: [rho, ...Array<number>(11).fill(0)], bound: 1.96 / Math.sqrt(values.length),
  };
}

const evidence = {
  regression: "c", autolag: "fixed", lag: 1, sampleSize: dates.length, warning: null,
  integrationOrder: "I(1)", orderLabel: "I(1)", level: diagnostic(observed, false), diff: diagnostic(changes, true),
} as const;

describe.each([260, 960])("计量图表 · %i px", width => {
  it("原序列和差分用各自的日期、相关系数与 95% 界限", () => {
    const result: AdfResult = {
      task: "adf", dates, ...evidence, comparisons: [evidence], selectionNote: "依据残差诊断选择设定。",
    };
    for (const form of ["level", "diff"] as const) {
      const test = result[form];
      const series = adfSeriesOptions(result, form);
      expect(series.xAxis).toMatchObject({ data: form === "level" ? dates : dates.slice(1) });
      draw(series, width);
      for (const kind of ["acf", "pacf"] as const) {
        const bars = correlogramOptions(test, kind);
        expect(bars.series).toMatchObject([{
          type: "bar", data: test[kind], markLine: {
            lineStyle: { type: "dashed" }, data: [{ yAxis: test.bound }, { yAxis: -test.bound }],
          },
        }]);
        expect(draw(bars, width)).toContain(">12</text>");
      }
    }
  });

  it("ARIMA 跨零预测带仅覆盖未来期，拟合曲线允许初始缺测", () => {
    const result: ArimaResult = {
      task: "arima", ...fit, dates, parameters: [], rmse: 0.3, mae: 0.2, d: 1, adfEvidence: null,
      ljungBox: { lag: 7, statistic: 4.5, pValue: 0.61 },
      observed, fitted: [null, ...observed.slice(0, -1)], forecast: [0.2, 0, -0.2],
      lower: [-0.1, -0.5, -0.9], upper: [0.5, 0.5, 0.5],
    };
    const option = arimaOptions(result);
    expect(option.xAxis).toMatchObject({ data: [...dates, "T+1", "T+2", "T+3"] });
    checkBand(option, result.lower, result.upper, dates.length);
    draw(option, width);
  });

  it("GARCH 波动率与收益通道围绕估计均值对齐", () => {
    const volatility = changes.map((r, i) => 0.1 + Math.abs(changes[i - 1] ?? r) / 2);
    const result: GarchResult = {
      task: "garch", ...fit, dates: dates.slice(1), returns: changes, volatility,
      parameters: [{ name: "mu", coef: 0.02, stdErr: 0.01, t: 2, pValue: 0.0455 }],
      persistence: 0.5, halfLife: 1, unconditionalVolatility: 0.2,
      annualizedVolatility: 0.2 * Math.sqrt(12),
      standardizedResiduals: changes.map((r, i) => (r - 0.02) / volatility[i]),
    };
    draw(garchOptions(result, "volatility"), width);
    const channel = garchOptions(result, "returns");
    checkBand(channel, volatility.map(s => 0.02 - 2 * s), volatility.map(s => 0.02 + 2 * s));
    draw(channel, width);
  });

  it("两种相关系数、协整残差与方向不同的 0–12 期正交脉冲响应", () => {
    const paths = Array.from({ length: 13 }, (_, h) =>
      [[0.8 ** h, h * 0.5 ** h], [-0.4 * 0.7 ** h, 0.6 ** h]]);
    const bounds = (sign: number) => paths.map(matrix => matrix.map(row => row.map(v => v + sign * 1.96 * 0.1)));
    const result: CointVarResult = {
      task: "coint_var", dates, columns: ["us_10y", "cn_10y"], mode: "diff", lag: 1, stable: true,
      autoGate: "continue_diagnostics", varPaused: false, exploratory: false, uncertainVariables: [],
      cointegrationPrerequisiteMet: true, cointegrationWarning: null,
      integrationEvidence: { us_10y: evidence, cn_10y: evidence },
      varTransform: {
        requested: "auto", mode: "diff", strategy: "continuous", shockOrder: ["us_10y", "cn_10y"],
        interval: { start: dates[0], end: dates[35], count: 36 },
        inputInterval: { start: dates[1], end: dates[35], count: 35 },
        interpretation: "不能直接推断因果关系。", warning: null,
      },
      pearson: [[1, -0.23], [-0.23, 1]], spearman: [[1, -0.48], [-0.48, 1]],
      coint: {
        statistic: -3.8, pValue: 0.016, criticalValues, stars: "**", reject5pct: true,
        intercept: 1, slope: -0.4, rSquared: 0.0529,
        residuals: observed.map((v, i) => v - i / 30),
      },
      irf: {
        orth_irfs: paths, stderr: paths.map(() => [[0.1, 0.1], [0.1, 0.1]]),
        lower: bounds(-1), upper: bounds(1),
      },
    };
    expect(draw(matrixOptions(result, "pearson"), width)).toContain("-0.23");
    expect(draw(matrixOptions(result, "spearman"), width)).toContain("-0.48");
    draw(residualOptions(result), width);
    for (const [impulse, response] of [[0, 1], [1, 0]]) {
      const values = paths.map(matrix => matrix[response][impulse]);
      const option = irfOptions(result, impulse, response);
      expect(option.series).toContainEqual(expect.objectContaining({ data: values }));
      checkBand(option, values.map(v => v - 0.196), values.map(v => v + 0.196));
      draw(option, width);
    }
  });
});
