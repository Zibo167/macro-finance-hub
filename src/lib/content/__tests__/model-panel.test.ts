// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { ModelPanel } from "@/components/workbench/ModelPanel";
import { Workbench } from "@/components/workbench/Workbench";
import { TimeAuditBanner } from "@/components/ui/TimeAuditBanner";
import type { ModelRequest, ModelResult } from "@/lib/pyodide/types";
import { parseMacroCsv, serializeDatasetToCsv } from "@/lib/quant/csv";
import { annotateDataset, describeUpload, macroDatasets } from "@/lib/quant/datasets";
import { prepareTimeSeries } from "@/lib/quant/timeIndex";
import { button, change, click, mount } from "./dom";

vi.mock(import("@/components/charts/EChartsClient"), async original => ({
  ...await original(), EChartsClient: ({ label }) => createElement("div", { "aria-label": label }),
}));

const sample = (name: string) => readFileSync(join("macro-handoff", "05_测试样例", name + ".csv"), "utf8");

async function panel(csv: string) {
  const parsed = parseMacroCsv(csv);
  const meta = describeUpload("sample.csv", parsed);
  const data = annotateDataset(parsed, meta);
  // 在 Worker 边界检查请求。分段结果由同口径的 TS 预处理器生成。
  const run = vi.fn(async ({ task, payload }: ModelRequest): Promise<ModelResult> => {
    if (payload.gapStrategy !== "segmented-diff") throw new DOMException("取消估计", "AbortError");
    return {
      task, kind: "segmented-diff", sourceMetadata: null, metadata: null,
      sample: prepareTimeSeries(data.rows, payload.columns, payload.gapStrategy),
    };
  });
  const ui = await mount(createElement(ModelPanel, {
    source: { key: meta.id, meta, data }, busy: false, loading: false, run,
  }));
  const pick = (label: string, value: string) => {
    const field = Array.from(ui.querySelectorAll("select")).find(el => el.labels?.[0].firstChild?.textContent === label);
    if (!field) throw new Error(`找不到选项组「${label}」`);
    return change(field, value);
  };
  return { ui, run, pick, press: (label: string) => click(button(ui, label)) };
}

describe("工作台选列、连续区间与模型联动", () => {
  it.each(["missing_month", "missing_value"])("%s 必须显式选择策略，保留原始请求并清除失效报告", async name => {
    const { ui, run, press } = await panel(sample(name));
    const banner = ui.querySelector(".audit-banner")!;
    expect(banner.textContent).toContain("清洗后中间断点：2022-02");
    expect(banner.textContent?.includes("整行缺失")).toBe(name === "missing_month");
    expect(ui.querySelector('.gap-options [aria-pressed="true"]')).toBeNull();
    expect(button(ui, "运行模型").disabled).toBe(true);
    expect(button(ui, "最长连续区间").textContent).toContain("2022-03 至 2024-12（34 期）");
    await press("最长连续区间");
    await press("运行模型");
    const { payload } = run.mock.calls[0][0];
    expect(payload.gapStrategy).toBe("longest-contiguous");
    expect(payload.dates).toHaveLength(name === "missing_month" ? 59 : 60);
    if (name === "missing_value") expect(payload.values[payload.dates.indexOf("2022-02")]).toEqual([null]);
    await press("分段差分");
    expect(ui.textContent).toContain("2 段 / 57 个相邻差分");
    await press("输出分段差分");
    expect(ui.textContent).toContain("分段差分完成");
    await press("VAR");
    await press("平稳性检验");
    expect(ui.textContent).not.toContain("分段差分完成");
    expect(button(ui, "运行模型").disabled).toBe(true);
  });

  it("空值仅影响 A 和联合对齐，单选 B 恢复 60 期且不带旧策略", async () => {
    const { ui, run, press, pick } = await panel(sample("missing_value"));
    expect(ui.textContent).toContain("本列缺失剔除：1 行");
    await press("最长连续区间");
    await pick("目标变量", "series_b");
    expect(ui.textContent).toContain("60 期完整观测");
    expect(ui.querySelector(".gap-options")).toBeNull();
    await press("运行模型");
    expect(run.mock.calls[0][0].payload).toMatchObject({ columns: ["series_b"], gapStrategy: undefined });
    expect(run.mock.calls[0][0].payload.values).toHaveLength(60);
    await press("VAR");
    expect(ui.textContent).toContain("多列对齐剔除：1 行");
    expect(ui.textContent).toContain("series_b：本列无空值；因其他选中列缺失另损失 1 期");
    expect(button(ui, "运行模型").disabled).toBe(true);
  });

  it("乱序重排并把最新 ADF 设定传给自动 ARIMA 和 VAR，保留手动 d", async () => {
    const { ui, run, pick, press } = await panel(sample("unsorted"));
    expect(ui.textContent).toContain("原表乱序，已按日历升序重排");
    await pick("滞后准则", "BIC");
    await press("ARIMA");
    await press("运行模型");
    expect(run.mock.calls[0][0].payload).toMatchObject({ d: 1, sourceWasUnsorted: true });
    expect(run.mock.calls[0][0].payload).not.toHaveProperty("adfSettings");
    await pick("d", "auto");
    expect(ui.textContent).toContain("沿用当前 ADF 设定（c + BIC）");
    await press("运行模型");
    const adfSettings = { regression: "c", autolag: "BIC", lag: 1 };
    expect(run.mock.calls[1][0]).toMatchObject({ task: "arima", payload: { d: "auto", adfSettings } });
    await press("VAR");
    await press("运行模型");
    expect(run.mock.calls[2][0]).toMatchObject({
      task: "coint_var", payload: { y: "series_a", x: "series_b", mode: "auto", adfSettings },
    });
  });

  it("固定滞后上限约束所有使用 ADF 的模型，手动差分不受限", async () => {
    const { ui, pick, press } = await panel(sample("regular").trim().split(/\r?\n/).slice(0, 28).join("\n"));
    await pick("回归设定", "ct");
    await pick("滞后准则", "fixed");
    await pick("固定阶数", "12");
    expect(ui.textContent).toContain("固定滞后上限为 10 阶");
    await press("ARIMA");
    expect(button(ui, "运行模型").disabled).toBe(false);
    await pick("d", "auto");
    expect(button(ui, "运行模型").disabled).toBe(true);
    await press("VAR");
    expect(button(ui, "运行模型").disabled).toBe(true);
  });

  it("短样本自动 ARIMA 需要 27 期，不能以原始行数代替连续样本量", async () => {
    const { ui, pick, press } = await panel(sample("missing_month").trim().split(/\r?\n/).slice(0, 45).join("\n"));
    await press("最长连续区间");
    await press("ARIMA");
    expect(button(ui, "运行模型").disabled).toBe(false);
    await pick("d", "auto");
    expect(button(ui, "运行模型").disabled).toBe(true);
    expect(ui.textContent).toContain("仅 25 期，至少需要 27 期连续观测");
  });

  it("工作台重导入保留看板教学口径，重复月份被拒且不替换上次有效数据", async () => {
    const datasets = macroDatasets.map(meta => annotateDataset(
      parseMacroCsv(readFileSync(join("public", meta.path), "utf8")), meta));
    const ui = await mount(createElement(Workbench, { datasets }));
    const input = ui.querySelector<HTMLInputElement>('input[type="file"]')!;
    const upload = async (name: string, csv: string) => {
      Object.defineProperty(input, "files", { configurable: true, value: [{ name, text: async () => csv }] });
      await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    };
    await upload("dashboard.csv", serializeDatasetToCsv(datasets[0]));
    const source = ui.querySelector<HTMLSelectElement>(".wb-source select")!;
    expect(source.selectedOptions[0].textContent).toContain("dashboard.csv");
    expect(ui.querySelector(".wb-source [role=status]")?.textContent).toContain("教学模拟 · 月度");
    await upload("duplicate.csv", sample("duplicate"));
    expect(ui.querySelector("[role=alert]")?.textContent).toMatch(/重复日期.*2022-02.*106\.65.*102\.4/);
    expect(source.selectedOptions[0].textContent).toContain("dashboard.csv");
  });
});

describe("日历审计条", () => {
  it("只把内部缺期算作断点，超过明细上限仍展示真实总数", async () => {
    const { audit, columns } = parseMacroCsv("date,a,b\n1900-01,,2\n1900-02,1,2\n2000-02,2,3\n2000-03,3,");
    const ui = await mount(createElement(TimeAuditBanner, { audit, columns }));
    expect(ui.textContent).toContain("首端 1 期 / 末端 1 期");
    expect(ui.textContent).toContain("等共 1199 期");
    expect(ui.textContent).not.toContain("等共 1000 期");
  });
});
