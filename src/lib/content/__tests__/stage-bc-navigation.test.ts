// @vitest-environment jsdom
import { spawnSync } from "node:child_process";
import { act, createElement, Fragment } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PolicyLab } from "@/components/sandbox/PolicyLab";
import { Sandbox } from "@/components/sandbox/Sandbox";
import { GlobalSearchDialog, SearchTrigger } from "@/components/search/GlobalSearchDialog";
import { getSearchCatalog } from "@/lib/content";
import { articleCurveHref, policyControls } from "@/lib/quant/curvePresets";
import { readMetadata } from "@/lib/quant/metadata";
import { policyPresets, type CurveResult } from "@/lib/quant/monetary";
import { catalogGroups, type CatalogEntry } from "@/types/content";
import { button, click, download, mount } from "./dom";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock(import("@/components/charts/EChartsClient"), async original => ({
  ...await original(), EChartsClient: () => createElement("div"),
}));

let catalog: CatalogEntry[];
beforeAll(async () => { catalog = await getSearchCatalog(); }, 30000);
beforeEach(() => { push.mockReset(); });

async function openSearch(inSandbox = false) {
  const children = createElement(Fragment, null, createElement(SearchTrigger), inSandbox && createElement(Sandbox));
  const page = await mount(createElement(GlobalSearchDialog, { catalog, children }));
  const dialog = page.querySelector("dialog")!;
  // jsdom does not implement modal presentation or scrolling.
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  await click(page.querySelector<HTMLButtonElement>('[aria-label="全局搜索"]')!);
  const input = dialog.querySelector<HTMLInputElement>('[role="combobox"]')!;
  expect(document.activeElement).toBe(input);
  const options = () => [...dialog.querySelectorAll<HTMLAnchorElement>('[role="option"]')];
  async function search(value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return options().map(item => item.getAttribute("href"));
  }
  async function key(key: string) {
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  }
  return { page, dialog, input, options, search, key };
}

function assertInversion(page: HTMLElement) {
  expect(page.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("宏观情景测验");
  const quiz = page.querySelector('[role="tabpanel"]:not([hidden])')!;
  expect(quiz.querySelector('[aria-current="step"]')?.textContent).toBe("04美债 10Y−2Y 深度倒挂");
  expect(quiz.querySelector(".quiz-paper .eyebrow")?.textContent).toContain("情景 04 / 16");
  expect(quiz.querySelector(".quiz-paper h3")?.textContent).toBe("美债 10Y−2Y 深度倒挂");
}

async function back() {
  await act(async () => {
    const changed = new Promise<void>(resolve => window.addEventListener("popstate", () => resolve(), { once: true }));
    window.history.back();
    await changed;
  });
}

describe("D2 全局检索与操演直达", () => {
  it("全站索引中的全部测验与政策链接都切换至对应面板和条目", async () => {
    const page = await mount(createElement(Sandbox));
    const links = catalog.filter(item => item.type === "scenario" || item.type === "policy");
    expect(links).toHaveLength(20);
    for (const item of links.reverse()) {
      window.history.replaceState(null, "", item.href);
      await act(async () => {
        window.dispatchEvent(new CustomEvent("macro:navigate", { detail: { search: location.search } }));
      });
      const panel = page.querySelector('[role="tabpanel"]:not([hidden])')!;
      if (item.type === "scenario") {
        expect(panel.querySelector(".quiz-paper h3")?.textContent).toBe(item.title.replace(/^第 \d+ 题 · /, ""));
      } else {
        expect(panel.querySelector(".lab-choices [aria-pressed=true]")?.textContent)
          .toBe(item.title.replace("政策操演 · ", ""));
      }
    }
  });

  it("以六类分组显示完整索引，模型直达链接和剪刀差两种来源均可辨认", async () => {
    const { dialog, options, search } = await openSearch();
    expect([...dialog.querySelectorAll("section")].map(section => section.getAttribute("aria-label")))
      .toEqual(Object.values(catalogGroups));
    expect(options()).toHaveLength(54);
    for (const [query, task] of [["ADF", "adf"], ["单位根", "adf"], ["ARIMA", "arima"]]) {
      expect((await search(query))[0]).toMatch(new RegExp("^/workbench/?\\?task=" + task + "$"));
      expect(options()[0].closest("section")?.getAttribute("aria-label")).toBe("计量模型");
    }
    for (const query of ["剪刀差", "M1-M2", "Ｍ１−Ｍ２"]) {
      const links = await search(query);
      expect(links[0]).toContain("source=simulation&dataset=china_credit_macro_monthly&spread=m1_yoy,m2_yoy");
      expect(links[1]).toContain("source=official&dataset=cn_monetary_vintages&spread=cn_m1_yoy,cn_m2_yoy&definition=m1_2025");
      expect(options().slice(0, 2).map(item => item.querySelector("[data-source]")?.textContent))
        .toEqual(["教学模拟", "历史观测"]);
    }
  });

  it("同义减号返回相同六条入口，键盘跨组选择后在当前操演页打开第 04 题", async () => {
    window.history.replaceState(null, "", articleCurveHref);
    push.mockImplementation((href: string) => window.history.pushState(null, "", href));
    const { page, dialog, input, options, search, key } = await openSearch(true);
    const links = await search("10Y-2Y");
    expect(links).toHaveLength(6);
    for (const query of ["10Y−2Y", "１０Ｙ – ２ｙ"]) expect(await search(query)).toEqual(links);
    const last = options().at(-1)!;
    last.scrollIntoView = vi.fn();
    await key("ArrowUp");
    expect(last.getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(last.id);
    await key("Enter");
    expect(push).toHaveBeenCalledWith("/sandbox/?tab=quiz&scenario=inversion");
    expect(dialog.open).toBe(false);
    assertInversion(page);
    await back();
    expect(page.querySelector('[role="tabpanel"]:not([hidden]) .lab-stats')?.textContent).toContain("+54.03bp");
  });

  it.each([
    ["2Y-10Y", "10Y−2Y", "us_treasury_history&spread=ust_10y_pct,ust_2y_pct&aggregation=eom"],
    ["M2-M1", "M1−M2", "cn_monetary_vintages&spread=cn_m1_yoy,cn_m2_yoy&definition=m1_2025"],
  ])("%s 只给方向提示和显式历史对照链接，回车不打开正向结果", async (query, opposite, target) => {
    const { dialog, input, search, key } = await openSearch();
    await search(opposite);
    expect(await search(query)).toEqual([]);
    expect(dialog.querySelector("section")).toBeNull();
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    await key("Enter");
    expect(push).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('[role="status"]')?.textContent).toMatch(/减法方向相反.*相反数/);
    const links = dialog.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0].textContent).toContain("对照查看 " + opposite + "（历史观测）");
    expect(links[0].pathname).toMatch(/^\/data\/?$/);
    expect(links[0].search).toBe("?source=official&dataset=" + target);
  });

  it("直接加载测验 URL 和从筛选后再次直达都选中第 04 题", async () => {
    window.history.replaceState(null, "", "/sandbox/?tab=quiz&scenario=inversion");
    const page = await mount(createElement(Sandbox));
    assertInversion(page);
    await click(button(page.querySelector<HTMLElement>(".quiz-filters")!, "国际金融学"));
    expect(page.querySelector(".quiz-paper h3")?.textContent).not.toContain("深度倒挂");
    await act(async () => { window.dispatchEvent(new PopStateEvent("popstate")); });
    assertInversion(page);
  });
});

describe("F1 分享链接与导出", () => {
  it("两个稳健入口的分享地址在独立窗口恢复相同的激活项、指标、曲线表和导出", async () => {
    const original = window;
    original.history.replaceState(null, "", articleCurveHref);
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const page = await mount(createElement(PolicyLab));
    for (const [scope, label] of [[".article-preset-banner", "切换至政策"], [".lab-choices", "基准稳健"]]) {
      await click(button(page.querySelector<HTMLElement>(scope)!, label));
      await click(button(page, "复制分享地址"));
      const href = writeText.mock.lastCall![0];
      expect(href).toBe(original.location.origin + "/sandbox/?preset=steady");
      const table = page.querySelector("table")!.textContent;
      const script = page.querySelector("code")!.textContent;
      const csv = await download(page, "导出带口径 CSV");
      await back();
      expect(page.querySelector(".lab-stats")?.textContent).toContain("+54.03bp");

      // Use a separate jsdom browsing context, with no route events or component state from the first one.
      const frame = document.createElement("iframe");
      frame.src = href;
      document.body.appendChild(frame);
      try {
        vi.stubGlobal("window", frame.contentWindow!);
        const fresh = await mount(createElement(PolicyLab));
        expect(fresh.querySelector(".lab-choices [aria-pressed=true]")?.textContent).toContain("基准稳健");
        expect(fresh.querySelector(".lab-stats")?.textContent).toContain("+70.2bp");
        expect(fresh.querySelector("table")!.textContent).toBe(table);
        expect(fresh.querySelector("code")!.textContent).toBe(script);
        expect(await download(fresh, "导出带口径 CSV")).toBe(csv);
      } finally {
        vi.stubGlobal("window", original);
        frame.remove();
      }
    }
  });

  it("无效参数回退时明确提示，复制仅保留可复现的公开参数", async () => {
    window.history.replaceState(null, "", articleCurveHref + "&preset=steady&file=private.csv");
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const page = await mount(createElement(PolicyLab));
    expect(page.querySelector(".policy-guidance-banner")?.textContent).toContain("已恢复「激进加息抗通胀」");
    await click(button(page, "复制分享地址"));
    expect(writeText).toHaveBeenCalledWith(window.location.origin + "/sandbox/?preset=hike");
    await click(button(page, "基准稳健"));
    expect(page.querySelector(".policy-guidance-banner")).toBeNull();
    const slider = page.querySelector<HTMLInputElement>('input[aria-label="央行政策利率"]')!;
    await act(async () => {
      slider.valueAsNumber = 3;
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button(page, "复制分享地址"));
    const copied = new URL(writeText.mock.lastCall![0]);
    expect([...copied.searchParams.keys()]).toEqual(policyControls.map(control => control[5]));
    expect(copied.searchParams.get("policyRatePct")).toBe("3");
    expect(copied.href).toBe(window.location.href);
    const restored = await mount(createElement(PolicyLab));
    for (const selector of [".lab-stats", "table", "code"]) {
      expect(restored.querySelector(selector)?.textContent).toBe(page.querySelector(selector)?.textContent);
    }
  });

  it("复制后立即后退，不把上个情景的复制成功提示带回文章", async () => {
    window.history.replaceState(null, "", articleCurveHref);
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    const page = await mount(createElement(PolicyLab));
    await click(button(page, "切换至政策"));
    await click(button(page, "复制分享地址"));
    const actions = page.querySelector(".policy-control-actions")!;
    expect(actions.textContent).toContain("已复制链接");
    await back();
    expect(page.querySelector(".lab-stats")?.textContent).toContain("+54.03bp");
    expect(actions.textContent).toContain("复制分享地址");
  });

  it("文章及四种政策切换后实跑界面 Python，核对曲线 CSV 的参数和全部期限", async () => {
    window.history.replaceState(null, "", articleCurveHref);
    const page = await mount(createElement(PolicyLab));
    for (const preset of ["文章表 1 固定曲线", ...policyPresets.map(([label]) => label)]) {
      await click(button(page.querySelector<HTMLElement>(".lab-choices")!, preset));
      const csv = await download(page, "导出带口径 CSV");
      const run = spawnSync(process.platform === "win32" ? "python" : "python3", ["-B", "-X", "utf8", "-"], {
        input: page.querySelector("code")!.textContent, encoding: "utf8", timeout: 10_000,
      });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr).toBe("");
      const result: Pick<CurveResult, "metadata" | "curve" | "spreadBps"> = JSON.parse(run.stdout);
      expect(result.metadata).toEqual(readMetadata(csv).metadata);
      const [, spread, , ...rows] = csv.split(/\r?\n/);
      expect(result.spreadBps).toBeCloseTo(Number(spread.split("=")[1]), 10);
      expect(rows).toHaveLength(120);
      expect(result.curve).toHaveLength(rows.length);
      rows.forEach((row, i) => {
        const [tau, spot, forward] = row.split(",").map(Number);
        expect(result.curve[i].tau).toBe(tau);
        expect(result.curve[i].yield).toBeCloseTo(spot, 12);
        expect(result.curve[i].forward).toBeCloseTo(forward, 12);
      });
    }
  }, 15000);
});
