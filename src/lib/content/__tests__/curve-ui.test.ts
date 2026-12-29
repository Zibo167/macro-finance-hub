// @vitest-environment jsdom
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { PolicyLab } from "@/components/sandbox/PolicyLab";
import { ArticleCurveReproduce } from "@/components/ui/ArticleCurveReproduce";
import { articleCurveHref, articleCurvePreset, curveCsv, curveReproductionCode, parseCurveState } from "@/lib/quant/curvePresets";
import { simulateCentralBankPolicy, steadyPolicy } from "@/lib/quant/monetary";
import { button, click, download, mount } from "./dom";

vi.mock(import("@/components/charts/EChartsClient"), async original => ({
  ...await original(), EChartsClient: () => createElement("div"),
}));

describe("文章曲线与政策操演", () => {
  it("表 1 的入口、参数、导出和复制脚本使用同一固定预设", async () => {
    const page = await mount(createElement(ArticleCurveReproduce));
    const { metadata } = articleCurvePreset;
    expect(page.querySelector("a")?.getAttribute("href")).toMatch(/^\/sandbox\/?\?preset=article-table-1$/);
    expect(page.querySelector(".reproduce-tags")?.textContent).toContain("+54.03 bp");
    await click(page.querySelector("summary")!);
    const drawer = page.querySelector("details")!;
    expect(drawer.open).toBe(true);
    for (const label of [metadata.label, metadata.version, metadata.source, metadata.transformation,
      metadata.assumptions, "长期水平 β₀ = 0.042（4.2%）", "衰减尺度 λ = 1.8 年", "期限截面模型"]) {
      expect(drawer.textContent).toContain(label);
    }
    expect(await download(drawer, "导出带口径 CSV", "article_table1_nelson_siegel.csv")).toBe(curveCsv(articleCurvePreset));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await click(button(drawer, "复制 Python"));
    expect(writeText).toHaveBeenCalledWith(curveReproductionCode(articleCurvePreset));
    expect(drawer.textContent).toContain("已复制复现脚本");
  });

  it("预设直达后切换政策，不沿用上一个场景的口径、脚本和复制状态", async () => {
    window.history.replaceState(null, "", articleCurveHref + "&beta0=1");
    const page = await mount(createElement(PolicyLab));
    const stats = () => page.querySelector(".lab-stats")!.textContent;
    const code = () => page.querySelector("code")!.textContent;
    expect(stats()).toContain("+54.03bp");
    expect(stats()).toContain(articleCurvePreset.metadata.label);
    expect(code()).toBe(curveReproductionCode(articleCurvePreset));
    const rows = [...page.querySelectorAll("tbody tr")];
    for (const { tau, yield: spot, forward } of articleCurvePreset.curve.filter(p => [2, 10].includes(p.tau))) {
      const row = rows.find(el => el.querySelector("th")?.textContent === tau + "Y")!;
      expect([...row.querySelectorAll("td")].slice(1, 3).map(cell => cell.textContent))
        .toEqual([spot, forward].map(value => (value * 100).toFixed(6) + "%"));
    }
    await click(page.querySelector(".meta-drawer summary")!);
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    await click(button(page, "复制 Python"));
    await click(button(page, "切换至政策"));
    const steady = simulateCentralBankPolicy(steadyPolicy);
    expect(stats()).toContain("+70.2bp");
    expect(stats()).toContain(steady.metadata.label);
    expect(stats()).not.toMatch(/走平|走陡/);
    expect(page.textContent).not.toContain("已复制复现脚本");
    expect(code()).toBe(curveReproductionCode(steady));
    expect(await download(page, "导出带口径 CSV", "policy_scenario_curve.csv")).toBe(curveCsv(steady));
    await click(button(page, "激进加息抗通胀"));
    expect(stats()).toContain("较基准稳健 -127.1 bp（走平）");
    await click(button(page, "文章表 1 固定曲线"));
    expect(code()).toBe(curveReproductionCode(articleCurvePreset));
    await act(async () => {
      const slider = page.querySelector<HTMLInputElement>('input[aria-label="央行政策利率"]')!;
      slider.valueAsNumber = 3;
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(stats()).toContain("政策情景 · 零息即期 · 自定义");
    expect(page.querySelector(".article-preset-banner")).toBeNull();
  });

  it("重复参数回退默认政策，剪贴板受限时保留可手动复制的脚本", async () => {
    window.history.replaceState(null, "", articleCurveHref + "&preset=article-table-1");
    const page = await mount(createElement(PolicyLab));
    expect(page.querySelector(".lab-stats")?.textContent).toContain("激进加息抗通胀");
    vi.stubGlobal("navigator", { clipboard: undefined });
    await click(button(page, "复制 Python"));
    expect(page.textContent).toContain("请展开下方脚本手动复制");
    expect(page.querySelector("code")?.textContent).toContain('params["policyRate"]');
  });

  it("F1 两处基准按钮、自定义滑块和前进后退同步地址、激活项及导出", async () => {
    window.history.replaceState(null, "", articleCurveHref);
    const page = await mount(createElement(PolicyLab));
    async function navigate(direction: "back" | "forward") {
      await act(async () => {
        const changed = new Promise<void>(done => window.addEventListener("popstate", () => done(), { once: true }));
        window.history[direction]();
        await changed;
      });
    }
    for (const label of ["切换至政策", "基准稳健"]) {
      await click(button(page.querySelector<HTMLElement>(label === "基准稳健" ? ".lab-choices" : ".article-preset-banner")!, label));
      expect(window.location.search).toBe("?preset=steady");
      expect(page.querySelector(".lab-choices [aria-pressed=true]")?.textContent).toContain("基准稳健");
      expect(page.querySelector(".lab-stats")?.textContent).toContain("+70.2bp");
      await navigate("back");
      expect(window.location.search).toBe("?preset=article-table-1");
      expect(page.querySelector(".lab-stats")?.textContent).toContain("+54.03bp");
    }
    await navigate("forward");
    expect(window.location.search).toBe("?preset=steady");
    const slider = page.querySelector<HTMLInputElement>('input[aria-label="央行政策利率"]')!;
    for (const value of [3, 3.05]) {
      await act(async () => {
        slider.valueAsNumber = value;
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    const restored = parseCurveState(window.location.search);
    expect(restored.preset).toBeNull();
    expect(restored.input.policyRate).toBe(0.0305);
    expect(page.querySelector(".lab-choices [aria-pressed=true]")).toBeNull();
    expect(page.querySelector("code")?.textContent).toBe(curveReproductionCode(restored.activeCurve));
    expect(await download(page, "导出带口径 CSV")).toBe(curveCsv(restored.activeCurve));
    await navigate("back");
    expect(window.location.search).toBe("?preset=steady");
    await navigate("forward");
    expect(slider.valueAsNumber).toBe(3.05);
  });
});
