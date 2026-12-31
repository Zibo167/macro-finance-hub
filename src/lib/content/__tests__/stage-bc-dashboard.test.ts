// @vitest-environment jsdom
import { spawnSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { act, createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DataDashboard } from "@/components/data/DataDashboard";
import { Workbench } from "@/components/workbench/Workbench";
import { verifyOfficialUpload } from "@/lib/official/datasets";
import type { OfficialReader } from "@/lib/official/snapshot";
import { restoreDashboardTransfer } from "@/lib/official/transfer";
import { parseMacroCsv } from "@/lib/quant/csv";
import { loadMacroDataset, macroDatasets } from "@/lib/quant/datasets";
import { readMetadata } from "@/lib/quant/metadata";
import { buildSearchCatalog } from "@/lib/search/catalog";
import { button, change, click, download, mount } from "./dom";

// Only replace the canvas renderer. Exercise the real data, chart options and snapshot verification.
vi.mock(import("@/components/charts/EChartsClient"), async original => ({
  ...await original(),
  EChartsClient: ({ option }) => createElement("div", { "data-chart": JSON.stringify(option) }),
}));

const read: OfficialReader = path => readFile(join("public", path));
const datasets = await Promise.all(macroDatasets.map(meta =>
  loadMacroDataset(meta, path => readFile(join("public", path), "utf8"))));
const china = "/data/?source=simulation&dataset=china_credit_macro_monthly&spread=m1_yoy,m2_yoy";
const monetary = "/data/?source=official&dataset=cn_monetary_vintages";
const treasury = "/data/?source=official&dataset=us_treasury_history&spread=ust_10y_pct,ust_2y_pct";
const chinaColumn = "derived_m1_yoy_minus_m2_yoy";
const usColumn = "derived_ust_10y_pct_minus_ust_2y_pct";

beforeEach(() => { vi.stubGlobal("crypto", webcrypto); });

async function waitFor(page: HTMLElement, selector: string) {
  // Flush the file and SubtleCrypto promises within act, including the resulting React updates.
  for (let i = 0; i < 200 && !page.querySelector(selector); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  expect(page.querySelector(selector), page.querySelector('[role="alert"]')?.textContent).toBeTruthy();
}

async function dashboard(url: string, officialReader = read) {
  history.replaceState(null, "", url);
  const page = await mount(createElement(DataDashboard, { datasets, officialReader }));
  if (url.includes("source=official")) await waitFor(page, ".official-control-panel, .official-alert");
  return page;
}

async function navigate(url: string) {
  history.pushState(null, "", url);
  await act(async () => {
    window.dispatchEvent(new CustomEvent("macro:navigate", { detail: { search: location.search } }));
  });
}

const card = (page: HTMLElement) => page.querySelector(".data-cards dd[data-negative]")!.textContent;
const checkbox = (page: HTMLElement) => page.querySelector<HTMLInputElement>(".data-transfer-check input")!;
const exportCsv = (page: HTMLElement) => download(page, "导出 CSV");

function chart(page: HTMLElement, selector = ".spread-plot"): {
  xAxis: { data: string[] };
  series: { connectNulls: boolean; data: (number | null)[] }[];
} {
  return JSON.parse(page.querySelector(selector + " [data-chart]")!.getAttribute("data-chart")!);
}

async function send(page: HTMLElement, csv: string) {
  const original = window;
  const assign = vi.fn();
  vi.stubGlobal("window", Object.create(original, { location: { value: { assign } } }));
  try {
    await click(button(page, "送入计量工作台"));
    expect(assign).toHaveBeenCalledWith("/workbench/?from=data");
  } finally {
    vi.stubGlobal("window", original);
  }
  const message = sessionStorage.getItem("macro.workbench.csv")!;
  expect(JSON.parse(message).csv).toEqual(csv);
  return (await restoreDashboardTransfer(message, datasets, read)).data;
}

async function upload(page: HTMLElement, name: string, csv: string) {
  const input = page.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([csv], name)] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await waitFor(page, ".data-feedback");
  expect(page.querySelector(".data-feedback strong")?.textContent).toBe(name);
  expect(page.querySelector(".meta-drawer [data-kind=upload]")?.textContent).toBe("用户导入");
}

function verifyScript(page: HTMLElement, csv: string, column: string) {
  const { rows } = parseMacroCsv(csv);
  const { metadata } = readMetadata(csv);
  const values = rows.map(row => [row.date, row.values[column]] as const);
  const input = page.querySelector("#spread code")!.textContent;
  const result = spawnSync(process.platform === "win32" ? "python" : "python3", ["-B", "-X", "utf8", "-"], {
    input, encoding: "utf8", timeout: 15_000,
  });
  expect(result.status, result.stderr || result.error?.message).toBe(0);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toEqual({
    metadata, values, latest: values.findLast(([, value]) => value !== null)?.[1] ?? null,
  });
}

describe("D1 / D2 · 直达当前指标、导出、图表与工作台传数", () => {
  it("异量纲深链禁用差值，显式定义后须手选入模并显示风险，重导后可撤销", async () => {
    const url = "/data/?source=simulation&dataset=us_cn_rates_fx_monthly&spread=cn_10y%2Cusdcny";
    const page = await dashboard(url);
    const blocked = () => {
      expect(card(page)).toContain("已阻止");
      expect(page.querySelector(".spread-plot, #spread code")).toBeNull();
      expect(checkbox(page).disabled).toBe(true);
      expect(checkbox(page).checked).toBe(false);
    };
    blocked();
    const raw = await exportCsv(page);
    expect(parseMacroCsv(raw).metadata?.spread?.sample).toBeNull();
    expect((await send(page, raw)).columns).toEqual(datasets[0].columns);
    const type = async (label: string, value: string) => {
      const input = page.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await type("自定义输出单位", "组合点数");
    await type("自定义经济公式", "cn_10y / usdcny");
    await type("自定义变换说明", "仅作数值差对照");
    await type("自定义风险标记", "量纲不同，仅供探索");
    await click(button(page, "确认启用显式自定义组合"));
    blocked();
    expect(page.textContent).toContain("当前仅计算 cn_10y - usdcny");
    await type("自定义经济公式", "cn_10y - usdcny");
    await click(button(page, "确认启用显式自定义组合"));
    expect(checkbox(page).disabled).toBe(false);
    await click(checkbox(page));
    const csv = await exportCsv(page);
    const custom = await send(page, csv);
    const column = "derived_cn_10y_minus_usdcny";
    expect(custom.columns).toContain(column);
    history.replaceState(null, "", "/workbench/?from=data");
    const lab = await mount(createElement(Workbench, { datasets }));
    const target = lab.querySelector<HTMLSelectElement>(".wb-field select")!;
    expect(target.value).toBe("us_10y");
    expect(lab.textContent).not.toContain("自定义异量纲派生变量风险标记");
    await change(target, column);
    expect(lab.querySelector(".wb-callout-warn[role=note]")?.textContent)
      .toMatch(/自定义异量纲派生变量风险标记.*cn_10y - usdcny.*量纲不同，仅供探索/);
    await upload(page, "custom.csv", csv);
    await click(button(page, "撤销自定义定义"));
    blocked();
    expect(parseMacroCsv(await exportCsv(page)).columns).toEqual(datasets[0].columns);
  });

  it("逐条打开数据集和派生指标链接，当前选项和实际导出与链接一致", async () => {
    const links = buildSearchCatalog([]).filter(item => item.type === "dataset" || item.type === "indicator");
    expect(links).toHaveLength(12);
    const page = await dashboard("/data/");
    for (const { href } of links) {
      const params = new URL(href, location.origin).searchParams;
      await navigate(href);
      if (params.get("source") === "official") {
        await waitFor(page, ".official-control-panel");
        if (params.get("dataset") === "cn_monetary_vintages") {
          expect(page.querySelector(".official-prompt-box")).toBeTruthy();
          expect(button(page, "导出 CSV").disabled).toBe(true);
          expect(button(page, "新口径含回溯").getAttribute("aria-pressed")).toBe(String(params.has("definition")));
          continue;
        }
      }
      const meta = readMetadata(await exportCsv(page)).metadata!;
      expect(meta.sourceKind).toBe(params.get("source"));
      expect(meta.parameters.dataset).toBe(params.get("dataset"));
      const pair = ["指标 A", "指标 B"].map(label =>
        page.querySelector<HTMLSelectElement>('[aria-label="' + label + '"]')!.value);
      expect(pair).toEqual([meta.spread!.left, meta.spread!.right]);
      if (params.has("spread")) expect(pair.join(",")).toBe(params.get("spread"));
    }
  }, 15_000);

  it("中国教学样本默认 8 列，勾选后 9 列，切换显示单位不改变原始两列", async () => {
    const page = await dashboard(china);
    await click(button(page, "近 3 年"));
    expect(page.querySelector("#spread h2")?.textContent).toBe("增速差与负值区间");
    expect(checkbox(page).checked).toBe(false);
    const raw = await send(page, await exportCsv(page));
    expect(raw.metadata).toMatchObject({
      sourceKind: "simulation", sample: { start: "2023-01", end: "2025-12", count: 36 },
    });
    expect(raw.columns).toHaveLength(8);
    expect(raw.rows.at(-1)?.values).toMatchObject({ m1_yoy: 5.11, m2_yoy: 8.66 });
    await click(checkbox(page));
    for (const [unit, multiplier, text] of [
      ["百分点", 1, "−3.55 个百分点"], ["bp", 100, "−355 bp"], ["百分点", 1, "−3.55 个百分点"],
    ] as const) {
      await click(button(page, unit));
      expect(card(page)).toBe(text);
      const csv = await exportCsv(page);
      const data = await send(page, csv);
      expect(data.columns).toEqual([...raw.columns, chinaColumn]);
      expect(data.metadata?.spread).toMatchObject({ columnId: chinaColumn, multiplier });
      expect(data.metadata?.inputVersions).toEqual(raw.metadata?.inputVersions);
      expect(data.rows).toEqual(raw.rows.map(({ date, values }) => ({
        date, values: { ...values, [chinaColumn]: (values.m1_yoy! - values.m2_yoy!) * multiplier },
      })));
      expect(chart(page).series[0].data).toEqual(data.rows.map(r => r.values[chinaColumn]));
      verifyScript(page, csv, chinaColumn);
    }
  });

  it("同页从教学剪刀差切至官方再切回，两套 2025-12 数据与来源隔离", async () => {
    const page = await dashboard(china);
    expect(card(page)).toBe("−3.55 个百分点");
    await click(checkbox(page));
    await navigate(monetary + "&definition=m1_2025&asOf=2026-01-15&spread=cn_m1_yoy,cn_m2_yoy");
    await waitFor(page, ".cn-vintage-board");
    expect(checkbox(page).checked).toBe(false);
    expect(card(page)).toMatch(/^−4\.70? 个百分点$/);
    expect(readMetadata(await exportCsv(page)).metadata?.sourceKind).toBe("official");
    await navigate(china);
    expect(card(page)).toBe("−3.55 个百分点");
    expect(readMetadata(await exportCsv(page)).metadata?.sourceKind).toBe("simulation");
  });

  it("后完成的上传不能覆盖随后打开的同页深链", async () => {
    const page = await dashboard("/data/", async () => { throw new Error("离线"); });
    const input = page.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File([], "slow.csv");
    let finish!: (text: string) => void;
    const pending = new Promise<string>(resolve => { finish = resolve; });
    vi.spyOn(file, "text").mockReturnValue(pending);
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await navigate(china);
    await act(async () => { finish("date,x,y\n2025-11,1,2\n2025-12,3,4"); });
    expect(page.querySelector(".data-feedback")).toBeNull();
    expect(card(page)).toBe("−3.55 个百分点");
  });

  it("US1–US2 · 逐月复核月末和有效日均值，图、表、CSV、传数与 Python 一致", async () => {
    const page = await dashboard("/data/");
    expect(card(page)).toBe("+70.0 bp");
    await click(button(page, "历史观测（官方试点）"));
    await waitFor(page, ".official-coverage-grid");
    const coverage = page.querySelector(".official-coverage-grid")!.textContent;
    expect(page.textContent).toMatch(/实收截至 2025-12-31，共 36 个月.*静态人工核验快照.*计划/);
    expect(coverage).toMatch(/749 对 \/ 36 个月.*2023: 250.*2024: 250.*2025: 249/);
    expect(coverage).toContain("22 个有效日 · 末日 2025-12-31");
    expect(coverage).toContain("末日 2Y 3.47% / 10Y 4.18%");
    await click(checkbox(page));
    for (const [aggregation, text, latest] of [
      ["eom", "+71.00 bp", 71], ["mean", "+64.23 bp", 1413 / 22],
    ] as const) {
      await click(button(page, aggregation));
      expect(card(page)).toBe(text);
      const csv = await exportCsv(page);
      const data = await send(page, csv);
      expect(data.metadata).toMatchObject({
        sourceKind: "official", aggregation, validCount: 749, lastPairDate: "2025-12-31",
        spread: { columnId: usColumn, aggregation, unit: "bp", multiplier: 100 },
      });
      expect(data.rows.at(-1)?.values[usColumn]).toBe(latest);
      expect(data.rows).toHaveLength(36);
      const spread = chart(page).series[0].data;
      const [tenSeries, twoSeries] = chart(page, ".series-plot").series;
      data.rows.forEach(({ values }, i) => {
        const pairs = data.metadata!.coverage![i].pairs!;
        const days = aggregation === "eom" ? pairs.slice(-1) : pairs;
        const mean = (field: 1 | 2) => days.reduce((sum, pair) => sum + pair[field], 0) / days.length;
        expect(tenSeries.data[i]).toBe(values.ust_10y_pct);
        expect(twoSeries.data[i]).toBe(values.ust_2y_pct);
        expect(values.ust_10y_pct).toBeCloseTo(mean(1), 10);
        expect(values.ust_2y_pct).toBeCloseTo(mean(2), 10);
        expect(spread[i]).toBe(values[usColumn]);
        expect(spread[i]).toBeCloseTo((mean(1) - mean(2)) * 100, 10);
      });
      verifyScript(page, csv, usColumn);
    }
    await click(button(page, "教学模拟（6 套）"));
    expect(card(page)).toBe("+70.0 bp");
    expect(checkbox(page).checked).toBe(false);
    expect(readMetadata(await exportCsv(page)).metadata?.sourceKind).toBe("simulation");
    await click(button(page, "历史观测（官方试点）"));
    expect(card(page)).toBe("+64.23 bp");
    await click(button(page, "月末最后有效值"));
    expect(card(page)).toBe("+71.00 bp");
  });
});

describe("CN1–CN3 · 北京时间日终视图", () => {
  it.each(["", "&asOf=2026-01-15", "&definition=m1_2025&spread=cn_m1_yoy,cn_m2_yoy"])(
    "缺少日期或口径时仅显示提示（%s）", async query => {
      const page = await dashboard(monetary + query);
      expect(page.querySelector(".official-prompt-box")?.textContent).toContain("请先确认");
      expect(page.querySelector(".cn-vintage-card, .data-cards, #spread")).toBeNull();
      expect(button(page, "导出 CSV").disabled).toBe(true);
    },
  );

  it("清空日终截止日立即撤下数据、图表与脚本，停止导出修订数据", async () => {
    const page = await dashboard(monetary + "&definition=m1_2025&asOf=2026-01-15");
    expect(page.querySelectorAll('.cn-vintage-card[data-available="true"]')).toHaveLength(3);
    const input = page.querySelector<HTMLInputElement>('input[type="date"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "");
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(page.querySelector(".official-prompt-box")?.textContent).toContain("请先确认");
    expect(page.querySelector(".cn-vintage-card, .data-cards, #spread")).toBeNull();
    expect(button(page, "导出 CSV").disabled).toBe(true);
  });

  it.each([
    ["2025-02-13", [null, null, null]],
    ["2025-02-14", [-6.1, -6.6, null]],
    ["2025-12-31", [-6.1, -6.6, null]],
    ["2026-01-15", [-6.1, -6.6, -4.7]],
  ] as const)("%s · 先按可见日筛选再配对，图表断开且不可传数", async (date, expected) => {
    const page = await dashboard(monetary);
    await click(button(page, date));
    await click(button(page, "原口径（legacy）"));
    const values = () => [...page.querySelectorAll(".cn-vintage-card")].map(item => {
      const number = item.querySelector("dd[data-negative] strong")?.textContent;
      return number ? Number(number.replace("−", "-")) : null;
    });
    expect(values()).toEqual([-8.7, null, null]);
    expect(page.querySelector(".cn-counterexample")).toBeNull();
    expect(button(page, "送入计量工作台").disabled).toBe(true);
    await click(button(page, "新口径含回溯"));
    expect(values()).toEqual(expected);
    const cards = page.querySelectorAll(".cn-vintage-card");
    expect(page.querySelector(".cn-vintage-summary")?.textContent).toMatch(/7 条版本事实.*3 个非连续观察月/);
      if (date === "2025-02-14") {
        expect(page.textContent).toMatch(/共 3 行观测.*有效成对样本不足 3 对（n = 2）.*时间断点（缺 10 个月）/);
        expect(page.textContent).not.toContain("极小样本（n = 3）");
        expect(page.querySelector(".cn-vintage-summary")?.textContent).toContain("静态试点");
      }
    expect(page.querySelector(".cn-break-notice")?.textContent).toContain("缺失 10 个观察月");
    if (expected[1] !== null) {
      expect(cards[1].textContent).toMatch(/较可比上月变化（同口径）−0\.5 个百分点绝对差距扩大 0\.5 个百分点/);
      expect(cards[1].querySelector(".cn-counterexample")?.textContent).toMatch(/反例.*收窄 2\.1/);
    } else {
      expect(page.querySelector(".cn-counterexample")).toBeNull();
    }
    expect(cards[2].textContent).not.toContain("较可比上月变化");
    if (expected[2] === null) expect(cards[2].textContent).toContain("暂未公布");
    for (const selector of [".series-plot", ".spread-plot"]) {
      const option = chart(page, selector);
      expect(option.xAxis.data).toEqual(["2024-12", "2025-01", "中断（非连续）", "2025-12"]);
      for (const series of option.series) {
        expect(series.connectNulls).toBe(false);
        expect(series.data[2]).toBeNull();
      }
    }
    await click(checkbox(page));
    expect(button(page, "送入计量工作台").disabled).toBe(true);
    const csv = await exportCsv(page);
    const { metadata } = readMetadata(csv);
    const { rows } = parseMacroCsv(csv);
    expect(rows).toHaveLength(3);
    expect(metadata).toMatchObject({
      definition: "m1_2025", timePrecision: "cn_eod", asOf: date, validCount: expected.filter(v => v !== null).length,
    });
    for (const entry of metadata!.coverage!) {
      for (const source of entry.sources!) expect(source.availableBy! <= date).toBe(true);
    }
    const column = "derived_cn_m1_yoy_minus_cn_m2_yoy";
    expect(rows.map(row => row.values[column])).toEqual(expected);
    verifyScript(page, csv, column);
    await click(button(page, "原口径（legacy）"));
    expect(values()).toEqual([-8.7, null, null]);
  });
});

describe("X1 · 看板重新读取下载文件", () => {
  it("中国三期历史导出重导仍断开缺失月份，且不可送入工作台", async () => {
    const page = await dashboard(monetary + "&definition=m1_2025&asOf=2026-01-15");
    await click(checkbox(page));
    const csv = await exportCsv(page);
    const spreadDates = chart(page).xAxis.data;
    await upload(page, "中国货币版本.csv", csv);
    expect(page.querySelector(".upload-verified-note")?.textContent).toContain("用户导入");
    expect(button(page, "送入计量工作台").disabled).toBe(true);
    expect(parseMacroCsv(await exportCsv(page)).rows).toEqual(parseMacroCsv(csv).rows);
    for (const selector of [".series-plot", ".spread-plot"]) {
      const option = chart(page, selector);
      expect(option.xAxis.data).toEqual(spreadDates);
      for (const line of option.series) {
        expect(line.connectNulls).toBe(false);
        expect(line.data[2]).toBeNull();
      }
    }
  });

  it("美债直达链接未勾选时保留月均聚合，导出两列与本地快照核验一致", async () => {
    const page = await dashboard(treasury + "&aggregation=mean");
    expect(card(page)).toBe("+64.23 bp");
    expect(checkbox(page).checked).toBe(false);
    const csv = await exportCsv(page);
    expect(parseMacroCsv(csv).columns).toEqual(["ust_2y_pct", "ust_10y_pct"]);
    expect(readMetadata(csv).metadata?.spread?.aggregation).toBe("mean");
    expect((await verifyOfficialUpload(csv, read)).metadata).toMatchObject({
      sourceKind: "upload", verifiedAgainstSnapshot: true,
    });
    await send(page, csv);
  });

  it.each(["eom", "mean"] as const)("官方 %s 导出带派生列，上传时逐项核验并保留用户身份", async aggregation => {
    const page = await dashboard(treasury + "&aggregation=" + aggregation);
    await click(checkbox(page));
    const csv = await exportCsv(page);
    const original = readMetadata(csv).metadata!;
    await upload(page, "官方导出.csv", csv);
    expect(page.querySelector(".upload-verified-note")?.textContent).toContain("用户导入");
    const reimport = await exportCsv(page);
    const { metadata } = readMetadata(reimport);
    expect(metadata).toMatchObject({
      sourceKind: "upload", aggregation, spread: original.spread, sample: original.sample,
      inputVersions: original.inputVersions, units: original.units, coverage: original.coverage,
    });
    expect(parseMacroCsv(reimport).rows).toEqual(parseMacroCsv(csv).rows);
  });

  it("直达中国模拟页后导入带 bp 派生列的文件，沿用文件单位并可再次勾选", async () => {
    const page = await dashboard(china);
    await click(button(page, "近 3 年"));
    await click(checkbox(page));
    await click(button(page, "bp"));
    const csv = await exportCsv(page);
    await upload(page, "三年剪刀差.csv", csv);
    expect(card(page)).toBe("−355 bp");
    expect(page.querySelector(".upload-claimed-note")?.textContent).toContain("未经核对");
    await click(checkbox(page));
    const reimport = await exportCsv(page);
    expect(parseMacroCsv(reimport).rows).toEqual(parseMacroCsv(csv).rows);
    expect(parseMacroCsv(reimport).columns).toHaveLength(9);
    expect(readMetadata(reimport).metadata?.sourceKind).toBe("upload");
  });

  it("上传 9 列后未勾选也保留全部列，单位往返后图表、传数与 Python 同步", async () => {
    const page = await dashboard("/data/");
    await click(button(page, "中国货币与信用周期"));
    await click(button(page, "近 3 年"));
    await click(checkbox(page));
    const csv = await exportCsv(page);
    await upload(page, "剪刀差.csv", csv);
    const raw = parseMacroCsv(csv);
    expect(checkbox(page).checked).toBe(false);
    for (const [buttonText, unit, value] of [
      ["百分点", "个百分点", -3.55], ["bp", "bp", -355], ["百分点", "个百分点", -3.55],
    ] as const) {
      await click(button(page, buttonText));
      const exported = await exportCsv(page);
      const data = await send(page, exported);
      expect(data.columns).toEqual(raw.columns);
      expect(data.metadata).toMatchObject({
        sourceKind: "upload", units: { [chinaColumn]: unit }, spread: { columnId: chinaColumn, unit },
      });
      expect(data.rows.at(-1)?.values[chinaColumn]).toBe(value);
      expect(chart(page).series[0].data.at(-1)).toBe(value);
      verifyScript(page, exported, chinaColumn);
      expect(page.querySelector('th[title="' + chinaColumn + '"]')?.textContent).toContain("(" + unit + ")");
    }
    await click(button(page, "bp"));
    await click(checkbox(page));
    const bp = await exportCsv(page);
    const data = parseMacroCsv(bp);
    expect(data.columns).toEqual(parseMacroCsv(csv).columns);
    expect(data.metadata?.spread).toMatchObject({ columnId: chinaColumn, multiplier: 100, unit: "bp" });
    expect(data.rows.at(-1)?.values[chinaColumn]).toBe(-355);
    verifyScript(page, bp, chinaColumn);
  });

  it("原始宽表核验一致，伪造同名文件及可信标记仍未经核对", async () => {
    const page = await dashboard("/data/");
    const csv = await readFile("public/official/snapshots/hub-v2-20261229/us/ust_monthly.csv", "utf8");
    await upload(page, "ust_monthly.csv", csv);
    expect(page.querySelector(".upload-verified-note")?.textContent).toContain("hub-v2-20261229");
    expect(page.querySelector(".meta-dl")?.textContent).toContain("已核对快照");
    await click(button(page, "恢复内置数据"));
    const claim = {
      sourceKind: "official", source: "美国财政部", snapshotId: "hub-v2-20261229", verifiedAgainstSnapshot: true,
    };
    const forged = "# macro-finance-v1 " + JSON.stringify(claim) + "\n" + csv.replace("3.47", "3.46");
    await upload(page, "ust_monthly.csv", forged);
    expect(page.querySelector(".upload-claimed-note")?.textContent).toMatch(/美国财政部.*未经核对/);
    expect(page.querySelector(".upload-verified-note")).toBeNull();
    const meta = readMetadata(await exportCsv(page)).metadata!;
    expect(meta.sourceKind).toBe("upload");
    expect(meta.verifiedAgainstSnapshot).not.toBe(true);
  });
});

describe("X2 · 看板快照异常", () => {
  it.each(["stale", "unavailable"])("%s 不使用模拟值填补", async state => {
    const page = await dashboard(treasury, async path => path === "/official/status.json"
      ? new TextEncoder().encode(JSON.stringify({ state, checkedAt: "2026-01-15", error: "更新失败" }))
      : read(path));
    expect(page.querySelector(".official-alert")?.textContent).toContain("更新失败");
    if (state === "stale") {
      expect(page.querySelector(".official-alert")?.textContent).toContain("沿用上次已核验版本");
      expect(card(page)).toBe("+71.00 bp");
      expect(readMetadata(await exportCsv(page)).metadata?.sourceKind).toBe("official");
    } else {
      expect(page.querySelector(".official-alert")?.textContent).toContain("历史观测数据暂缺");
      expect(page.querySelector(".data-cards, .data-transfer, #spread")).toBeNull();
      expect(button(page, "导出 CSV").disabled).toBe(true);
    }
  });
});
