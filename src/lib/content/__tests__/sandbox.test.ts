import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { init, use } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as charts from "@/components/charts/EChartsClient";
import { PolicyLab } from "@/components/sandbox/PolicyLab";
import { ParityLab } from "@/components/sandbox/ParityLab";
import { MundellFlemingLab } from "@/components/sandbox/MundellFlemingLab";
import { ScenarioQuiz } from "@/components/sandbox/ScenarioQuiz";
import { scenarios } from "@/lib/quant/scenarios";

use(SVGRenderer);
afterEach(() => vi.restoreAllMocks());

describe("操演面板与图表", () => {
  it.each([
    [PolicyLab, ["基准即期", "情景即期", "瞬时远期"], "关键期限对照"],
    [ParityLab, ["远期买价", "远期卖价", "理论远期"], "双向边界检验"],
    [MundellFlemingLab, ["IS", "LM", "BP", "E₀", "E₁"], "均衡数值变化"],
  ] as const)("%s 在宽窄画幅下渲染真实图表配置", (panel, labels, heading) => {
    const view = vi.spyOn(charts, "EChartsClient");
    const markup = renderToStaticMarkup(createElement(panel));
    expect(markup).toContain(heading);
    expect(markup).toContain("tabular-nums");
    expect(view).toHaveBeenCalledOnce();
    const { option } = view.mock.calls[0][0];
    for (const width of [275, 812]) {
      const plot = init(null, null, { renderer: "svg", ssr: true, width, height: 280 });
      try {
        plot.setOption({ ...option, animation: false });
        const svg = plot.renderToSVGString();
        expect(svg).not.toMatch(/NaN|Infinity|undefined/);
        for (const label of labels) expect(svg).toContain(label);
        if (panel === ParityLab) {
          const series = Array.isArray(option.series) ? option.series[0] : option.series;
          if (series?.type !== "scatter") throw new Error("缺少远期报价图");
          // The chart library rounds reference lines to two decimals by default.
          expect(series.markLine?.precision).toBeGreaterThanOrEqual(5);
          expect(series.markArea?.data).toEqual([series.markLine?.data]);
        }
      } finally {
        plot.dispose();
      }
    }
  });

  it("全卷和两学科均可筛选，十六题连续编号，初始不可提前提交或查看答案", () => {
    const html = renderToStaticMarkup(createElement(ScenarioQuiz));
    expect(html).toContain('aria-pressed="true">全部 16 题');
    for (const subject of ["货币银行学", "国际金融学"]) {
      expect(html).toContain(`aria-pressed="false">${subject}`);
    }
    expect(html).toContain("全卷 0 / 16");
    expect(html).toContain("得分 0 / 48");
    expect([...html.matchAll(/<span>(\d+)<\/span>/g)].map(match => match[1]))
      .toEqual(Array.from({ length: 16 }, (_, i) => String(i + 1).padStart(2, "0")));
    expect(html).toContain(scenarios[0].background + scenarios[0].event);
    for (const { title } of scenarios) expect(html).toContain(title);
    expect(html.match(/type="radio"/g)).toHaveLength(9);
    expect(html).not.toContain("checked");
    expect(html).toMatch(/type="submit" disabled/);
    expect(html).not.toContain("传导机制解析");
    expect(html).not.toContain("三维能力评估");
  });
});
