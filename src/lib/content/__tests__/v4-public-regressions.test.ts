// @vitest-environment jsdom
import { spawnSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { readFile, readFileSync } from "node:fs";
import { readFile as readFileAsync } from "node:fs/promises";
import { join } from "node:path";
import { act, createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DataDashboard } from "@/components/data/DataDashboard";
import { Workbench } from "@/components/workbench/Workbench";
import type { OfficialReader } from "@/lib/official/snapshot";
import { ModelRunError, PyodideClient } from "@/lib/pyodide/client";
import { reproductionCode } from "@/lib/pyodide/scripts";
import type { ModelIssue, ModelRequest, ModelResult } from "@/lib/pyodide/types";
import { evaluatePairCorrelation, parseMacroCsv } from "@/lib/quant/csv";
import { annotateDataset, loadMacroDataset, macroDatasets } from "@/lib/quant/datasets";
import { parseDataUrlState, serializeDataQuery } from "@/lib/search/links";
import { button, click, mount } from "./dom";

vi.mock(import("@/components/charts/EChartsClient"), async original => ({
  ...await original(),
  EChartsClient: ({ label, option }) => createElement("div", {
    role: "img", "aria-label": label, "data-chart": JSON.stringify(option),
  }),
}));

const read: OfficialReader = path => readFileAsync(join("public", path));
const datasets = await Promise.all(macroDatasets.map(meta =>
  loadMacroDataset(meta, path => readFileAsync(join("public", path), "utf8"))));

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
});

async function waitFor(page: HTMLElement, selector: string) {
  for (let i = 0; i < 200 && !page.querySelector(selector); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  expect(page.querySelector(selector), page.querySelector('[role="alert"]')?.textContent).toBeTruthy();
}

async function openDashboard(url: string, officialReader = read) {
  history.replaceState(null, "", url);
  const page = await mount(createElement(DataDashboard, { datasets, officialReader }));
  if (url.includes("source=official") && !url.includes("version=nonexistent")) {
    await waitFor(page, ".official-control-panel, .official-alert");
  }
  return page;
}

const spreadCard = (page: HTMLElement) => page.querySelector(".data-cards dd[data-negative]")?.textContent ?? "";

function localPython() {
  return vi.spyOn(PyodideClient.prototype, "run").mockImplementation(async (request: ModelRequest) => {
    const out = spawnSync(process.platform === "win32" ? "python" : "python3", ["-B", "-X", "utf8", "-"], {
      input: reproductionCode(request), encoding: "utf8", timeout: 30_000, maxBuffer: 5_000_000,
    });
    if (out.status !== 0 || out.stderr) throw new Error(out.stderr || out.error?.message);
    const result: ModelResult | ModelIssue = JSON.parse(out.stdout);
    if ("headline" in result) throw new ModelRunError(result);
    return result;
  });
}

describe("V4.1 P01–P04 · 公开看板地址持久化、历史导航与异常恢复", () => {
  it("URL-1: 美债月末 -> 月均 -> 近 1 年，刷新与重开保持 12 期、2025-01..2025-12 与 +64.23 bp", async () => {
    const entry = "/data/?source=official&dataset=us_treasury_history&spread=ust_10y_pct,ust_2y_pct&aggregation=eom";
    const page = await openDashboard(entry);
    expect(spreadCard(page)).toBe("+71.00 bp");

    await click(button(page, "月内有效日均值（mean）"));
    expect(spreadCard(page)).toBe("+64.23 bp");
    await click(button(page, "近 1 年"));

    const savedUrl = window.location.pathname + window.location.search;
    expect(savedUrl).toContain("source=official");
    expect(savedUrl).toContain("dataset=us_treasury_history");
    expect(savedUrl).toContain("aggregation=mean");
    expect(savedUrl).toContain("start=2025-01");
    expect(savedUrl).toContain("end=2025-12");

    // Simulate full browser reload / opening the copied URL in a fresh tab.
    const reloaded = await openDashboard(savedUrl);
    expect(spreadCard(reloaded)).toBe("+64.23 bp");
    expect(reloaded.querySelector<HTMLSelectElement>('[aria-label="起始日期"]')?.value).toBe("2025-01");
    expect(reloaded.querySelector<HTMLSelectElement>('[aria-label="结束日期"]')?.value).toBe("2025-12");
    expect(reloaded.textContent).toContain("12 / 12 期");
  });

  it("URL-2: 从历史美债链接切回教学模拟，删除历史参数且刷新保持教学 +70.0 bp", async () => {
    const entry = "/data/?source=official&dataset=us_treasury_history&spread=ust_10y_pct,ust_2y_pct&aggregation=eom";
    const page = await openDashboard(entry);
    expect(spreadCard(page)).toBe("+71.00 bp");

    await click(button(page, "教学模拟（6 套）"));
    expect(spreadCard(page)).toBe("+70.0 bp");
    const savedUrl = window.location.pathname + window.location.search;
    expect(savedUrl).toContain("source=simulation");
    expect(savedUrl).not.toContain("aggregation");
    expect(savedUrl).not.toContain("asOf");
    expect(savedUrl).not.toContain("definition");

    const reloaded = await openDashboard(savedUrl);
    expect(spreadCard(reloaded)).toBe("+70.0 bp");
    expect(reloaded.textContent).toContain("132 期");
  });

  it("URL-3: 从默认 /data/ 转入历史美债并选月均，刷新保持月均 +64.23 bp（36 期），切月末得 +71.00 bp", async () => {
    const page = await openDashboard("/data/");
    expect(spreadCard(page)).toBe("+70.0 bp");
    await click(button(page, "历史观测（官方试点）"));
    await waitFor(page, ".official-coverage-grid");
    await click(button(page, "月内有效日均值（mean）"));
    expect(spreadCard(page)).toBe("+64.23 bp");

    const savedUrl = window.location.pathname + window.location.search;
    const reloaded = await openDashboard(savedUrl);
    expect(spreadCard(reloaded)).toBe("+64.23 bp");
    expect(reloaded.textContent).toContain("36 / 36 期");
    await click(button(reloaded, "月末最后有效值（eom）"));
    expect(spreadCard(reloaded)).toBe("+71.00 bp");
  });

  it("URL-5: 非法参数、重复字段、未知版本、越界日期均明确提示恢复失败，绝不回退至教学样本", async () => {
    for (const bad of [
      "/data/?source=unknown&dataset=us_treasury_history",
      "/data/?source=official&dataset=us_treasury_history&aggregation=eom&aggregation=mean",
      "/data/?source=official&dataset=us_treasury_history&extra=1",
      "/data/?source=official&dataset=us_treasury_history&version=nonexistent-v99",
      "/data/?source=official&dataset=us_treasury_history&start=2010-01&end=2025-12",
    ]) {
      const page = await openDashboard(bad);
      if (bad.includes("nonexistent-v99") || bad.includes("2010-01")) {
        await waitFor(page, ".official-alert");
      }
      expect(page.querySelector(".official-alert")?.textContent).toContain("无法还原");
      expect(page.querySelector(".data-cards")).toBeNull();
      expect(button(page, "导出 CSV").disabled).toBe(true);
    }
    expect(parseDataUrlState("?source=simulation&dataset=us_cn_rates_fx_monthly&aggregation=eom").status).toBe("invalid");
    expect(serializeDataQuery({
      source: "official", dataset: "us_treasury_history", version: "hub-v2-20261229",
      start: "2025-01", end: "2025-12", spread: ["ust_10y_pct", "ust_2y_pct"], unit: "bp", aggregation: "mean",
    })).toBe("/data/?source=official&dataset=us_treasury_history&version=hub-v2-20261229&start=2025-01&end=2025-12&spread=ust_10y_pct%2Cust_2y_pct&unit=bp&aggregation=mean");
  });

  it("URL-6: 历史美债加载尚未完成时切到教学，迟到的官方响应不得覆盖教学状态", async () => {
    const delayed = Promise.withResolvers<Uint8Array>();
    const page = await openDashboard("/data/", async () => delayed.promise);
    await click(button(page, "历史观测（官方试点）"));
    await click(button(page, "教学模拟（6 套）"));
    await act(async () => { delayed.resolve(new Uint8Array(await read("/official/index.json"))); });
    expect(spreadCard(page)).toBe("+70.0 bp");
    expect(window.location.search).toContain("source=simulation");
  });
});

describe("V4.1 P04 / CORR-1 / CORR-2 · 极小样本、零值与无波动相关性护栏", () => {
  it("CORR-1 & URL-4: 中国货币 2025-02-14（2 对）显示样本不足、2026-01-15（3 对非连续）标注仅作描述", async () => {
    const feb14 = await openDashboard("/data/?source=official&dataset=cn_monetary_vintages&definition=m1_2025&asOf=2025-02-14");
    await waitFor(feb14, ".cn-vintage-board");
    const corrCardFeb = feb14.querySelectorAll(".data-cards > div")[2]!;
    expect(corrCardFeb.textContent).toContain("样本不足");
    expect(corrCardFeb.textContent).not.toContain("+1.000");
    expect(feb14.querySelector(".data-ranking")?.textContent).toContain("不纳入相关性排名");
    const heatmapFeb = JSON.parse(
      feb14.querySelector<HTMLElement>('[aria-label*="皮尔逊相关系数热力图"]')!.dataset.chart!,
    );
    const offDiagFeb = heatmapFeb.series[0].data.filter((d: { value: [number, number, number] }) => d.value[0] !== d.value[1]);
    expect(offDiagFeb.every((d: { label: { formatter: string } }) => d.label.formatter === "样本不足")).toBe(true);

    // Switch asOf to 2026-01-15 (3 non-contiguous pairs, 10 months gap) -> shows +0.999 with "仅作描述".
    await click(button(feb14, "2026-01-15"));
    expect(window.location.search).toContain("asOf=2026-01-15");
    const corrCardJan = feb14.querySelectorAll(".data-cards > div")[2]!;
    expect(corrCardJan.textContent).toContain("+0.999");
    expect(corrCardJan.textContent).toContain("仅作描述");
    expect(corrCardJan.textContent).toContain("n = 3 对");
    expect(feb14.querySelector(".data-ranking")?.textContent).toContain("仅作描述");
    expect(button(feb14, "送入计量工作台").disabled).toBe(true);
  });

  it("CORR-2: 零值计入有效配对、空值与单边缺失不计入、常数列返回无波动", () => {
    const rows = [
      { date: "2024-01", values: { a: 0, b: 1, c: 5 } },
      { date: "2024-02", values: { a: 1, b: 2, c: 5 } },
      { date: "2024-03", values: { a: 2, b: 4, c: 5 } },
      { date: "2024-04", values: { a: null, b: 5, c: 5 } },
    ];
    expect(evaluatePairCorrelation(rows, "a", "b", true)).toMatchObject({ n: 3, show: true, status: "descriptive", label: "仅作描述" });
    expect(evaluatePairCorrelation(rows, "a", "c", true)).toMatchObject({ n: 3, show: false, r: null, status: "constant", label: "无波动" });
    expect(evaluatePairCorrelation(rows.slice(0, 2), "a", "b", true)).toMatchObject({ n: 2, show: false, r: null, status: "insufficient", label: "样本不足" });
  });
});

describe("V4.1 P05 / MODEL-2 · 自动 VAR 遇单整阶数未定默认暂停，显式确认后进探索模式", () => {
  const python = ["python", "python3"].find(cmd => spawnSync(cmd, ["-c", "import statsmodels.api, pandas, scipy, numpy"], { timeout: 30_000 }).status === 0);

  it.skipIf(!python)("MODEL-2: us_10y + us_cpi_yoy 默认暂停 IRF，可返回 ADF 或显式开启探索性 VAR", async () => {
    localPython();
    const rawDatasets = macroDatasets.map(meta => annotateDataset(
      parseMacroCsv(readFileSync(join("public", meta.path), "utf8")), meta,
    ));
    window.history.replaceState(null, "", "/workbench/?task=coint_var");
    const ui = await mount(createElement(Workbench, { datasets: rawDatasets }));

    // Select us_10y and us_cpi_yoy (uncheck cn_10y & usdcny, check us_cpi_yoy).
    const boxes = Object.fromEntries(
      Array.from(ui.querySelectorAll(".wb-group label")).map(el => [el.textContent!.trim(), el.querySelector("input")!]),
    );
    await click(boxes["us_cpi_yoy"]);
    await click(boxes["cn_10y"]);
    await click(boxes["usdcny"]);
    await click(button(ui, "运行模型"));

    // Automatic VAR MUST pause with no IRF rendered and descriptive OLS only.
    expect(ui.querySelector(".wb-var-gate")?.textContent).toContain("自动 VAR 推断已暂停");
    expect(ui.querySelector(".wb-var-gate")?.textContent).toContain("us_cpi_yoy");
    expect(ui.querySelector(".wb-equation")?.textContent).toContain("描述性水平 OLS（非协整推断）");
    expect(ui.querySelector('[aria-label="协整检验判定摘要"]')).toBeNull();
    expect(ui.querySelector('[aria-label*=" → "]')).toBeNull();

    // Explicit opt-in runs exploratory VAR and shows permanent caution banner next to IRF.
    await click(button(ui, "继续运行探索性 VAR（仅作描述）"));
    expect(ui.querySelector(".wb-exploratory-warn")?.textContent).toContain("探索性 VAR 模式");
    expect(ui.querySelector(".wb-exploratory-warn")?.textContent).toContain("不代表输入序列已通过单位根检验");
    expect(ui.querySelector('[aria-label="us_10y → us_cpi_yoy"]')).toBeTruthy();
  }, 45_000);
});
