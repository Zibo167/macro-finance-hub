// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type {} from "vitest/jsdom";
import { PrivateWorkspace } from "@/components/private/PrivateWorkspace";
import { button, change, click, download, mount } from "@/lib/content/__tests__/dom";
import { toPrivateWorkbenchSource } from "../workbenchAdapter";
import type { WorkerRequest } from "@/lib/pyodide/types";
import { privateTopics, type PrivateTopicId } from "../topics";
import type {
  PrivateComparisonRequest, PrivateComparisonResult, PrivateOverview, PrivateSeriesDetail,
  PrivateSeriesMeta, PrivateTopicBundle,
} from "../types";

// Exercise the actual client, schema validation, React panels and PyodideClient.
// Replace only HTTP, the canvas renderer and the browser's Worker transport.
vi.mock(import("@/components/charts/EChartsClient"), async original => ({
  ...await original(),
  EChartsClient: ({ label, option }) => createElement("div", {
    role: "img", "aria-label": label, "data-chart": JSON.stringify(option),
  }),
}));

function chart(ui: HTMLElement, label: string): unknown {
  return JSON.parse(ui.querySelector<HTMLElement>(`[role=img][aria-label="${label}"]`)!.dataset.chart!);
}

const monthly: PrivateSeriesMeta = {
  code: "m", name: "合成月列", frequency: "M", unit: "%", recordType: "raw", sourceKind: "private",
  firstPeriod: "2001-01", lastPeriod: "2001-03", validCount: 2, gapSlots: 1,
  provider: "测试", publisher: "合成发布方", notes: "", batch: null, pointInTimeReady: false,
  topics: ["china_macro"], caveats: ["缺少发布日期，仅供事后研究。"],
};
const quarter: PrivateSeriesMeta = {
  ...monthly, code: "q", name: "合成季列", unit: "点", frequency: "Q",
  firstPeriod: "2001-Q1", lastPeriod: "2001-Q3",
};
const derived: PrivateSeriesMeta = {
  ...monthly, code: "d", name: "合成差值", recordType: "derived", unit: "pp",
  firstPeriod: "1998-03", lastPeriod: "2001-02", validCount: 36, gapSlots: 0, topics: ["money_credit"],
};
const watch = [monthly, derived, ...Array.from({ length: 14 }, (_, i) => ({
  ...monthly, name: `合成样本${i}`, code: `s${i}`,
}))];

function overview(month: string | null): PrivateOverview {
  return {
    month, availableMonths: ["2001-03", "2001-02"],
    items: watch.map(({ code, name, lastPeriod, unit }, i) => {
      const period = month ?? lastPeriod;
      return {
        code, label: name, position: i + 1, period, market: "样本", displayUnit: unit, pointInTimeReady: false,
        value: period === lastPeriod ? i : null,
        previousPeriod: period === "2001-03" ? "2001-02" : "2001-01",
        previousCalendarMonth: period === "2001-03" ? null : 1,
      };
    }),
  };
}

const point = (period: string, value: number) => ({
  period, value, obsDate: null, publishDate: null, flags: "missing",
});
const modelPoints = Array.from({ length: 36 }, (_, i) =>
  point(new Date(Date.UTC(1998, i + 2)).toISOString().slice(0, 7), (i * 7) % 17));

function detail(meta: PrivateSeriesMeta): PrivateSeriesDetail {
  const observations = meta === derived ? modelPoints : [point(meta.firstPeriod, 1), point(meta.lastPeriod, 0)];
  return {
    meta, observations,
    gaps: { gapSlots: meta.gapSlots, missingPeriods: meta.gapSlots ? [meta === monthly ? "2001-02" : "2001-Q2"] : [] },
    stats: {
      count: observations.length, validCount: observations.length, latest: observations.at(-1)!.value,
      prev: observations.at(-2)!.value, min: 0, max: Math.max(...observations.map(p => p.value)), mean: null, stdDev: null,
      p25: null, median: null, p75: null, latestPercentile: null,
    },
  };
}

function bundle(topic: PrivateTopicId): PrivateTopicBundle {
  const row = { inflation: 1, credit: null, termSpread: null, ordersSpread: null };
  return {
    topic, raw: [monthly], derived: [derived], pointInTimeReady: false,
    cards: [{ code: "m", name: "合成月列", period: "2001-03", value: 0, unit: "%", latestPercentile: 25 }],
    caveats: [`模拟口径 ${topic}`], sections: [],
    recommended: [{ label: "合成月季比较", codes: ["m", "q"], align: "monthly_eom" }],
    cycle: topic === "business_cycle" ? {
      method: "合成动量", inputs: {}, pointInTimeReady: false,
      trajectory: [
        { ...row, period: "2001-01", growthMomentum: 2, inflationMomentum: -1, quadrant: "复苏" },
        { ...row, period: "2001-02", growthMomentum: null, inflationMomentum: 1, quadrant: null },
        { ...row, period: "2001-03", growthMomentum: -2, inflationMomentum: 1, quadrant: "滞胀" },
      ],
    } : null,
  };
}

function comparison({ align = "exact", normalize = false }: PrivateComparisonRequest): PrivateComparisonResult {
  const base = normalize ? 100 : 1;
  const warnings = ["不同单位不能直接相减。"];
  if (align === "exact") warnings.push("混频序列没有完全相同的有效观察期。");
  return {
    align, normalized: normalize, warnings,
    series: [
      { meta: monthly, observations: [point("2001-01", base), point("2001-03", 0)] },
      { meta: quarter, observations: align === "monthly_eom"
        ? [point("2001-03", base), point("2001-09", 0)]
        : [point("2001-Q1", base), point("2001-Q3", 0)] },
    ],
    rows: align === "raw_overlay" ? [] : align === "exact" ? [
      { period: "2001-01", values: { m: base, q: null } },
      { period: "2001-Q1", values: { m: null, q: base } },
      { period: "2001-03", values: { m: 0, q: null } },
      { period: "2001-Q3", values: { m: null, q: 0 } },
    ] : [
      { period: "2001-01", values: { m: base, q: null } },
      { period: "2001-03", values: { m: 0, q: base } },
      { period: "2001-09", values: { m: null, q: 0 } },
    ],
  };
}

async function workspace() {
  const comparisons: PrivateComparisonRequest[] = [];
  const unexpected: string[] = [];
  const http = vi.fn(async (path: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(path, location.origin);
    switch (pathname) {
      case "/api/private/health":
        return Response.json({ service: "macro-private-v3", configured: true, authConfigured: true, snapshotReady: true });
      case "/api/private/auth/session":
        return Response.json({ authenticated: true, role: "owner", csrfToken: randomUUID(), idleTimeout: 900, absoluteTimeout: 28800 });
      case "/api/private/auth/logout":
        return Response.json({ authenticated: false });
      case "/api/private/overview":
        return Response.json(overview(searchParams.get("month")));
      case "/api/private/catalog":
        return Response.json({ items: [...watch, quarter] });
      case "/api/private/topic":
        return Response.json(bundle(searchParams.get("topic") as PrivateTopicId));
      case "/api/private/series":
        return Response.json(detail([...watch, quarter].find(item => item.code === searchParams.get("code"))!));
      case "/api/private/export":
        return new Response("period,value", { headers: { "Content-Type": "text/csv" } });
      case "/api/private/compare": {
        const request: PrivateComparisonRequest = JSON.parse(String(init.body));
        comparisons.push(request);
        return Response.json(comparison(request));
      }
      default:
        unexpected.push(pathname);
        return new Response(null, { status: 404 });
    }
  });
  vi.stubGlobal("fetch", http);
  const ui = await mount(createElement(PrivateWorkspace));
  const nav = ui.querySelector<HTMLElement>(".private-sidebar")!;
  return {
    ui, nav, comparisons, unexpected, http,
    press: (text: string) => click(button(ui, text)),
    select: (label: string, value: string) => change(ui.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!, value),
  };
}

function rows(ui: HTMLElement, table: string) {
  return Array.from(ui.querySelectorAll<HTMLTableRowElement>(`[aria-label="${table}"] tbody tr`),
    row => Array.from(row.cells, cell => cell.textContent));
}

async function typeInto(field: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("私人工作台 · 只读样本与专题", () => {
  it("16 行分别取最新月，统一月不借值，零与缺前月分别显示", async () => {
    const { ui, select } = await workspace();
    const read = () => rows(ui, "16 项核心月度指标概览表");
    expect(read()).toHaveLength(16);
    expect(read()[0].slice(3, 8)).toEqual(["2001-03", "0", "2001-02", "—", "%"]);
    expect(read()[1].slice(3, 8)).toEqual(["2001-02", "1", "2001-01", "1", "pp"]);
    await select("月度概览观察月选择", "2001-02");
    expect(read().map(row => row[3])).toEqual(Array(16).fill("2001-02"));
    expect(read()[0].slice(3, 7)).toEqual(["2001-02", "—", "2001-01", "1"]);
    await select("月度概览观察月选择", "");
    expect(read()[0][4]).toBe("0");
  });

  it("切月时不展示旧切片，请求失败后也不能借用上次结果", async () => {
    const { ui, http, select } = await workspace();
    const late = Promise.withResolvers<Response>();
    http.mockReturnValueOnce(late.promise);
    await select("月度概览观察月选择", "2001-02");
    expect(rows(ui, "16 项核心月度指标概览表")).toHaveLength(0);
    await act(async () => late.resolve(new Response(null, { status: 503 })));
    expect(ui.querySelector("[role=alert]")).toBeTruthy();
    expect(rows(ui, "16 项核心月度指标概览表")).toHaveLength(0);
  });

  it("目录按原始、派生、频率、专题和关键词交叉筛选", async () => {
    const { ui, select, press } = await workspace();
    const read = () => rows(ui, "私人指标目录表");
    await press("派生指标（");
    expect(read().map(row => row.slice(0, 3))).toEqual([["合成差值d", "派生", "月频"]]);
    await press("原始指标（");
    expect(read().map(row => row[1])).toEqual(Array(16).fill("原始"));
    await select("按频率筛选", "Q");
    await select("按专题筛选", "china_macro");
    expect(read().map(row => row[0])).toEqual(["合成季列q"]);
    await select("按频率筛选", "");
    await typeInto(ui.querySelector<HTMLInputElement>('input[type="search"]')!, "月 列");
    expect(read().map(row => row[0])).toEqual(["合成月列m"]);
  });

  it("桌面与手机导航对应全部 12 项，切换后清空明细、旧口径和检索状态", async () => {
    const { ui, nav, press, select } = await workspace();
    expect(nav.querySelectorAll("button")).toHaveLength(12);
    expect(ui.querySelectorAll('select[aria-label="切换私人研究专题"] option')).toHaveLength(12);
    await press("派生指标（");
    await press("合成差值");
    expect(ui.querySelector(".private-detail-panel")).toBeTruthy();
    for (const { id, title, caveat } of privateTopics.slice(1)) {
      await select("切换私人研究专题", id);
      expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe(title);
      expect(ui.querySelector(".private-detail-panel")).toBeNull();
      if (id === "comparison") expect(ui.textContent).toContain("多指标历史对比");
      else if (id === "econometrics") expect(ui.textContent).toContain("尚未载入私人建模样本");
      else {
        expect(ui.textContent?.match(/模拟口径 \w+/g)).toEqual([`模拟口径 ${id}`]);
        if (id !== "business_cycle") expect(ui.textContent).toContain(caveat);
        if (id === "fiscal_property") expect(ui.textContent).toContain("累计同比不能直接相减");
      }
    }
    await click(button(nav, "月度概览"));
    expect(rows(ui, "私人指标目录表")).toHaveLength(17);
  });

  it.each([monthly, quarter])("$frequency 明细保留缺发布日期、实际观察行并在缺期处断线", async meta => {
    const { ui, press } = await workspace();
    await press(meta.name);
    const panel = ui.querySelector<HTMLElement>(".private-detail-panel")!;
    expect(panel.textContent).toContain("缺少发布日期，仅供事后研究");
    expect(panel.textContent).toContain(detail(meta).gaps.missingPeriods[0]);
    const history = rows(panel, meta.name + "逐期观测明细");
    expect(history).toHaveLength(2);
    expect(history[0]).toEqual([meta.lastPeriod, "—", "0", "—", "missing"]);
    expect(chart(panel, meta.name + "历史走势")).toMatchObject({
      xAxis: { data: [meta.firstPeriod, "缺期断开", meta.lastPeriod] },
      series: [{ type: "line", connectNulls: false, data: [1, null, 0] }],
    });
  });

  it("明细换区间失败不回显旧图表，也不能将旧数据导出或送入计量", async () => {
    const { ui, http, press } = await workspace();
    await press(monthly.name);
    const panel = ui.querySelector<HTMLElement>(".private-detail-panel")!;
    expect(panel.querySelector("[role=img]")).toBeTruthy();
    await typeInto(panel.querySelector<HTMLInputElement>('input[aria-label="起始观察期"]')!, "2001-02");
    http.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await press("筛选区间");
    expect(panel.querySelector("[role=alert]")).toBeTruthy();
    expect(panel.querySelector("table, [role=img]")).toBeNull();
    expect(panel.textContent).not.toMatch(/导出私人 CSV|送入计量分析/);
  });

  it("明细日历重叠口径和月中截止日贯穿导出、单列重载与多列重载", async () => {
    const { ui, press, select, http, comparisons } = await workspace();
    const range = { cutoffMode: "calendar_period_overlap", end: "2025-03-14" };
    const requests = () => http.mock.calls.filter(([url]) => url.startsWith("/api/private/series?"))
      .map(([url]) => Object.fromEntries(new URL(url, location.origin).searchParams));
    await press(monthly.name);
    expect(requests()).toEqual([{ code: "m" }]);
    await select("明细样本截止口径", range.cutoffMode);
    await typeInto(ui.querySelector<HTMLInputElement>('[aria-label="结束观察期"]')!, range.end);
    await press("筛选区间");
    expect(requests().at(-1)).toEqual({ code: "m", ...range });
    await download(ui, "导出私人 CSV");
    expect(JSON.parse(String(http.mock.calls.at(-1)![1].body))).toEqual({ codes: ["m"], align: "exact", ...range });
    await press("送入计量分析");
    expect(ui.querySelector<HTMLSelectElement>('[aria-label="入模样本截止口径"]')?.value).toBe(range.cutoffMode);
    const count = requests().length;
    await press("载入所选指标建模");
    expect(requests().slice(count)).toEqual([{ code: "m", ...range }]);
    await select("添加私人建模指标", "q");
    await select("入模对齐方式", "monthly_eom");
    await press("载入所选指标建模");
    expect(comparisons.at(-1)).toMatchObject({ codes: ["m", "q"], ...range });
    expect(ui.querySelector(".private-source-strip")?.textContent).toContain("日历期间重叠");
  });

  it("对比切回严格口径会重新取数，原值与变换导出分开传参", async () => {
    const { ui, press, select, http, comparisons } = await workspace();
    await press("利率与信用利差");
    await press("合成月季比较");
    await select("对比样本截止口径", "calendar_period_overlap");
    await press("基期 = 100");
    await download(ui, "导出原值对比 CSV");
    await download(ui, "导出当前变换 CSV");
    const raw = {
      codes: ["m", "q"], align: "monthly_eom", cutoffMode: "calendar_period_overlap",
      eomMode: "independent_eom", excludeIncompleteMonth: false,
    };
    expect(http.mock.calls.filter(([url]) => url === "/api/private/export")
      .map(([, init]) => JSON.parse(String(init.body)))).toEqual([
      raw, { ...raw, normalize: true, transform: "index100", baseMode: "first_valid" },
    ]);
    const late = Promise.withResolvers<Response>();
    http.mockReturnValueOnce(late.promise);
    await select("对比样本截止口径", "strict_obs_date");
    expect(rows(ui, "多指标对齐明细表")).toHaveLength(0);
    const [url, init] = http.mock.calls.at(-1)!;
    expect(url).toBe("/api/private/compare");
    const strict = JSON.parse(String(init.body));
    expect(strict.cutoffMode ?? "strict_obs_date").toBe("strict_obs_date");
    expect(comparisons.map(c => c.cutoffMode ?? "strict_obs_date")).toEqual([
      "strict_obs_date", "calendar_period_overlap", "calendar_period_overlap",
    ]);
    await act(async () => late.resolve(Response.json({ ...comparison(strict), cutoffMode: "strict_obs_date" })));
    expect(rows(ui, "多指标对齐明细表")).toHaveLength(3);
    expect(ui.querySelector("[role=alert]")).toBeNull();
  });

  it("旧响应不伪造快照提取时间，口径冲突禁止入模", () => {
    const legacy = toPrivateWorkbenchSource(detail(monthly));
    expect(legacy.data.metadata?.retrievedAt).toBeNull();
    expect(legacy.data.metadata?.parameters).not.toHaveProperty("extractedAt");
    expect(() => toPrivateWorkbenchSource({ ...detail(monthly), cutoffMode: "strict_obs_date" },
      undefined, { cutoffMode: "calendar_period_overlap" })).toThrow("截止口径");
  });

  it.each(["导出私人 CSV", "导出对比 CSV"])("%s 请求未返回时离开专题，迟到的数据不能触发下载", async action => {
    const { ui, http, press } = await workspace();
    const save = vi.fn(() => "blob:test");
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = save;
      static revokeObjectURL = vi.fn();
    });
    if (action === "导出私人 CSV") await press(monthly.name);
    else {
      await press("利率与信用利差");
      await press("合成月季比较");
    }
    const late = Promise.withResolvers<Response>();
    http.mockReturnValueOnce(late.promise);
    await press(action);
    const [path, init] = http.mock.calls.at(-1)!;
    expect(path).toBe("/api/private/export");
    await press("经济周期");
    expect(init.signal?.aborted).toBe(true);
    await act(async () => late.resolve(new Response("", { headers: { "Content-Type": "text/csv" } })));
    expect(save).not.toHaveBeenCalled();
    expect(ui.querySelector("[role=alert]")).toBeNull();
  });

  it.each(["概览快速建模", "所选指标建模"])("%s 未返回时切换专题，取消请求并忽略迟到模型源", async origin => {
    const { ui, nav, http, select, press } = await workspace();
    const direct = origin === "概览快速建模";
    if (!direct) {
      await click(button(nav, "计量分析"));
      await select("添加私人建模指标", "m");
      await select("添加私人建模指标", "q");
    }
    const late = Promise.withResolvers<Response>();
    http.mockReturnValueOnce(late.promise);
    await press(direct ? "建模" : "载入所选指标建模");
    const request = http.mock.calls.at(-1)!;
    expect(request[0]).toContain(direct ? "/series?" : "/compare");
    await click(button(nav, "经济周期"));
    expect(request[1].signal?.aborted).toBe(true);
    await act(async () => late.resolve(Response.json(direct
      ? detail(monthly) : comparison({ codes: ["m", "q"], align: "monthly_eom" }))));
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe("经济周期");
    await click(button(nav, "计量分析"));
    expect(ui.textContent).toContain("尚未载入私人建模样本");
    expect(ui.querySelector(".private-model-stage")).toBeNull();
  });

  it("一键推荐转入多指标对比，按月末、精确观察期和独立轴展示不同结果与口径", async () => {
    const { ui, nav, press, select, comparisons } = await workspace();
    await click(button(nav, "利率与信用利差"));
    await press("合成月季比较");
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe("多指标对比");
    expect(comparisons[0]).toMatchObject({ codes: ["m", "q"], align: "monthly_eom", normalize: false });
    expect(ui.querySelector('[role="note"]')?.textContent).toContain("不同单位不能直接相减");
    expect(rows(ui, "多指标对齐明细表")).toEqual([
      ["2001-09", "—", "0"], ["2001-03", "0", "1"], ["2001-01", "1", "—"],
    ]);
    expect(chart(ui, "私人多指标对比图")).toMatchObject({
      xAxis: { data: ["2001-01", "缺期断开", "2001-03", "缺期断开", "2001-09"] },
      series: [{ data: [1, null, 0, null, null] }, { data: [null, null, 1, null, 0] }],
    });
    await select("混频对齐规则", "exact");
    expect(ui.querySelector('[role="note"]')?.textContent).toContain("混频序列没有完全相同的有效观察期");
    expect(chart(ui, "私人多指标对比图")).toMatchObject({
      xAxis: { data: ["2001-01", "2001-Q1", "2001-03", "2001-Q3"] },
      series: [{ data: [1, null, 0, null], connectNulls: false }, { data: [null, 1, null, 0], connectNulls: false }],
    });
    await press("将当前对齐数据送入计量分析");
    expect(ui.querySelector("[role=alert]")?.textContent).toContain("观察期格式不同");
    await select("混频对齐规则", "raw_overlay");
    expect(ui.querySelector("[role=alert]")).toBeNull();
    expect(comparisons.map(request => request.align)).toEqual(["monthly_eom", "exact", "raw_overlay"]);
    expect(ui.querySelectorAll(".private-overlay-chart")).toHaveLength(2);
    expect(rows(ui, "多指标对齐明细表")).toHaveLength(0);
    expect(chart(ui, "合成季列独立轴走势")).toMatchObject({
      xAxis: { data: [quarter.firstPeriod, "缺期断开", quarter.lastPeriod] },
      series: [{ data: [1, null, 0], connectNulls: false }],
    });
    await click(button(ui.querySelectorAll<HTMLElement>(".private-overlay-grid section")[1], "单列送入计量"));
    expect(ui.querySelector(".private-source-strip strong")?.textContent).toBe(quarter.name);
  });

  it("标准化由服务端完成，月末对齐后两列均能送入计量，切走不保留模型源", async () => {
    const { ui, nav, comparisons, press } = await workspace();
    await press("利率与信用利差");
    await press("合成月季比较");
    await press("基期 = 100");
    expect(comparisons.at(-1)).toMatchObject({ align: "monthly_eom", normalize: true });
    expect(rows(ui, "多指标对齐明细表")[1]).toEqual(["2001-03", "0", "100"]);
    await press("将当前对齐数据送入计量分析");
    expect(ui.querySelector(".private-source-strip")?.textContent).toContain("3 期 × 2 列");
    await click(button(nav, "月度概览"));
    await click(button(nav, "计量分析"));
    expect(ui.textContent).toContain("尚未载入私人建模样本");
  });

  it("重新对齐期间移除旧数据表和送入计量入口", async () => {
    const { ui, http, press, select } = await workspace();
    await press("利率与信用利差");
    await press("合成月季比较");
    expect(ui.textContent).toContain("将当前对齐数据送入计量分析");
    const late = Promise.withResolvers<Response>();
    http.mockReturnValueOnce(late.promise);
    await select("混频对齐规则", "exact");
    expect(rows(ui, "多指标对齐明细表")).toHaveLength(0);
    expect(ui.textContent).not.toContain("将当前对齐数据送入计量分析");
    await act(async () => late.resolve(Response.json(comparison({ codes: ["m", "q"], align: "exact" }))));
    expect(ui.textContent).toContain("将当前对齐数据送入计量分析");
  });

  it("事后经济周期保留空值行，仅以完整动量点绘制零轴象限和最近一期", async () => {
    const { ui, press } = await workspace();
    await press("经济周期");
    expect(ui.textContent).toContain("point_in_time_ready = 0");
    expect(ui.textContent).toContain("不得视作实时历史可见信号");
    expect(rows(ui, "经济周期轨迹表")[1].slice(0, 3)).toEqual(["2001-02", "—", "—"]);
    expect(chart(ui, "经济增长与通胀动量象限轨迹图")).toMatchObject({
      xAxis: { type: "value", name: "增长动量" }, yAxis: { type: "value", name: "通胀动量" },
      series: [
        { type: "line", data: [[2, -1], [-2, 1]] },
        { type: "scatter", markLine: { data: [{ xAxis: 0 }, { yAxis: 0 }] } },
        { name: "最新一期", data: [{ name: "2001-03", value: [-2, 1, "滞胀"] }] },
      ],
    });
  });

  it.each([true, false])("真实 ModelPanel 仅将私人列交给独立线程，不碰公开传数；运行中退出终止 Worker（BroadcastChannel=%s）", async channel => {
    vi.stubGlobal("BroadcastChannel", channel ? class { postMessage() {} close() {} } : undefined);
    // Node may expose its own Storage constructor instead of the jsdom one.
    vi.stubGlobal("sessionStorage", jsdom.window.sessionStorage);
    vi.stubGlobal("localStorage", jsdom.window.localStorage);
    const storage: Storage = jsdom.window.Storage.prototype;
    const pending = "macro-private-logout-pending";
    const signal = "macro-private-visibility-signal";
    sessionStorage.setItem("macro.workbench.csv", "public");
    const read = vi.spyOn(storage, "getItem");
    const write = vi.spyOn(storage, "setItem");
    const remove = vi.spyOn(storage, "removeItem");
    const sent: WorkerRequest[] = [];
    const terminate = vi.fn();
    vi.stubGlobal("Worker", class {
      postMessage(message: WorkerRequest) { sent.push(message); }
      terminate = terminate;
    });
    const { ui, press, unexpected } = await workspace();
    await press("合成差值");
    await press("送入计量分析");
    expect(ui.querySelector(".private-source-strip")?.textContent).toContain("36 期 × 1 列");
    expect(ui.querySelector("#tab-adf")?.getAttribute("aria-selected")).toBe("true");
    await press("运行模型");
    expect(sent.map(message => message.type)).toEqual(["init", "run"]);
    expect(sent[1]).toMatchObject({
      task: "adf", payload: {
        columns: ["d"], values: modelPoints.map(p => [p.value]),
        metadata: { kind: "private", sourceKind: "private", point_in_time: "unverified" },
      },
    });
    expect(terminate).not.toHaveBeenCalled();
    await press("上锁退出");
    expect(terminate).toHaveBeenCalledOnce();
    expect(ui.querySelector(".private-model-stage")).toBeNull();
    expect(unexpected).toEqual([]);
    // Match whole argument tuples, including storage area. No data or token can be appended.
    expect(read).toHaveBeenCalledWith(pending);
    expect(write).toHaveBeenCalledWith(pending, "1");
    expect(remove).toHaveBeenCalledWith(pending);
    read.mock.calls.forEach((args, i) => {
      expect(read.mock.contexts[i]).toBe(sessionStorage);
      expect(args).toStrictEqual([pending]);
    });
    write.mock.calls.forEach((args, i) => {
      if (write.mock.contexts[i] === sessionStorage) {
        expect(args).toStrictEqual([pending, "1"]);
      } else {
        expect(channel).toBe(false);
        expect(write.mock.contexts[i]).toBe(localStorage);
        expect([[signal, "lock"], [signal, "logout_pending"], [signal, "logout_done"]]).toContainEqual(args);
      }
    });
    remove.mock.calls.forEach((args, i) => {
      if (remove.mock.contexts[i] === sessionStorage) {
        expect(args).toStrictEqual([pending]);
      } else {
        expect(channel).toBe(false);
        expect(remove.mock.contexts[i]).toBe(localStorage);
        expect(args).toStrictEqual([signal]);
      }
    });
    if (!channel) {
      expect(write).toHaveBeenCalledWith(signal, "logout_pending");
      expect(write).toHaveBeenCalledWith(signal, "logout_done");
      expect(remove).toHaveBeenCalledWith(signal);
    }
    read.mockRestore();
    expect(sessionStorage.getItem("macro.workbench.csv")).toBe("public");
    expect(sessionStorage.getItem(pending)).toBeNull();
    expect(localStorage.getItem(signal)).toBeNull();
  });
});
