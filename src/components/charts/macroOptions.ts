import type {
  EChartsOption, LineSeriesOption, TooltipComponentOption, XAxisComponentOption, YAxisComponentOption,
} from "echarts";
import { format } from "echarts/core";
import { normalizeBase100, type MacroRow, type PairCorrelationInfo } from "@/lib/quant/csv";
import type { MacroColumn } from "@/lib/quant/datasets";
import { ink } from "./EChartsClient";

const mono = "'JetBrains Mono', 'Cascadia Code', ui-monospace, monospace";
const palette = [ink.royal, ink.amber, ink.green, ink.red, "#0369A1", "#6D28D9", "#9A3412", ink.muted];

export function seriesColor(index: number): string {
  return palette[index] ?? `hsl(${(index * 137.5) % 360}, 56%, 38%)`;
}

// Use the built-in escaped axis tooltip so its values inherit the fixed-width font.
const tooltip: TooltipComponentOption = {
  renderMode: "html", confine: true, backgroundColor: ink.paper, borderColor: ink.grid,
  extraCssText: "font-variant-numeric:tabular-nums;max-width:100%;white-space:normal;word-break:break-word",
  textStyle: { fontFamily: mono, fontSize: 13, color: ink.text },
};
const crosshair: TooltipComponentOption = {
  ...tooltip, trigger: "axis",
  axisPointer: { type: "cross", label: { backgroundColor: ink.muted, fontFamily: mono } },
};

function timeAxis(dates: readonly string[]): XAxisComponentOption {
  return {
    type: "category", data: [...dates], boundaryGap: dates.length === 1,
    axisLine: { onZero: false }, axisTick: { show: false },
    axisLabel: { showMinLabel: true, showMaxLabel: true, hideOverlap: true, fontSize: 11, margin: 12 },
  };
}

function valueAxis(name: string, position: "left" | "right"): YAxisComponentOption {
  return {
    type: "value", position, name, nameGap: 14, nameTextStyle: { align: position },
    splitNumber: 5, axisLabel: { fontFamily: mono, fontSize: 11, hideOverlap: true },
    axisPointer: { label: { precision: 2 } },
  };
}

function line(values: readonly (number | null)[], digits: number, unit: string): LineSeriesOption {
  // Only show permanent markers for short samples or isolated observations between gaps.
  const isolated = (i: number) => values[i - 1] == null && values[i + 1] == null;
  return {
    type: "line", data: [...values], connectNulls: false, lineStyle: { width: 2 },
    showSymbol: values.length <= 8 || values.some((v, i) => v !== null && isolated(i)),
    showAllSymbol: true, symbol: "circle",
    symbolSize: (_, { dataIndex }) => values.length <= 8 || isolated(dataIndex) ? 6 : 2,
    tooltip: {
      valueFormatter: value => typeof value === "number" && Number.isFinite(value)
        ? value.toFixed(digits) + unit : "—",
    },
  };
}

export function seriesOptions(
  columns: readonly MacroColumn[], rows: readonly MacroRow[], normalized: boolean, watermark?: string,
): EChartsOption {
  const left = columns.filter(c => normalized || c.axis === "left");
  const right = columns.filter(c => !normalized && c.axis === "right");
  function axis(group: MacroColumn[], position: MacroColumn["axis"]): YAxisComponentOption {
    const units = new Set(group.map(c => c.unit));
    const unit = units.size === 1 ? group[0].unit : "";
    const name = normalized ? "基期 = 100" : [position === "left" ? "左轴" : "右轴", unit].filter(Boolean).join(" · ");
    return {
      ...valueAxis(name, position), scale: true,
      splitLine: { show: position === "left" || left.length === 0 },
    };
  }
  const yAxis: YAxisComponentOption[] = [];
  if (left.length) yAxis.push(axis(left, "left"));
  if (right.length) yAxis.push(axis(right, "right"));
  if (!columns.length) yAxis.push({ type: "value", show: false });

  return {
    ...(watermark ? {
      title: {
        subtext: watermark,
        right: 12,
        top: 0,
        subtextStyle: { color: ink.muted, fontSize: 11 },
      },
    } : {}),
    grid: { top: 36, left: 42, right: 42, bottom: 65 },
    tooltip: crosshair,
    xAxis: timeAxis(rows.map(r => r.date)), yAxis,
    dataZoom: [{
      type: "slider", xAxisIndex: 0, bottom: 5, height: 22, minValueSpan: 1,
      show: rows.length > 1, brushSelect: false, borderColor: ink.grid, backgroundColor: ink.surface,
      fillerColor: "rgba(30, 58, 138, .10)", handleStyle: { color: ink.paper, borderColor: ink.royal },
      textStyle: { color: ink.muted, fontFamily: mono, fontSize: 11 },
    }],
    series: columns.map((column, index) => {
      const values = rows.map(r => r.values[column.key]);
      return {
        ...line(normalized ? normalizeBase100(values) : values,
          normalized ? 2 : column.digits, normalized ? "" : column.unit),
        name: column.label, color: seriesColor(index),
        yAxisIndex: !normalized && left.length && column.axis === "right" ? 1 : 0,
      };
    }),
  };
}

export function spreadOptions(
  dates: readonly string[], values: readonly (number | null)[], unit: string, watermark?: string,
): EChartsOption {
  // Paint the continuous path by its y coordinate. A single path preserves the exact
  // linear crossing, even when the two observations have very different magnitudes.
  const bound = 2 * values.reduce<number>((max, value) => Math.max(max, Math.abs(value ?? 0)), 1);
  return {
    ...(watermark ? {
      title: {
        subtext: watermark,
        right: 12,
        top: 0,
        subtextStyle: { color: ink.muted, fontSize: 11 },
      },
    } : {}),
    grid: { top: 35, left: 46, right: 32, bottom: 31 },
    tooltip: crosshair,
    xAxis: timeAxis(dates), yAxis: valueAxis(unit, "left"),
    visualMap: {
      type: "piecewise", show: false, dimension: 1,
      pieces: [{ gte: -bound, lt: 0, color: ink.red }, { gte: 0, lte: bound, color: ink.royal }],
    },
    series: [{
      ...line(values, unit === "bp" ? 2 : 4, unit), name: "差值",
      areaStyle: { origin: 0, opacity: 0.18 },
      markLine: {
        silent: true, symbol: "none", label: { show: false },
        lineStyle: { type: "dashed", color: ink.muted, width: 1.3 }, data: [{ yAxis: 0 }],
      },
    }],
  };
}

export function correlationOptions(
  columns: readonly MacroColumn[],
  matrix: readonly (readonly (number | null)[])[],
  details?: readonly (readonly PairCorrelationInfo[])[],
): EChartsOption {
  const labels = columns.map(c => c.label);
  const data = matrix.flatMap((row, y) => row.map((rawR, x) => {
    const info = x !== y ? details?.[y]?.[x] : undefined;
    const r = info ? (info.show ? info.r : null) : rawR;
    const cellText = r === null
      ? (info ? info.label : "—")
      : r.toFixed(2);
    return {
      // ECharts skips cells with null coordinates. Bypass the color scale for missing values.
      value: [x, y, r ?? 0], visualMap: r !== null,
      itemStyle: r === null ? { color: ink.surface } : undefined,
      label: {
        formatter: cellText,
        fontSize: r === null && info ? 11 : 13,
        color: r === null ? ink.muted : Math.abs(r) >= 0.6 ? ink.paper : ink.text,
      },
    };
  }));
  const axis = {
    type: "category", data: labels, axisLine: { show: false }, axisTick: { show: false },
    splitArea: { show: false }, splitLine: { show: false },
  } as const;
  const axisLabel = {
    interval: 0, hideOverlap: false, fontSize: 12, color: ink.text, margin: 12,
    width: 116, overflow: "truncate",
  } as const;
  return {
    grid: { top: 10, left: 130, right: 6, bottom: 105 },
    xAxis: { ...axis, axisLabel: { ...axisLabel, rotate: 40 } },
    yAxis: { ...axis, inverse: true, axisLabel },
    visualMap: {
      type: "continuous", min: -1, max: 1, dimension: 2, show: false,
      inRange: { color: [ink.red, ink.paper, ink.royal] },
    },
    tooltip: {
      ...tooltip, trigger: "item",
      formatter: params => {
        const { dataIndex } = Array.isArray(params) ? params[0] : params;
        const [x, y] = data[dataIndex].value;
        const info = x !== y ? details?.[y]?.[x] : undefined;
        const head = format.encodeHTML(labels[y] + " × " + labels[x]) + "<br>";
        if (info && !info.show) {
          return head + format.encodeHTML(`${info.label}（共同有效配对 n = ${info.n}）`);
        }
        const value = info ? info.r : matrix[y][x];
        if (value === null) return head + "有效配对不足或序列无波动";
        const suffix = info?.status === "descriptive"
          ? ` · n = ${info.n}（${info.label}）`
          : info ? ` · n = ${info.n}` : "";
        return head + "r = " + value.toFixed(4) + format.encodeHTML(suffix);
      },
    },
    series: [{
      type: "heatmap", data, itemStyle: { borderColor: ink.grid, borderWidth: 1 },
      label: { show: true, fontFamily: mono, fontSize: 13, fontWeight: 600 },
      emphasis: { itemStyle: { borderColor: ink.text, borderWidth: 2 } },
    }],
  };
}
