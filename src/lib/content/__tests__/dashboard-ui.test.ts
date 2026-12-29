// @vitest-environment jsdom
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { DataDashboard } from "@/components/data/DataDashboard";
import { Workbench } from "@/components/workbench/Workbench";
import { parseMacroCsv } from "@/lib/quant/csv";
import { loadMacroDataset, macroDatasets } from "@/lib/quant/datasets";
import { metadataComment, readMetadata } from "@/lib/quant/metadata";
import { button, change, click, download, mount } from "./dom";

vi.mock(import("@/components/charts/EChartsClient"), async original => ({
  ...await original(), EChartsClient: () => createElement("div"),
}));

const datasets = await Promise.all(macroDatasets.map(meta =>
  loadMacroDataset(meta, path => readFile(join("public", path), "utf8"))));
const fixture = (name: string) => readFile(join("macro-handoff", "05_测试样例", name + ".csv"), "utf8");
const python = ["python", "python3"].find(cmd => spawnSync(cmd, ["-V"]).status === 0);

function checkScript(page: HTMLElement, csv: string) {
  const { rows } = parseMacroCsv(csv);
  const { metadata } = readMetadata(csv);
  const { left, right, multiplier } = metadata!.spread!;
  const values = rows.map(({ date, values: v }) => {
    const a = v[left], b = v[right];
    const delta = a === null || b === null ? null : (a - b) * multiplier;
    return [date, Number.isFinite(delta) ? delta : null] as const;
  });
  const latest = values.findLast(([, value]) => value !== null)?.[1] ?? null;
  const input = page.querySelector("#spread code")!.textContent;
  if (!python) throw new Error("需要 Python 3 实跑看板复现脚本");
  const run = spawnSync(python, ["-X", "utf8", "-"], { input, encoding: "utf8" });
  expect(run.status, run.stderr).toBe(0);
  expect(JSON.parse(run.stdout)).toEqual({ metadata, values, latest });
}

async function upload(page: HTMLElement, name: string, csv: string) {
  const input = page.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([csv], name)] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}

describe("看板导入、口径与跨页传数", () => {
  it.each(["regular", "unsorted", "missing_month", "missing_value"])("%s 从看板传至工作台不丢行、不插值", async name => {
    const page = await mount(createElement(DataDashboard, { datasets }));
    const csv = await fixture(name);
    await upload(page, name + ".csv", csv);
    const banner = page.querySelector(".audit-banner")!.textContent;
    if (name === "regular") expect(banner).toContain("60 期完整观测");
    if (name === "unsorted") expect(banner).toMatch(/乱序.*重排/);
    if (name === "missing_month") expect(banner).toMatch(/整行缺失.*2022-02/);
    if (name === "missing_value") expect(banner).toMatch(/空值 1 期.*2022-02.*series_b.*损失 1 期/);

    const exported = await download(page, "导出 CSV");
    checkScript(page, exported);
    const browser = window;
    const assign = vi.fn();
    vi.stubGlobal("window", Object.create(browser, { location: { value: { assign } } }));
    await click(button(page, "送入计量工作台"));
    vi.stubGlobal("window", browser);
    expect(assign).toHaveBeenCalledWith("/workbench/?from=data");
    expect(JSON.parse(sessionStorage.getItem("macro.workbench.csv")!)).toEqual({
      name: name + ".csv", id: "upload", csv: exported,
    });
    const parsed = parseMacroCsv(exported);
    expect(parsed.rows).toEqual(parseMacroCsv(csv).rows);
    expect(parsed.audit.wasUnsorted).toBe(name === "unsorted");
    history.replaceState(null, "", "/workbench/?from=data");
    const lab = await mount(createElement(Workbench, { datasets }));
    expect(lab.querySelector("select")?.value).toBe("dashboard");
    expect(button(lab, "运行模型").disabled).toBe(name.startsWith("missing"));
    if (name.startsWith("missing")) expect(lab.querySelector(".gap-options")?.textContent).toMatch(/34 期.*57 个有效相邻差分/);
    if (name === "missing_value") {
      await change(lab.querySelector<HTMLSelectElement>(".wb-field select")!, "series_b");
      expect(lab.querySelector(".wb-stats")?.textContent).toContain("60 期");
      expect(button(lab, "运行模型").disabled).toBe(false);
    }
  });

  it("重复月份显示冲突值，保留当前区间及其导出", async () => {
    const page = await mount(createElement(DataDashboard, { datasets }));
    await click(button(page, "近 1 年"));
    await upload(page, "duplicate.csv", await fixture("duplicate"));
    expect(page.querySelector('[role="alert"]')?.textContent).toMatch(/2022-02.*106.65.*102.4/);
    expect(parseMacroCsv(await download(page, "导出 CSV")).rows).toEqual(datasets[0].rows.slice(-12));
  });

  it("自定义百分数换算在交换两列、导出和重导后仍只执行一次", async () => {
    const page = await mount(createElement(DataDashboard, { datasets }));
    await upload(page, "rates.csv", "date,x,y\n2024-01,1,2\n2024-02,2,2.5");
    await click(page.querySelector<HTMLInputElement>('#spread input[type="checkbox"]')!);
    await change(page.querySelector<HTMLSelectElement>('[aria-label="指标 A"]')!, "y");
    const csv = await download(page, "导出 CSV");
    expect(parseMacroCsv(csv).metadata?.spread).toMatchObject({
      left: "y", right: "x", multiplier: 100, unit: "bp", transformation: expect.stringContaining("用户指定"),
    });
    await upload(page, "rates2.csv", csv);
    expect(page.querySelector(".data-cards")?.textContent).toContain("+50.0 bp");
    checkScript(page, csv);
  });

  it("原始观测日和利差终点各自保留，溢出和空值均不产生利差，全空选区仍可读回", async () => {
    const page = await mount(createElement(DataDashboard, { datasets }));
    const comment = metadataComment({
      kind: "history", label: "测试口径", source: "测试表", version: "v1", parameters: {},
      units: { x: "%", y: "%" }, transformation: "月度原值", assumptions: "仅供测试",
      sample: null, observationDate: "2024-03-31",
    });
    await upload(page, "口径.csv", comment + "\ndate,x,y\n2024-01,3,2\n2024-02,1e308,-1e308\n2024-03,,");
    const tag = () => page.querySelector(".data-cards .scope-tag")!.textContent;
    expect(tag()).toBe("本地 CSV · 口径.csv · 2024-01");
    expect(page.querySelector(".meta-dl")?.textContent).toContain("文件声明 · 测试表（未经核对）");
    expect(page.querySelector(".meta-dl")?.textContent).toContain("2024-03-31");
    checkScript(page, await download(page, "导出 CSV"));
    await change(page.querySelector<HTMLSelectElement>('[aria-label="起始日期"]')!, "2024-03");
    expect(tag()).toContain("无成对有效值");
    const exported = await download(page, "导出 CSV");
    expect(parseMacroCsv(exported).rows).toEqual([{ date: "2024-03", values: { x: null, y: null } }]);
    checkScript(page, exported);
  });

  it("美债口径、成对终点与基期变化在 CSV 重导、切换区间和 Python 中一致", async () => {
    const page = await mount(createElement(DataDashboard, { datasets }));
    const card = () => page.querySelector(".data-cards [href='#spread']")!.closest("div")!.textContent;
    const slope = () => page.querySelector(".data-spread")!.textContent;
    expect(card()).toContain("+70.0 bp");
    expect(card()).toContain("教学模拟 · 美债 · 2025-12");
    expect(slope()).toMatch(/2015-01.*−52.0 bp（走平）/);
    const csv = await download(page, "导出 CSV");
    expect(csv).toMatch(/^# macro-finance-v1 [^\r\n]+\r\ndate,/);
    expect(parseMacroCsv(csv).rows).toEqual(datasets[0].rows);
    expect(readMetadata(csv).metadata).toEqual(datasets[0].metadata);
    checkScript(page, csv);

    const originalCode = page.querySelector("#spread code")!.textContent;
    await upload(page, "导出.csv", csv);
    expect(card()).toContain("本地 CSV · 导出.csv · 2025-12");
    expect(page.querySelector("#spread code")!.textContent).not.toBe(originalCode);
    checkScript(page, await download(page, "导出 CSV"));
    const start = page.querySelector<HTMLSelectElement>('[aria-label="起始日期"]')!;
    const end = page.querySelector<HTMLSelectElement>('[aria-label="结束日期"]')!;
    await change(start, "2022-10");
    await change(end, "2024-05");
    expect(slope()).toContain("0.0 bp（不变）");
    await change(end, "2025-12");
    await change(start, "2025-11");
    expect(slope()).toMatch(/2025-11.*\+18.0 bp（走陡）/);
    await click(page.querySelector<HTMLButtonElement>('[aria-label="交换指标 A 和 B"]')!);
    expect(card()).toContain("−70.0 bp");
    expect(card()).toContain("负值占比");
    expect(slope()).not.toMatch(/走陡|走平/);
    const reversed = await download(page, "导出 CSV");
    expect(parseMacroCsv(reversed).metadata?.spread).toMatchObject({ left: "us_2y", right: "us_10y", sample: { count: 2 } });
    checkScript(page, reversed);
    await click(button(page, "中国国债 10Y − 美债 10Y"));
    expect(slope()).not.toMatch(/走陡|走平/);
  });
});
