import { beforeAll, describe, expect, it } from "vitest";
import { getSearchCatalog } from "@/lib/content";
import { macroDatasets } from "@/lib/quant/datasets";
import { scenarios } from "@/lib/quant/scenarios";
import { searchCatalog } from "@/lib/search/catalog";
import { parseDataQuery, parseSandboxQuery, parseWorkbenchQuery } from "@/lib/search/links";
import { catalogGroups, type CatalogEntry } from "@/types/content";

let index: CatalogEntry[];
beforeAll(async () => { index = await getSearchCatalog(); }, 30000);

const search = (query: string) => searchCatalog(index, query);
const hits = (query: string) => search(query).groups.flatMap(group => group.entries);

describe("D2 分组检索与有向差值", () => {
  it("完整收录文章、模型、六套模拟与两套历史、派生指标、政策及全部情景，来源明确", () => {
    expect(new Set(index.map(item => item.id)).size).toBe(index.length);
    const all = search("").groups;
    const count = Object.fromEntries(all.map(group => [group.type, group.entries.length]));
    expect(count).toEqual({ article: 18, model: 4, dataset: 8, indicator: 4, policy: 4, scenario: 16 });
    expect(all.flatMap(group => group.entries)).toHaveLength(index.length);
    for (const item of index) {
      expect(item.group).toBe(catalogGroups[item.type]);
      expect(["历史观测", "教学模拟", "文章模型", "政策情景", "研究工具"]).toContain(item.sourceKind);
      expect(item.href).toMatch(/^\/(knowledge|data|sandbox|workbench)\//);
      expect(item).not.toHaveProperty("answer");
    }
    for (const data of macroDatasets) {
      expect(hits(data.name)).toContainEqual(expect.objectContaining({
        type: "dataset", sourceKind: "教学模拟", href: `/data/?source=simulation&dataset=${data.id}`,
      }));
    }
    for (const scenario of scenarios) {
      expect(hits(scenario.title)).toContainEqual(expect.objectContaining({
        type: "scenario", href: `/sandbox/?tab=quiz&scenario=${scenario.id}`,
      }));
    }
    expect(hits("CIP 授信额度")[0].href).toContain("#交叉货币基差");
    expect(hits("无此关键词")).toEqual([]);
  });

  it.each([
    ["ADF", "adf"], ["　Ａ ｄＦ ", "adf"], ["单位根", "adf"], ["a r I M a", "arima"],
    ["GARCH", "garch"], ["协整", "coint_var"], ["VAR", "coint_var"],
  ])("%s 直达计量工作台", (query, task) => {
    expect(hits(query)[0]).toMatchObject({ type: "model", sourceKind: "研究工具", href: `/workbench/?task=${task}` });
  });

  it.each(["剪刀差", "M1-M2", "m 1 – M 2", "Ｍ１－Ｍ２"])("%s 保留单位及来源切换入口", query => {
    expect(hits(query)[0]).toMatchObject({
      type: "indicator", sourceKind: "教学模拟",
      href: "/data/?source=simulation&dataset=china_credit_macro_monthly&spread=m1_yoy,m2_yoy",
    });
    expect(hits(query)).toContainEqual(expect.objectContaining({
      type: "indicator", sourceKind: "历史观测",
      href: expect.stringContaining("cn_monetary_vintages&spread=cn_m1_yoy,cn_m2_yoy&definition=m1_2025"),
    }));
  });

  it("不同减号、大小写和宽度均指向表 1、两套看板、政策和第 04 题", () => {
    const links = hits("10Y−2Y").map(item => item.href);
    for (const query of ["10Y-2Y", "10y–2y", "１０Ｙ － ２Ｙ", " 10 Y − 2 y "]) {
      expect(hits(query).map(item => item.href)).toEqual(links);
    }
    expect(links).toEqual(expect.arrayContaining([
      "/knowledge/monetary/interest-rates-and-yield-curve/#六个期限的定价结果",
      "/data/?source=simulation&dataset=us_cn_rates_fx_monthly&spread=us_10y,us_2y",
      "/data/?source=official&dataset=us_treasury_history",
      "/sandbox/?preset=steady", "/sandbox/?tab=quiz&scenario=inversion",
    ]));
    expect(hits("10Y−2Y").find(item => item.type === "scenario")?.title).toContain("04");
  });

  it.each(["2Y-10Y", "美债 ２ ｙ − １０ Ｙ", "M2–M1"])("%s 反向减法只给说明和显式对照入口", query => {
    const result = search(query);
    expect(result.groups).toEqual([]);
    expect(result.directionNotice?.message).toMatch(/方向相反.*相反数/);
    expect(result.directionNotice?.label).toContain("对照查看");
    expect(result.directionNotice?.href).toContain("source=official");
  });
});

describe("D2 直达参数校验", () => {
  it("每一条非文章链接均能恢复指定状态，试点数据不与教学数据混用", () => {
    for (const entry of index) {
      const url = new URL(entry.href, "https://example.org");
      if (entry.type === "model") expect(parseWorkbenchQuery(url.search)?.task).toBe(entry.aliases[0]);
      if (entry.type === "indicator" || entry.type === "dataset") {
        const state = parseDataQuery(url.searchParams);
        expect(state?.source).toBe(entry.sourceKind === "教学模拟" ? "simulation" : "official");
        expect(state?.dataset).toBe(url.searchParams.get("dataset"));
        expect(state?.spread?.join(",") ?? null).toBe(url.searchParams.get("spread"));
      }
      if (entry.type === "scenario") expect(parseSandboxQuery(url.search)).toEqual({
        tab: "quiz", scenario: url.searchParams.get("scenario"),
      });
      if (entry.type === "policy") expect(parseSandboxQuery(url.search)).toMatchObject({
        tab: "policy", curve: { preset: url.searchParams.get("preset"), status: "resolved" },
      });
    }
  });

  it("限制任务、题号、数据集、聚合口径、观察时点和有向列名，拒绝重复和跨源参数", () => {
    expect(parseWorkbenchQuery("?task=adf&task=arima")).toBeNull();
    expect(parseWorkbenchQuery("?task=upload")).toBeNull();
    expect(parseSandboxQuery("?tab=quiz&scenario=unknown")).toBeNull();
    expect(parseSandboxQuery("?tab=quiz&scenario=inversion&preset=steady")).toBeNull();
    const us = "?source=official&dataset=us_treasury_history";
    const cn = "?source=official&dataset=cn_monetary_vintages";
    expect(parseDataQuery(us + "&aggregation=mean")).toMatchObject({ aggregation: "mean" });
    expect(parseDataQuery(us + "&spread=ust_2y_pct,ust_10y_pct&aggregation=mean")).toMatchObject({
      spread: ["ust_2y_pct", "ust_10y_pct"], aggregation: "mean",
    });
    expect(parseDataQuery(cn + "&spread=cn_m2_yoy,cn_m1_yoy&definition=legacy&asOf=2025-02-14")).toMatchObject({
      spread: ["cn_m2_yoy", "cn_m1_yoy"], definition: "legacy", asOf: "2025-02-14",
    });
    expect(parseDataQuery("?source=simulation&dataset=us_cn_rates_fx_monthly&spread=us_2y,us_10y")).toMatchObject({
      spread: ["us_2y", "us_10y"],
    });
    for (const invalid of [
      us + "&aggregation=sum", us + "&spread=ust_10y_pct,unknown_col", cn + "&aggregation=mean",
      cn + "&definition=standard", cn + "&asOf=2025-02-29", cn + "&source=simulation",
      "?source=simulation&dataset=us_treasury_history", "?source=official&dataset=china_credit_macro_monthly",
      "?source=upload&dataset=secret", "?source=simulation&dataset=us_cn_rates_fx_monthly&spread=x,x",
      "?source=simulation&dataset=us_cn_rates_fx_monthly&spread=us_2y,not_a_col",
    ]) expect(parseDataQuery(invalid)).toBeNull();
  });
});
