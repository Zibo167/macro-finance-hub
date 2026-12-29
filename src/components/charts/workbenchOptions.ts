import type { EChartsOption, LineSeriesOption, YAxisComponentOption } from "echarts";
import type { AdfResult, AdfTest, ArimaResult, CointVarResult, GarchResult, Points } from "@/lib/pyodide/types";
import { ink } from "./EChartsClient";
import { correlationOptions } from "./macroOptions";

const mono = "'JetBrains Mono', 'Cascadia Code', ui-monospace, monospace";
const grid = { top: 10, bottom: 5, left: 4, right: 6, outerBoundsMode: "same" } as const;
const tooltip = {
  trigger: "axis", renderMode: "richText", confine: true, backgroundColor: ink.paper,
  textStyle: { fontFamily: mono, fontSize: 12, color: ink.text, lineHeight: 21 },
} as const;
const yAxis: YAxisComponentOption = {
  type: "value", splitNumber: 5, scale: true,
  axisLabel: {
    fontFamily: mono, fontSize: 11, hideOverlap: true,
    formatter: (n: number) => Math.abs(n) >= 1e6 || (n !== 0 && Math.abs(n) < 1e-4)
      ? n.toExponential(2) : String(Number(n.toPrecision(6))),
  },
};

function reading(value: number) {
  return Math.abs(value) >= 1e6 || (value !== 0 && Math.abs(value) < 0.0001)
    ? value.toExponential(3) : value.toFixed(4);
}

function guides(data: { yAxis: number }[] | { xAxis: number }[], color: string): LineSeriesOption["markLine"] {
  return {
    data, precision: 10, silent: true, symbol: "none", label: { show: false },
    lineStyle: { type: "dashed", color, width: 1.2 },
  };
}

type Curve = { name: string; values: Points; color: string; markers?: boolean; guide?: LineSeriesOption["markLine"] };
type Band = { name: string; lower: Points; upper: Points; color: string };

// Plot lower + (upper − lower). Default same-sign stacking breaks bands that cross zero.
function intervalSeries({ name, lower, upper, color }: Band): LineSeriesOption[] {
  const width = upper.map((hi, i) => {
    const lo = lower[i];
    return hi == null || lo == null ? null : hi - lo;
  });
  const edge: LineSeriesOption = {
    type: "line", stack: "interval", stackStrategy: "all", showSymbol: false, silent: true,
    color, lineStyle: { width: 1, type: "dashed", opacity: 0.7 }, z: 1,
  };
  return [
    { ...edge, data: lower },
    { ...edge, name, data: width, areaStyle: { color, opacity: 0.15 } },
  ];
}

function timeline(labels: string[], curves: Curve[], band?: Band): EChartsOption {
  const series = curves.map(({ name, values, color, markers, guide }): LineSeriesOption => ({
    type: "line", name, data: values, color, showSymbol: markers ?? false, symbol: "circle",
    symbolSize: 5, lineStyle: { width: 1.9 }, markLine: guide, z: 3,
  }));
  const keys = curves.map(curve => curve.name);
  if (band) {
    series.push(...intervalSeries(band));
    keys.push(band.name);
  }
  return {
    grid: { ...grid, top: keys.length > 1 ? 36 : 10 },
    legend: {
      show: keys.length > 1, data: keys, selectedMode: false, top: 0,
      itemWidth: 14, itemHeight: 7, itemGap: 10, textStyle: { fontSize: 11 },
    },
    tooltip: {
      ...tooltip,
      // Show the actual upper endpoint, never the stacked interval width.
      formatter: params => {
        const { dataIndex: i } = Array.isArray(params) ? params[0] : params;
        const rows = [labels[i]];
        for (const curve of curves) {
          const point = curve.values[i];
          if (point != null) rows.push(curve.name + "　" + reading(point));
        }
        const lo = band?.lower[i], hi = band?.upper[i];
        if (band && lo != null && hi != null) {
          rows.push(band.name, "[" + reading(lo) + ", " + reading(hi) + "]");
        }
        return rows.join("\n");
      },
    },
    xAxis: {
      type: "category", data: labels, boundaryGap: false, axisLine: { onZero: false },
      axisLabel: { showMinLabel: true, showMaxLabel: true, fontSize: 11, hideOverlap: true, margin: 11 },
    },
    yAxis, series,
  };
}

export function adfSeriesOptions(result: AdfResult, form: "level" | "diff"): EChartsOption {
  const diff = form === "diff";
  return timeline(diff ? result.dates.slice(1) : result.dates, [{
    name: diff ? "一阶差分" : "原序列", values: result[form].values, color: diff ? ink.amber : ink.royal,
  }]);
}

export function correlogramOptions(test: AdfTest, kind: "acf" | "pacf"): EChartsOption {
  const values = test[kind];
  const name = kind.toUpperCase();
  const bound = test.bound;
  // Mark lines do not affect ECharts' automatic axis limits.
  const limit = (magnitude: number) => Math.ceil(Math.max(magnitude, bound + 0.02) * 5) / 5;
  return {
    grid,
    tooltip: {
      ...tooltip, axisPointer: { type: "shadow" },
      formatter: params => {
        const { dataIndex: i } = Array.isArray(params) ? params[0] : params;
        return "滞后 " + (i + 1) + " 期\n" + name + "　" + reading(values[i]) + "\n95% 界限　±" + reading(bound);
      },
    },
    xAxis: {
      type: "category", data: values.map((_, i) => String(i + 1)),
      axisLabel: { interval: 0, fontFamily: mono, fontSize: 11, margin: 11 },
    },
    yAxis: { ...yAxis, min: -limit(-Math.min(...values)), max: limit(Math.max(...values)) },
    series: [{
      type: "bar", name, data: values, color: ink.royal, barMaxWidth: 22,
      markLine: guides([{ yAxis: bound }, { yAxis: -bound }], ink.amber),
    }],
  };
}

export function arimaOptions({ dates, observed, fitted, forecast, lower, upper }: ArimaResult): EChartsOption {
  const labels = dates.concat(forecast.map((_, i) => "T+" + (i + 1)));
  // Keep forecasts and their confidence bounds out of the observed sample.
  const padding: Points = Array(dates.length).fill(null);
  return {
    ...timeline(labels, [
      { name: "观测", values: observed, color: ink.royal, guide: guides([{ xAxis: dates.length - 1 }], ink.muted) },
      { name: "拟合", values: fitted, color: ink.green },
      { name: "预测", values: padding.concat(forecast), color: ink.amber, markers: true },
    ], { name: "95% 区间", lower: padding.concat(lower), upper: padding.concat(upper), color: ink.amber }),
    grid: { ...grid, top: 40, bottom: 36 },
    dataZoom: [{
      type: "slider", xAxisIndex: 0, height: 19, bottom: 3, minValueSpan: 3, brushSelect: false,
      borderColor: ink.grid, backgroundColor: ink.surface, fillerColor: "rgba(30,58,138,.10)",
      handleStyle: { color: ink.paper, borderColor: ink.royal },
    }],
  };
}

export function garchOptions(result: GarchResult, view: "volatility" | "returns"): EChartsOption {
  const { dates, volatility, returns } = result;
  if (view === "volatility") {
    return timeline(dates, [{ name: "条件波动率 σₜ", values: volatility, color: ink.royal }]);
  }
  const mu = result.parameters.find(parameter => parameter.name === "mu")!.coef;
  return timeline(dates, [{ name: "观测变化", values: returns, color: ink.royal }], {
    name: "μ ± 2σₜ", color: ink.amber,
    lower: volatility.map(sigma => mu - 2 * sigma), upper: volatility.map(sigma => mu + 2 * sigma),
  });
}

export function matrixOptions(result: CointVarResult, type: "pearson" | "spearman"): EChartsOption {
  const columns = result.columns.map(key => ({ key, label: key, axis: "left" as const, unit: "", digits: 4 }));
  const axis = {
    type: "category", data: result.columns, axisLine: { show: false }, axisTick: { show: false },
    splitLine: { show: false }, splitArea: { show: false },
  } as const;
  const label = { interval: 0, hideOverlap: false, overflow: "truncate", width: 76, fontSize: 11, margin: 8 } as const;
  return {
    ...correlationOptions(columns, result[type]),
    grid: { ...grid, top: 4 },
    xAxis: { ...axis, axisLabel: { ...label, rotate: 32 } },
    yAxis: { ...axis, axisLabel: label, inverse: true },
    media: [{
      query: { maxWidth: 290 },
      option: {
        yAxis: { axisLabel: { width: 60 } },
        series: [{ type: "heatmap", label: { fontSize: 11 } }],
      },
    }],
  };
}

export function residualOptions(result: CointVarResult): EChartsOption {
  return timeline(result.dates, [{
    name: "协整残差", values: result.coint.residuals, color: ink.royal, guide: guides([{ yAxis: 0 }], ink.muted),
  }]);
}

export function irfOptions({ irf }: CointVarResult, impulseIndex: number, responseIndex: number): EChartsOption {
  if (!irf) return timeline([], []);
  const path = (values: number[][][]) => values.map(matrix => matrix[responseIndex][impulseIndex]);
  return timeline(irf.orth_irfs.map((_, h) => String(h)), [{
    name: "正交脉冲响应", values: path(irf.orth_irfs), color: ink.royal, markers: true,
    guide: guides([{ yAxis: 0 }], ink.muted),
  }], { name: "95% 区间", lower: path(irf.lower), upper: path(irf.upper), color: ink.royal });
}
