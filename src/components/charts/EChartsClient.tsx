"use client";

import { useEffect, useRef } from "react";
import { init, use, type ECharts } from "echarts/core";
import type { EChartsOption } from "echarts";
import { BarChart, HeatmapChart, LineChart, ScatterChart } from "echarts/charts";
import {
  DataZoomSliderComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent,
  TitleComponent, TooltipComponent, VisualMapComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

use([
  BarChart, LineChart, ScatterChart, HeatmapChart, GridComponent, LegendComponent, MarkAreaComponent,
  MarkLineComponent, TitleComponent, TooltipComponent, DataZoomSliderComponent, VisualMapComponent, CanvasRenderer,
]);

// Canvas cannot resolve CSS custom properties used as series colors.
export const ink = {
  royal: "#1E3A8A", amber: "#D97706", green: "#047857", red: "#BE123C",
  grid: "#E2E8F0", muted: "#64748B", text: "#0F172A", paper: "#FFFFFF", surface: "#F8FAFC",
};

const axis = {
  axisLine: { lineStyle: { color: ink.grid } },
  nameTextStyle: { color: ink.muted },
  axisLabel: { color: ink.muted, hideOverlap: true },
  axisTick: { show: false },
  splitLine: { lineStyle: { color: ink.grid, type: "dashed" } },
};

const theme = {
  color: [ink.royal, ink.amber, ink.green, ink.red],
  valueAxis: axis, categoryAxis: axis,
  legend: { textStyle: { color: ink.muted }, itemWidth: 22, itemHeight: 9, itemGap: 16 },
  tooltip: { confine: true, borderColor: ink.grid, textStyle: { fontSize: 13 } },
};

export function EChartsClient({ option, label }: { option: EChartsOption; label: string }) {
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  useEffect(() => {
    const element = container.current!;
    const instance = init(element, theme);
    chart.current = instance;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth && element.clientHeight) instance.resize();
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      instance.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    chart.current?.setOption({
      animation: false,
      textStyle: { fontFamily: getComputedStyle(container.current!).fontFamily },
      ...option,
    }, { notMerge: true, lazyUpdate: true });
  }, [option]);

  return <div role="img" aria-label={label} className="h-full w-full tabular-nums" ref={container} />;
}
