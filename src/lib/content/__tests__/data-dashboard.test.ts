import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { init, use } from "echarts/core";
import type { EChartsOption } from "echarts";
import { SVGRenderer } from "echarts/renderers";
import { describe, expect, it } from "vitest";
import DataPage from "@/app/data/page";
import { DataDashboard } from "@/components/data/DataDashboard";
import { Analysis } from "@/components/data/Analysis";
import { correlationOptions, seriesOptions, spreadOptions } from "@/components/charts/macroOptions";
import {
  computeCorrelationMatrix, computeDerivedSpread, filterRowsByDateRange, parseMacroCsv,
  recentStartDate, serializeDatasetToCsv,
} from "@/lib/quant/csv";
import { describeUpload, loadMacroDataset, macroDatasets, spreadDefinition } from "@/lib/quant/datasets";

use(SVGRenderer);

const cases = [
  ["us_cn_rates_fx_monthly", 2015, 132,
    "us_2y,us_10y,cn_10y,fed_funds,usdcny,us_cpi_yoy,cn_cpi_yoy,dxy", "+70.0", "bp"],
  ["g3_policy_inflation_quarterly", 2010, 64,
    "fed_rate,ecb_rate,boj_rate,us_cpi,ez_cpi,jp_cpi,eurusd,usdjpy", "+164.0", "bp"],
  ["global_liquidity_em_monthly", 2016, 120,
    "dxy,us_10y,vix,embi_spread_bps,brent_oil,gold_usd,m2_us_yoy", "+13.0", "bp"],
  ["fed_balance_sheet_liquidity_monthly", 2015, 132,
    "fed_assets_tn,reserves_tn,on_rrp_tn,tga_tn,net_liquidity_tn,sofr,hy_oas_bps,sp500", "+0.687", "万亿美元"],
  ["china_credit_macro_monthly", 2016, 120,
    "m1_yoy,m2_yoy,tsf_yoy,dr007,lpr_1y,cn_10y,pmi_mfg,ppi_yoy", "−3.55", "个百分点"],
  ["fx_carry_volatility_monthly", 2015, 132,
    "usdjpy,audusd,usdmxn,eurusd,us_jp_2y_spread,us_mx_2y_spread,fx_vol_index,carry_excess_ret", "+614.0", "bp"],
] as const;

function readAsset(path: string) {
  return readFile(join(process.cwd(), "public", path), "utf8");
}

function draw(option: EChartsOption, width: number, height: number) {
  const plot = init(null, null, { renderer: "svg", ssr: true, width, height });
  try {
    plot.setOption({ ...option, animation: false });
    const svg = plot.renderToSVGString();
    expect(svg).not.toMatch(/NaN|Infinity|undefined/);
    expect(svg).toContain("<path");
    return svg;
  } finally {
    plot.dispose();
  }
}

describe("宏观数据资产", () => {
  it("清单与静态页面同步，首屏包含完整样本区间与统计值", async () => {
    expect(macroDatasets.map(meta => meta.id)).toEqual(cases.map(([id]) => id));
    const html = renderToStaticMarkup(await DataPage());
    for (const meta of macroDatasets) expect(html).toContain(meta.name);
    for (const text of ["教学模拟", "2015-01", "2025-12", "132", "4.17", "+70.0", "数据明细", "tabular-nums"]) {
      expect(html).toContain(text);
    }
    expect(html.match(/role="img"/g)).toHaveLength(3);
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
    const datasets = await Promise.all(macroDatasets.map(meta => loadMacroDataset(meta, readAsset)));
    expect(renderToStaticMarkup(createElement(DataDashboard, { datasets }))).toEqual(html);
  });

  it.each(cases)("%s 的字段、连续性、缺失值和预设均符合清单", async (id, year, count, header, value, unit) => {
    const meta = macroDatasets.find(item => item.id === id)!;
    expect(meta.path).toBe(`/datasets/${id}.csv`);
    const data = await loadMacroDataset(meta, readAsset);
    expect(data.dateColumn).toBe("date");
    expect(data.columns).toEqual(header.split(","));
    expect(data.ignoredColumns).toEqual([]);
    expect(Object.values(data.missingCounts)).toEqual(data.columns.map(() => 0));
    const frequency = id.endsWith("_monthly") ? 12 : 4;
    expect(meta.frequency).toBe(frequency === 12 ? "monthly" : "quarterly");
    const dates = Array.from({ length: count }, (_, i) => {
      const period = i % frequency + 1;
      const label = frequency === 12 ? String(period).padStart(2, "0") : "Q" + period;
      return `${year + Math.floor(i / frequency)}-${label}`;
    });
    expect(data.rows.map(row => row.date)).toEqual(dates);
    expect(data.rows.every(row => data.columns.every(key => Number.isFinite(row.values[key])))).toBe(true);
    for (const key of [...meta.defaultSpread, ...meta.defaultSeries, ...meta.alternativeSpread ?? []]) {
      expect(data.columns).toContain(key);
    }
    const html = renderToStaticMarkup(createElement(Analysis, { meta, rows: data.rows }));
    expect(html).toContain(`<strong>${value}</strong> ${unit}`);
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
    expect(describeUpload(id, data)).toMatchObject({
      columns: meta.columns, defaultSeries: meta.defaultSeries, defaultSpread: meta.defaultSpread,
    });
    expect(parseMacroCsv(serializeDatasetToCsv(data))).toEqual({
      ...data, sourceKind: "upload", metadata: {
        ...data.metadata, sourceKind: "upload", kind: "upload", label: "用户导入",
        claimedSource: meta.path, claimedKind: "simulation",
      },
    });
    for (const years of [1, 3, 5]) {
      const start = recentStartDate(data.rows, years);
      const rows = filterRowsByDateRange(data, start);
      expect(rows).toHaveLength(frequency * years);
      expect(parseMacroCsv(serializeDatasetToCsv({ ...data, rows })).rows).toEqual(rows);
    }
  });

  it("跨表同月口径一致，覆盖中美利差变号、美债倒挂、通胀及风险冲击", async () => {
    const [rates, g3, global, , china, fx] = await Promise.all(macroDatasets.map(meta => loadMacroDataset(meta, readAsset)));
    const monthly = new Map(rates.rows.map(row => [row.date, row.values]));
    for (const { date, values } of global.rows) {
      expect(monthly.get(date)).toMatchObject({ dxy: values.dxy, us_10y: values.us_10y });
    }
    for (const { date, values } of china.rows) {
      expect(monthly.get(date)?.cn_10y).toBe(values.cn_10y);
    }
    const quarterEnds = new Map(g3.rows.map(row => [row.date, row.values]));
    for (const { date, values } of fx.rows) {
      const [year, month] = date.split("-");
      if (Number(month) % 3 === 0) {
        expect(quarterEnds.get(`${year}-Q${Number(month) / 3}`)).toMatchObject({
          usdjpy: values.usdjpy, eurusd: values.eurusd,
        });
      }
    }
    const gap = (date: string) => {
      const row = monthly.get(date)!;
      return row.cn_10y! - row.us_10y!;
    };
    expect(gap("2020-06")).toBeGreaterThan(0);
    expect(gap("2023-06")).toBeLessThan(0);
    expect(monthly.get("2020-06")!.fed_funds).toBeLessThan(0.25);
    expect(monthly.get("2023-08")!.fed_funds).toBeGreaterThan(5);
    const inversion = filterRowsByDateRange(rates, "2022-07", "2024-06");
    expect(inversion.every(({ values }) => values.us_10y! < values.us_2y!)).toBe(true);
    expect(g3.rows.some(({ date, values }) => date.startsWith("2022") && values.ez_cpi! > 8)).toBe(true);
    expect(computeCorrelationMatrix(["vix", "embi_spread_bps"], global.rows)[0][1]).toBeGreaterThan(0.5);
  });

  it("表头不符时阻止错误数据进入看板", async () => {
    await expect(loadMacroDataset(macroDatasets[0], async () => "date,x\n2020,1")).rejects.toThrow("清单");
  });

  it("季度筛选同步更新有效期数、美欧政策利差和描述统计", async () => {
    const meta = macroDatasets[1];
    const data = await loadMacroDataset(meta, readAsset);
    const rows = filterRowsByDateRange(data, recentStartDate(data.rows, 1));
    const html = renderToStaticMarkup(createElement(Analysis, { meta, rows }));
    expect(html).toContain("2025-Q1 至 2025-Q4");
    expect(html).toContain("<strong>4</strong> / 4 期");
    expect(html).toContain("<strong>+164.0</strong> bp");
    expect(html).toContain("负利差占比（美联储政策利率 &lt; 欧央行存款利率）　0.0%");
    expect(html).not.toContain("倒挂占比");
    expect(html).not.toContain("2024-Q4");
  });
});

describe("看板图表与上传数据", () => {
  it.each(macroDatasets)("$name 的实际配置可由 ECharts 渲染", async meta => {
    const { rows, columns } = await loadMacroDataset(meta, readAsset);
    const dates = rows.map(row => row.date);
    for (const width of [270, 1150]) {
      for (const normalized of [false, true]) {
        const option = seriesOptions(meta.columns, rows, normalized);
        expect(option.yAxis).toHaveLength(normalized ? 1 : 2);
        expect(option.series).toHaveLength(columns.length);
        expect(option.dataZoom).toMatchObject([{ type: "slider" }]);
        draw(option, width, 340);
      }
      for (const pair of [meta.defaultSpread, meta.alternativeSpread]) {
        if (!pair) continue;
        const [a, b] = pair.map(key => meta.columns.find(c => c.key === key)!);
        expect(a.unit).toBe(b.unit);
        const percent = a.unit === "%";
        const spread = computeDerivedSpread(rows.map(r => r.values[a.key]), rows.map(r => r.values[b.key]),
          percent ? 100 : 1);
        draw(spreadOptions(dates, spread.values, percent ? "bp" : a.unit), width, 245);
      }
    }
    const matrix = computeCorrelationMatrix(columns, rows);
    const svg = draw(correlationOptions(meta.columns, matrix), 670, 505);
    expect(svg.match(/>1\.00<\/text>/g)?.length).toBeGreaterThanOrEqual(columns.length);
    expect(svg).toContain(matrix[0][1]!.toFixed(2));
  });

  it("零轴两侧分别渲染蓝色与红色，缺失时热图保留单元格", () => {
    const svg = draw(spreadOptions(["2021", "2022", "2023"], [80, -35, 25], "bp"), 560, 245);
    expect(svg).toMatch(/#1e3a8a/i);
    expect(svg).toMatch(/#be123c/i);
    const data = parseMacroCsv("date,x,y\n2020,1,NA\n2021,1,2");
    const meta = describeUpload("sample.csv", data);
    const heatmap = draw(correlationOptions(meta.columns, computeCorrelationMatrix(data.columns, data.rows)), 670, 260);
    expect(heatmap).toContain("—");
    expect(renderToStaticMarkup(createElement(Analysis, { meta, rows: data.rows }))).toContain("data-missing");
  });

  it("单指标与零基期仍可查看序列和统计，双变量分析不捏造读数", () => {
    const data = parseMacroCsv("month,x\n2021-01,0");
    const meta = describeUpload("single.csv", data);
    expect(meta.defaultSpread).toBeNull();
    const html = renderToStaticMarkup(createElement(Analysis, { meta, rows: data.rows }));
    expect(html).toContain("需至少两个指标");
    expect(html).toContain("描述统计");
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
    draw(seriesOptions(meta.columns, data.rows, true), 270, 310);
  });

  it("上传时已知利率换算基点，未知单位保留原值并可选择换算", () => {
    function renderUpload(header: string) {
      const data = parseMacroCsv(`date,${header}\n2020,3.5,2.3\n2021,1.5,2.0`);
      return renderToStaticMarkup(createElement(Analysis, {
        meta: describeUpload("rates.csv", data), rows: data.rows,
      }));
    }
    const rates = renderUpload("cn_10y,us_10y");
    expect(rates).toContain("<strong>−50.0</strong> bp");
    expect(rates).toContain("负利差占比（中国国债 10Y &lt; 美债 10Y）　50.0%");
    expect(rates).not.toContain("倒挂占比");
    const curve = renderUpload("us_10y,us_2y");
    expect(curve).toContain("倒挂占比　50.0%");
    expect(renderUpload("cn_10y,dr007")).toContain("倒挂占比　50.0%");
    expect(renderUpload("ust_10y_pct,ust_2y_pct")).toContain("倒挂占比　50.0%");
    expect(renderUpload("dr007,lpr_1y")).toContain("负值占比　50.0%");
    expect(renderUpload("us_2y,us_10y")).toContain("负值占比　50.0%");
    for (const [pair, label] of [["fed_rate,ecb_rate", "欧央行存款利率"], ["fed_rate,boj_rate", "日本政策利率"]]) {
      const cross = renderUpload(pair);
      expect(cross).toContain(`负利差占比（美联储政策利率 &lt; ${label}）`);
      expect(cross).not.toContain("倒挂占比");
    }
    const unknown = renderUpload("a,b");
    expect(unknown).toContain("<strong>−0.5000</strong> 原值");
    expect(unknown).toContain("两列均为百分数，换算为 bp");
  });

  it("P1-05：默认阻止异量纲原值相减，显式声明自定义定义后保留风险标记", async () => {
    const meta = macroDatasets[0];
    const data = await loadMacroDataset(meta, readAsset);
    const cn10y = meta.columns.find(c => c.key === "cn_10y")!;
    const usdcny = meta.columns.find(c => c.key === "usdcny")!;
    const blocked = spreadDefinition(cn10y, usdcny);
    expect(blocked.dimensionCompatible).toBe(false);
    const blockedHtml = renderToStaticMarkup(createElement(Analysis, {
      meta, rows: data.rows, metadata: { ...data.metadata!, spread: blocked }, dataset: data,
    }));
    expect(blockedHtml).toContain("已阻止（异量纲）");
    expect(blockedHtml).toContain("异量纲原值相减已默认阻止");
    expect(blockedHtml).not.toContain("−3.8956");

    const custom = spreadDefinition(cn10y, usdcny, false, {
      unit: "自定义组合", formula: "cn_10y - usdcny", transformation: "仅作显式定义对照", riskNote: "异量纲组合风险",
    });
    expect(custom.dimensionCompatible).toBe(false);
    expect(custom.customDefinition?.riskNote).toBe("异量纲组合风险");
    const customHtml = renderToStaticMarkup(createElement(Analysis, {
      meta, rows: data.rows, metadata: { ...data.metadata!, spread: custom }, dataset: data,
    }));
    expect(customHtml).toContain("异量纲自定义组合（保留风险标记）");
    expect(customHtml).toContain("异量纲组合风险");
  });

  it("P2-1：非连续 3 行仅 2 对有效观测时不误报极小样本（n=3）", () => {
    const data = parseMacroCsv("date,cn_m1_yoy,cn_m2_yoy\n2024-12,1.2,7.3\n2025-01,0.4,7.0\n2025-12,NA,NA");
    const meta = describeUpload("m1_pilot.csv", data);
    const html = renderToStaticMarkup(createElement(Analysis, {
      meta, rows: data.rows, dataset: data, breakBeforeDates: new Set(["2025-12"]),
    }));
    expect(html).toContain("共 3 行观测");
    expect(html).toContain("n = 2");
    expect(html).toContain("总行数不等于有效配对数");
    expect(html).not.toContain("极小样本（n = 3）");
  });
});
