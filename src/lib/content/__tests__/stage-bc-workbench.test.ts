// @vitest-environment jsdom
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { Workbench } from "@/components/workbench/Workbench";
import { officialMeta, treasuryDataset } from "@/lib/official/datasets";
import { loadOfficial } from "@/lib/official/snapshot";
import { createDashboardTransfer } from "@/lib/official/transfer";
import { ModelRunError, PyodideClient } from "@/lib/pyodide/client";
import { reproductionCode } from "@/lib/pyodide/scripts";
import type { ModelIssue, ModelRequest, ModelResult } from "@/lib/pyodide/types";
import { parseMacroCsv, serializeDatasetToCsv } from "@/lib/quant/csv";
import { annotateDataset, macroDatasets } from "@/lib/quant/datasets";
import { button, change, click, mount } from "./dom";

vi.mock(import("@/components/charts/EChartsClient"), async original => ({
  ...await original(), EChartsClient: ({ label }) => createElement("div", { "aria-label": label }),
}));

const datasets = macroDatasets.map(meta => annotateDataset(
  parseMacroCsv(readFileSync(join("public", meta.path), "utf8")), meta,
));
const fixture = (name: string) => readFileSync(join("macro-handoff-v2", "fixtures", name), "utf8");

// Keep the normal client-side snapshot reader and verification path, with local files in place of HTTP.
async function localSnapshot() {
  vi.stubGlobal("fetch", async (path: string) => {
    if (!path.startsWith("/official/")) throw new Error("快照读取越界");
    return { ok: true, arrayBuffer: async () => readFileSync(join("public", path)) };
  });
  vi.stubGlobal("crypto", {
    subtle: { digest: async (name: string, bytes: Uint8Array) => createHash(name).update(bytes).digest() },
  });
  const state = await loadOfficial();
  if (!state.snapshot) throw new Error(state.error);
  return state.snapshot;
}

async function workbench(search = "", transfer?: string) {
  if (transfer) sessionStorage.setItem("macro.workbench.csv", transfer);
  window.history.replaceState(null, "", "/workbench/" + search);
  const ui = await mount(createElement(Workbench, { datasets }));
  const field = (label: string) => {
    const control = Array.from(ui.querySelectorAll("select")).find(el => el.labels?.[0].firstChild?.textContent === label);
    if (!control) throw new Error("找不到设定 " + label);
    return control;
  };
  async function upload(name: string, csv: string) {
    const input = ui.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [{ name, text: async () => csv }] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  }
  return {
    ui, field, upload, press: (text: string) => click(button(ui, text)),
    tab: () => ui.querySelector('[role=tab][aria-selected=true]')?.id,
    source: () => ui.querySelector(".wb-source [role=status]")!.textContent,
    sample: (label: string) => ui.querySelector(`[aria-label="${label}统计"]`)?.textContent,
  };
}

// Execute the exact request assembled by the UI with CPython at the Worker boundary.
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

function checkWideTables(ui: HTMLElement, lastColumns: string[]) {
  const tables = Array.from(ui.querySelectorAll<HTMLElement>('.wb-table[data-sticky-end="true"]'));
  expect(tables).toHaveLength(lastColumns.length);
  tables.forEach((region, i) => {
    expect(region.getAttribute("role")).toBe("region");
    expect(region.tabIndex).toBe(0);
    region.focus();
    expect(document.activeElement).toBe(region);
    expect(region.querySelector("thead th[scope=col]:last-child")?.textContent).toBe(lastColumns[i]);
    const section = region.closest("section")!;
    expect(section.querySelector(".wb-scroll-hint")?.textContent).toContain("左右滑动或方向键");
    expect(section.querySelector(".wb-decision-strip strong")?.textContent).toBeTruthy();
  });
  return tables;
}

describe("C · 工作台直达与取数", () => {
  it.each(["arima", "garch"] as const)("X3 · %s 结果页脚本与实际执行文本一致，换设定清除旧脚本", async task => {
    const run = localPython();
    const { ui, field, press } = await workbench("?task=" + task);
    await change(field("目标变量"), task === "arima" ? "us_cpi_yoy" : "usdcny");
    if (task === "garch") await change(field("序列变换"), "pct_return");
    await press("运行模型");
    expect(ui.querySelector(".wb-issue-card")?.textContent).toBeUndefined();
    const request = run.mock.calls[0][0];
    expect(request.task).toBe(task);
    const details = ui.querySelector<HTMLDetailsElement>(".wb-code")!;
    await click(details.querySelector("summary")!);
    await act(async () => { details.dispatchEvent(new Event("toggle")); });
    expect(details.querySelector("code")!.textContent).toBe(reproductionCode(request));
    if (task === "garch") await change(field("序列变换"), "diff");
    else await change(field("d"), "auto");
    expect(ui.querySelector(".wb-code")).toBeNull();
  }, 35_000);

  it("D2 直达 ARIMA，同页检索和浏览历史更新当前面板", async () => {
    const { tab } = await workbench("?task=arima");
    expect(tab()).toBe("tab-arima");
    for (const task of ["adf", "garch", "coint_var"]) {
      await act(async () => {
        window.dispatchEvent(new CustomEvent("macro:navigate", { detail: { search: "?task=" + task } }));
      });
      expect(tab()).toBe("tab-" + task);
    }
    await act(async () => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(tab()).toBe("tab-arima");
  });

  it("D1a 经看板会话只预选一次第九列，原始两腿和单位不变", async () => {
    const idx = macroDatasets.findIndex(meta => meta.id === "china_credit_macro_monthly");
    const transfer = createDashboardTransfer(macroDatasets[idx], datasets[idx], {
      start: "2023-01", end: "2025-12", includeSpread: true,
    });
    const { source, field, sample } = await workbench("?from=data", transfer);
    const target = field("目标变量");
    expect(source()).toMatch(/教学模拟.*2023-01 至 2025-12.*36 期 × 9 项/);
    expect(target.selectedIndex).toBe(8);
    expect(target.value).toBe("derived_m1_yoy_minus_m2_yoy");
    expect(sample("实际入模样本")).toContain("-3.55个百分点");
    await change(target, "m1_yoy");
    expect(sample("实际入模样本")).toContain("5.11%");
    await change(target, "m2_yoy");
    expect(sample("实际入模样本")).toContain("8.66%");
  });

  it.each(["eom", "mean"] as const)("US2 %s 会话恢复后逐期复核入模派生列与原始两腿", async aggregation => {
    const snapshot = await localSnapshot();
    const data = treasuryDataset(snapshot, aggregation);
    const transfer = createDashboardTransfer(officialMeta(data), data, { includeSpread: true });
    const run = localPython();
    const { field, source, sample, press, ui } = await workbench("?from=data", transfer);
    expect(source()).toMatch(/历史观测.*36 期 × 3 项/);
    expect(field("目标变量").value).toBe("derived_ust_10y_pct_minus_ust_2y_pct");
    expect(sample("实际入模样本")).toContain(aggregation === "eom" ? "71.00bp" : "64.23bp");
    await press("运行模型");
    const request = run.mock.calls[0][0];
    expect(request.payload.metadata).toMatchObject({ aggregation, validCount: 749, lastPairDate: "2025-12-31" });
    expect(request.payload.spreadInputs).toEqual(snapshot.months.map(m => [m[aggregation].ten, m[aggregation].two]));
    expect(request.payload.values).toEqual(snapshot.months.map(m => [m[aggregation].spread]));
    expect(ui.querySelector(".wb-finding")?.textContent).toContain("连续原序列 36 期");
    const code = ui.querySelector<HTMLDetailsElement>(".wb-code")!;
    await click(code.querySelector("summary")!);
    await act(async () => { code.dispatchEvent(new Event("toggle")); });
    expect(code.querySelector("code")?.textContent).toBe(reproductionCode(request));
  }, 35_000);

  it("X1 原始美债宽表、带派生列导出与伪造文件始终为用户导入，逐次重验标识", async () => {
    const snapshot = await localSnapshot();
    const { source, upload, field, sample } = await workbench();
    const file = join("public/official/snapshots", snapshot.snapshotId, "us/ust_monthly.csv");
    await upload("ust_monthly.csv", readFileSync(file, "utf8"));
    expect(source()).toMatch(/用户导入.*36 期 × 5 项.*已核对本地官方快照/);
    const exported = serializeDatasetToCsv(treasuryDataset(snapshot, "mean", true));
    await upload("mean.csv", exported);
    expect(source()).toMatch(/用户导入.*36 期 × 3 项.*已核对本地官方快照/);
    await change(field("目标变量"), "derived_ust_10y_pct_minus_ust_2y_pct");
    expect(sample("实际入模样本")).toContain("64.2273bp");
    const forged = { sourceKind: "official", verifiedAgainstSnapshot: true, source: "官方", snapshotId: snapshot.snapshotId };
    await upload("ust_monthly.csv", "# macro-finance-v1 " + JSON.stringify(forged) + "\ndate,x\n2025-12,1");
    expect(source()).toMatch(/用户导入.*声明来源未经核对/);
    expect(source()).not.toMatch(/已核对本地官方快照|历史观测/);
  });
});

describe("C · 样本、诊断与判定表", () => {
  it("R3 逐列与联合对齐互不污染，乱序重排后拒绝重复月份并保留上次有效样本", async () => {
    const { ui, field, press, upload, source, sample } = await workbench();
    await upload("missing_value.csv", fixture("missing_value.csv"));
    expect(sample("原始有效观测")).toContain("59 期");
    await change(field("目标变量"), "series_b");
    expect(sample("实际入模样本")).toContain("60 期");
    expect(button(ui, "运行模型").disabled).toBe(false);
    await change(field("目标变量"), "series_a");
    expect(sample("原始有效观测")).toContain("59 期");
    await press("VAR");
    expect(sample("多变量联合样本")).toContain("原始联合 59 期");
    expect(button(ui, "运行模型").disabled).toBe(true);
    await upload("regular.csv", fixture("regular.csv"));
    const regular = sample("实际入模样本");
    expect(regular).toContain("60 期");
    await upload("unsorted.csv", fixture("unsorted.csv"));
    expect(source()).toContain("已按日期重排");
    expect(sample("实际入模样本")).toBe(regular);
    await upload("duplicate.csv", fixture("duplicate.csv"));
    expect(ui.querySelector("[role=alert]")?.textContent).toMatch(/重复日期.*2022-02/);
    expect(source()).toContain("已按日期重排");
    expect(sample("实际入模样本")).toBe(regular);
  });

  it("F2 缺月策略立即刷新两组统计，真实估计后换列清空报告与缺口策略", async () => {
    localPython();
    const { ui, upload, field, sample, press } = await workbench();
    await upload("missing_month.csv", fixture("missing_month.csv"));
    expect(button(ui, "运行模型").disabled).toBe(true);
    expect(sample("实际入模样本")).toBeUndefined();
    const raw = sample("原始有效观测");
    expect(raw).toMatch(/2020-01 至 2024-12.*59 期.*104\.3922.*2\.8393/);
    await press("最长连续区间");
    expect(sample("原始有效观测")).toBe(raw);
    expect(sample("实际入模样本")).toMatch(/2022-03 至 2024-12.*34 期.*105\.9291.*2\.3512/);
    await press("运行模型");
    expect(ui.querySelector(".wb-finding")?.textContent).toContain("连续原序列 34 期");
    await change(field("目标变量"), "series_b");
    expect(ui.querySelector(".wb-finding, .wb-code, .wb-decision-strip")).toBeNull();
    expect(button(ui, "运行模型").disabled).toBe(true);
    await press("分段差分");
    expect(sample("分段差分样本")).toMatch(/24 期.*33 期（2022-04/);
  }, 35_000);

  it("R1 / F3 / F4 复现 CPI 自动 d 拦截、诊断与返回 ADF 的判定摘要", async () => {
    localPython();
    const { ui, field, press, tab } = await workbench("?task=arima");
    await change(field("目标变量"), "us_cpi_yoy");
    await change(field("d"), "auto");
    await press("运行模型");
    const card = ui.querySelector<HTMLElement>('.wb-issue-card[data-kind="statistical_block"]')!;
    expect(card.querySelector(".wb-issue-head")?.textContent).toMatch(/^暂时无法自动确定差分阶数/);
    const details = card.querySelector("details")!;
    expect(details.open).toBe(false);
    await click(details.querySelector("summary")!);
    expect(details.open).toBe(true);
    expect(details.textContent).toMatch(/-2\.8643.*-2\.8864.*0\.0497.*nObs = 118/);
    expect(details.querySelector("pre")?.textContent).toContain("ValueError:");
    expect(card.textContent).not.toContain("重置引擎");
    await press("返回 ADF");
    expect(tab()).toBe("tab-adf");
    expect(ui.querySelector(".wb-issue-card")).toBeNull();
    expect(field("目标变量").value).toBe("us_cpi_yoy");
    await press("运行模型");
    const [main] = checkWideTables(ui, ["5% 判定", "判定结论"]);
    expect(Array.from(main.querySelectorAll("th[scope=col]"), th => th.textContent)).toEqual([
      "序列", "t 统计量", "5% 临界值", "近似 p 值", "1% 临界值", "10% 临界值", "滞后", "有效 nObs", "5% 判定",
    ]);
    expect(main.querySelector("tr[data-disagreement=true]")?.textContent).toMatch(/分歧.*-2\.8643\*.*118不拒绝/);
    expect(ui.querySelector('[aria-label="ADF 5% 判定摘要"]')?.textContent)
      .toContain("一阶差分不拒绝t = -2.8643* vs -2.8864");
  }, 65_000);

  it("R4 / F4 协整前置和推断表均可聚焦，展示按当前顺序识别的 VAR 变换", async () => {
    localPython();
    const { ui, press } = await workbench("?task=coint_var");
    await press("运行模型");
    checkWideTables(ui, ["协整前提", "5% 判定"]);
    expect(ui.querySelector('[aria-label="协整检验判定摘要"]')?.textContent).toContain("不能拒绝");
    expect(ui.querySelector(".wb-transform-card")?.textContent)
      .toMatch(/自动检测 → 一阶差分.*us_10y → cn_10y → usdcny/);
  }, 35_000);

  it("R4 CPI 含趋势 AIC 前提未满足，仅展示描述性回归并保留 VAR 排序", async () => {
    localPython();
    const { ui, field, press } = await workbench();
    await change(field("回归设定"), "ct");
    await press("VAR");
    const cpi = Array.from(ui.querySelectorAll(".wb-group label")).find(el => el.textContent === "us_cpi_yoy")!;
    await click(cpi.querySelector("input")!);
    await change(field("协整 Y"), "us_cpi_yoy");
    await press("运行模型");
    checkWideTables(ui, ["协整前提"]);
    expect(ui.querySelector(".wb-equation")?.textContent).toContain("描述性水平 OLS（非协整推断）");
    expect(ui.querySelector('[aria-label="协整检验判定摘要"]')).toBeNull();
    expect(ui.querySelector(".wb-transform-card")?.textContent).toContain("us_10y → cn_10y → usdcny → us_cpi_yoy");
  }, 35_000);

  it.each(["运行模型", "预热引擎"])("F3 %s 遇到线程启动故障时保留诊断并可重置", async action => {
    vi.stubGlobal("Worker", class { constructor() { throw new Error("Worker blocked"); } });
    const reset = vi.spyOn(PyodideClient.prototype, "reset");
    const { ui, press } = await workbench();
    await press(action);
    const card = ui.querySelector<HTMLElement>('.wb-issue-card[data-kind="runtime_error"]');
    expect(card?.querySelector(".wb-issue-head")?.textContent).toBe("无法启动计算线程。");
    expect(card?.querySelector("details pre")?.textContent).toContain("Worker blocked");
    expect(card?.textContent).not.toContain("返回 ADF");
    await click(button(card!, "重置引擎"));
    expect(reset).toHaveBeenCalledOnce();
    expect(ui.querySelector(".wb-issue-card")).toBeNull();
    expect(button(ui, "预热引擎").disabled).toBe(false);
  });
});
