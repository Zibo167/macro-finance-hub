import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import HomePage from "@/app/page";
import { MdxRenderer } from "@/components/mdx/MdxRenderer";
import { frontmatterSchema, getArticles, getSearchIndex } from "@/lib/content";
import { searchArticles, tokenize } from "@/lib/content/search";
import { loadMacroDataset, macroDatasets } from "@/lib/quant/datasets";
import { solveMundellFleming } from "@/lib/quant/international";
import { calculateMoneyMultiplier, multiplierBenchmark } from "@/lib/quant/monetary";
import { scenarios } from "@/lib/quant/scenarios";
import { disciplineIds, disciplines, type Article, type SearchEntry } from "@/types/content";

const chapters = {
  monetary: [
    "money-supply-and-credit-creation", "central-bank-and-monetary-policy",
    "interest-rates-and-yield-curve", "commercial-bank-alm", "inflation-and-financial-crisis",
    "shadow-banking-and-repo-markets", "quantitative-easing-and-balance-sheet",
    "cbdc-stablecoins-and-monetary-sovereignty", "fiscal-monetary-interaction-and-ftpl",
  ],
  international: [
    "balance-of-payments", "exchange-rate-parity-and-trilemma", "mundell-fleming-and-trilemma",
    "fx-market-and-risk-hedging", "global-liquidity-and-usd-cycle",
    "currency-crises-and-sudden-stops", "sovereign-debt-and-default-risk",
    "carry-trade-and-fx-factor-investing", "international-monetary-system-and-rmb",
  ],
};

let articles: Article[];
let index: SearchEntry[];
const pages = new Map<string, string>();

beforeAll(async () => {
  articles = await getArticles();
  index = await getSearchIndex();
  for (const article of articles) {
    pages.set(article.href, renderToStaticMarkup(createElement(MdxRenderer, { article })));
  }
});

describe("知识库构建", () => {
  it("双学科各九章顺序与路径唯一，保留两篇样板文章，完整索引可序列化", () => {
    for (const id of disciplineIds) {
      expect(new Set(disciplines[id].topics).size).toBe(9);
      expect(disciplines[id].topics).toHaveLength(9);
    }
    const expected = disciplineIds.flatMap(discipline =>
      chapters[discipline].map((slug, i) => ({
        discipline, slug, chapter: i + 1, href: `/knowledge/${discipline}/${slug}/`,
      })),
    );
    expect(articles.map(({ discipline, slug, chapter, href }) => ({ discipline, slug, chapter, href })))
      .toEqual(expected);
    expect(pages.size).toBe(18);
    expect(articles.map(article => article.title)).toEqual(expect.arrayContaining([
      "利率决定理论、泰勒规则与国债收益率曲线",
      "汇率决定理论：利率平价、抛补套利边界与蒙代尔-弗莱明“不可能三角”",
    ]));
    expect(index).toStrictEqual(articles.map(({ Content, toc, ...entry }) => entry));
    expect(JSON.parse(JSON.stringify(index))).toStrictEqual(index);
  });

  it("校验字段完整性、学科枚举、章节范围及正整数时长", () => {
    for (const { slug, href, sections, ...frontmatter } of index) {
      expect(frontmatterSchema.parse(frontmatter), slug).toEqual(frontmatter);
    }
    const { slug, href, sections, ...valid } = index[0];
    for (const invalid of [
      { title: " " }, { subtitle: undefined }, { discipline: "finance" },
      { chapter: 0 }, { chapter: 10 }, { tags: [] }, { formulas: [""] },
      { readingMinutes: 1.5 }, { readingMinutes: -1 },
    ]) {
      expect(frontmatterSchema.safeParse({ ...valid, ...invalid }).success).toBe(false);
    }
  });

  it("每章都包含公式推导、机制批注、数值表格及可定位的两级标题，索引不混入标记", () => {
    for (const article of articles) {
      const html = pages.get(article.href) ?? "";
      expect(html).toContain('class="formula not-prose"');
      expect(html.match(/class="katex-display"/g)?.length, article.slug).toBeGreaterThan(1);
      expect(html).not.toContain("katex-error");
      expect(html).toContain('<aside class="annotation ');
      expect(html).toContain('class="metric-table not-prose"');
      expect(html).toMatch(/<td>[^<]*\d/);
      for (const [table] of html.matchAll(/<table\b[\s\S]*?<\/table>/g)) {
        const rows = [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)];
        expect(rows.length, article.slug).toBeGreaterThan(1);
        // Both GFM and MetricTable use header cells, only MetricTable sets scope.
        const width = rows[0][1].match(/<th\b/g)?.length ?? 0;
        expect(width, article.slug).toBeGreaterThan(1);
        for (const [, row] of rows) {
          expect(row.match(/<t[dh]\b/g), article.slug).toHaveLength(width);
        }
      }
      expect(article.toc.map((item) => item.depth)).toEqual(expect.arrayContaining([2, 3]));
      expect(new Set(article.toc.map((item) => item.id)).size).toBe(article.toc.length);
      for (const heading of article.toc) {
        expect(html).toContain(`id="${heading.id}"`);
        expect(article.sections).toContainEqual(expect.objectContaining({
          id: heading.id, title: heading.title,
        }));
      }
      for (const { text } of article.sections) {
        expect(text).not.toMatch(/katex-html|FormulaBlock|MacroCallout|MetricTable|\\frac\{/);
      }
      for (const [, href] of html.matchAll(/href="(\/knowledge\/[^"]+)"/g)) {
        expect(pages.has(href), `${article.slug} → ${href}`).toBe(true);
      }
    }
  });

  it("十六道情景题的研读链接都能直达已渲染的章节", () => {
    expect(scenarios).toHaveLength(16);
    for (const scenario of scenarios) {
      expect(pages.has(scenario.href), scenario.title).toBe(true);
      expect(pages.get(scenario.href), scenario.title).toContain('class="katex-display"');
    }
  });
});

describe("文章算例与操演口径", () => {
  const percent = (value: number) => (value * 100).toFixed(4) + "%";
  const signed = (value: number) => (value < 0 ? "−" : "+") + Math.abs(value).toFixed(4);

  it("回购折扣与卖券压力算例计入卖券导致的抵押融资损失", () => {
    const table = index.find(entry => entry.slug === "shadow-banking-and-repo-markets")?.sections
      .find(section => section.text.includes("最低出售比例"))?.text;
    for (const [value, haircut, cash] of [[98, 0.05, 0], [100, 0.1, 0], [98, 0.1, 0], [98, 0.1, 4], [94, 0.1, 0]]) {
      const gap = 95 - cash - (1 - haircut) * value;
      const sale = 100 * gap / (haircut * value);
      expect(table).toContain(`${gap.toFixed(2)} ${sale.toFixed(4)}%`);
    }
  });

  it("缩表对照表逐项核对财政账户、隔夜逆回购与准备金变化", () => {
    const table = index.find(entry => entry.slug === "quantitative-easing-and-balance-sheet")?.sections
      .find(section => section.text.includes("负债端环境"))?.text;
    const formatChange = (value: number) => (value > 0 ? "+" : "") + value.toLocaleString("en-US").replace("-", "−");
    for (const [tga, rrp, other] of [[0, -600, 0], [-300, -500, 0], [0, -50, 0], [400, 0, 100]]) {
      const reserves = -600 - tga - rrp - other;
      expect(table).toContain([-600, tga, rrp, other, reserves].map(formatChange).join(" "));
    }
  });

  it("CBDC 存款迁移表分别复算再融资前后的流动性覆盖率和利息成本", () => {
    const table = index.find(entry => entry.slug === "cbdc-stablecoins-and-monetary-sovereignty")?.sections
      .find(section => section.text.includes("再融资后净息差"))?.text;
    for (const [rate, outflow] of [[0.015, 0], [0.0325, 25], [0.018, 20], [0.028, 20]]) {
      const stressed = 25 - 0.05 * outflow;
      const interest = rate * (100 - outflow) + 0.04 * (30 + outflow);
      expect(table).toContain([(30 - outflow) / stressed, 30 / stressed, (6.30 - interest) / 140].map(percent).join(" "));
    }
  });

  it("五个经济体的稳债盈余和临界实际利率满足债务率不变条件", () => {
    const table = index.find(entry => entry.slug === "fiscal-monetary-interaction-and-ftpl")?.sections
      .find(section => section.text.includes("压力所需盈余"))?.text;
    for (const debt of [0.643, 1.106, 1.221, 1.373, 2.524]) {
      const primary = [0.03, 0.04].map(rate => (rate - 0.02) * debt / 1.02);
      const critical = 0.02 + 0.01 * 1.02 / debt;
      expect(table).toContain([...primary, critical].map(percent).join(" "));
    }
  });

  it("货币第一章的降准表区分扩展乘数和计入定期存款的余额", () => {
    const article = index.find(entry => entry.slug === "money-supply-and-credit-creation");
    const table = article?.sections.find(section => section.title.includes("降准 50"))?.text;
    for (const [demandReserveRatio, currencyRatio, excessReserveRatio] of [
      [0.1, 0.2, 0.015], [0.095, 0.2, 0.015], [0.095, 0.2, 0.02], [0.095, 0.25, 0.015],
    ]) {
      const { multiplier } = calculateMoneyMultiplier({
        ...multiplierBenchmark, demandReserveRatio, currencyRatio, excessReserveRatio,
      });
      const broad = multiplier * (1 + multiplierBenchmark.timeDepositRatio / (1 + currencyRatio));
      const balance = (340 * broad).toLocaleString("en-US", {
        minimumFractionDigits: 4, maximumFractionDigits: 4,
      });
      expect(table).toContain([
        (100 * currencyRatio).toFixed(2) + "%", (100 * excessReserveRatio).toFixed(2) + "%",
        multiplier.toFixed(6), broad.toFixed(6), balance,
      ].join(" "));
    }
  });

  it("固定汇率的投机攻击时刻早于机械耗尽日期，兑换量与提前期吻合", () => {
    const table = index.find(entry => entry.slug === "currency-crises-and-sudden-stops")?.sections
      .find(section => section.text.includes("集中兑换量") && section.text.includes("攻击时点"))?.text;
    const leadYears = 5 / 12;
    for (const creditGrowth of [6, 12, 18]) {
      const months = 12 * 36 / creditGrowth;
      expect(table).toContain([creditGrowth.toFixed(2), "36.00", months, months - 12 * leadYears,
        (leadYears * creditGrowth).toFixed(2)].join(" "));
    }
  });

  it("主权债压力测试的价格与精确违约利差使用同一到期现金流", () => {
    const table = index.find(entry => entry.slug === "sovereign-debt-and-default-risk")?.sections
      .find(section => section.text.includes("债券价格"))?.text;
    for (const [probability, recovery] of [[0.02, 0.4], [0.05, 0.4], [0.1, 0.4], [0.1, 0.2]]) {
      const price = 100 * (1 - probability * (1 - recovery)) / 1.04;
      const spread = 10000 * (100 / price - 1.04);
      expect(table).toContain(`${price.toFixed(4)} ${spread.toFixed(4)}`);
    }
  });

  it("日元套息案例的利差、汇兑损益和月度收益与看板 CSV 一致", async () => {
    const meta = macroDatasets.find(entry => entry.id === "fx_carry_volatility_monthly")!;
    const { rows } = await loadMacroDataset(meta, path => readFile(join("public", path), "utf8"));
    const [july, august] = rows.filter(row => ["2024-07", "2024-08"].includes(row.date)).map(row => row.values);
    const carry = (july.us_jp_2y_spread! - july.us_mx_2y_spread!) / 1200;
    const fx = 100 * Math.log((august.usdjpy! / august.usdmxn!) / (july.usdjpy! / july.usdmxn!));
    const article = index.find(entry => entry.slug === "carry-trade-and-fx-factor-investing")!;
    const text = article.sections.find(section => section.text.includes("利差贡献"))?.text;
    expect(pages.get(article.href)).toContain(`href="${meta.path}"`);
    expect(text).toContain(carry.toFixed(4));
    expect(text).toContain(signed(fx));
    expect(text).toContain(signed(august.carry_excess_ret!) + "%");
    expect(august.carry_excess_ret).toBeCloseTo(carry + fx, 4);
  });

  it("离岸汇差按相对在岸报价的对数差计算，双向均扣减 20 bp", () => {
    const table = index.find(entry => entry.slug === "international-monetary-system-and-rmb")?.sections
      .find(section => section.text.includes("扣费后空间"))?.text;
    for (const offshore of [7.21, 7.235, 7.15]) {
      const gap = 10000 * Math.log(offshore / 7.2);
      expect(table).toContain([offshore.toFixed(4), signed(gap), signed(Math.abs(gap) - 20)].join(" "));
    }
  });

  it("国际第三章六种制度安排下三项独立冲击的产出变化均与求解器一致", () => {
    const article = index.find(entry => entry.slug === "mundell-fleming-and-trilemma");
    const table = article?.sections.find(section => section.title === "六组对照实验")?.text;
    const shocks = [{ fiscalShock: 1 }, { monetaryShock: 1 }, { foreignRateShock: 0.01 }];
    for (const regime of ["fixed", "floating"] as const) {
      for (const capitalMobility of ["low", "moderate", "perfect"] as const) {
        const changes = shocks.map(shock => {
          const { baseline, shocked } = solveMundellFleming({ regime, capitalMobility, ...shock });
          const delta = shocked.Y - baseline.Y;
          return (delta > 0 ? "+" : "") + delta.toFixed(6).replace("-", "−");
        });
        const label = { low: "低 · 100", moderate: "中 · 600", perfect: "完全" }[capitalMobility];
        expect(table).toContain([regime === "fixed" ? "固定" : "浮动", label, ...changes].join(" "));
      }
    }
  });
});

describe("首页知识导航", () => {
  let home: string;
  // Vitest runs next/link outside the Next build, without trailingSlash from next.config.
  const pagePath = (path: string) => path.endsWith("/") ? path : `${path}/`;

  beforeAll(async () => {
    home = renderToStaticMarkup(await HomePage());
  });

  it("首页与利率文章表 1 指向同一固定曲线，首页对照保留政策和看板口径", () => {
    const article = pages.get("/knowledge/monetary/interest-rates-and-yield-curve/")!;
    for (const markup of [home, article]) {
      expect(markup).toMatch(/href="\/sandbox\/?\?preset=article-table-1"/);
      expect(markup).toContain("复现本文曲线");
      expect(markup).toContain("文章模型 · 零息即期 · 固定参数");
      expect(markup).toContain("+54.03");
    }
    expect(home).toContain("政策情景 · 零息即期 · 基准稳健 +70.2 bp");
    expect(home).toContain("教学模拟 · 美债 · 2025-12 +70.0 bp");
  });

  it("两个学科各推荐一篇文章并按章节列出全部链接，四轮路线均已上线", () => {
    const cards = [...home.matchAll(/<section class="subject-card (\w+)">([\s\S]*?)<\/section>/g)];
    expect(cards.map(([, name]) => name)).toEqual(disciplineIds);
    for (const [, discipline, card] of cards) {
      const links = [...card.matchAll(/href="([^"]+)"/g)].map(([, url]) => pagePath(url));
      const [recommendation, ...catalog] = links;
      expect(catalog).toEqual(index.filter(a => a.discipline === discipline).map(a => a.href));
      expect(catalog).toContain(recommendation);
    }
    expect(home).toMatch(/href="\/sandbox\/?"/);
    expect(home).toMatch(/href="\/data\/?".*?R3<\/span><strong>数据看板<\/strong><small>已上线/);
    expect(home).toMatch(/href="\/workbench\/?".*?R4<\/span><strong>计量工作台<\/strong><small>已上线<\/small>/);
    expect(home.match(/<small>已上线<\/small>/g)).toHaveLength(4);
  });

  it("四张基准卡指向对应学科样板文中的真实标题锚点", () => {
    const anchors = [...home.matchAll(/href="([^"#]+)#([^"]+)"[^>]*><h3>([^<]+)<\/h3>/g)];
    const destinations = anchors.map(([, path, fragment, name]) => {
      const href = pagePath(path);
      const id = decodeURIComponent(fragment);
      const target = articles.find(article => article.href === href);
      expect(pages.get(href), name).toContain(`id="${id}"`);
      return [name, target?.slug, target?.toc.find(heading => heading.id === id)?.title];
    });
    expect(destinations).toEqual([
      ["泰勒规则基准利率", "interest-rates-and-yield-curve", "泰勒规则与政策惯性"],
      ["10Y−2Y 期限利差", "interest-rates-and-yield-curve", "六个期限的定价结果"],
      ["扩展货币乘数", "interest-rates-and-yield-curve", "银行体系中的货币创造"],
      ["USD/CNY 1Y 理论远期", "exchange-rate-parity-and-trilemma", "中美利差情景"],
    ]);
  });
});

describe("全文检索", () => {
  it.each([
    ["Haircut", "monetary", 6], ["ON RRP", "monetary", 7],
    ["CBDC", "monetary", 8], ["FTPL", "monetary", 9],
    ["Krugman", "international", 6], ["Eaton-Gersovitz", "international", 7],
    ["HML_FX", "international", 8], ["CNH", "international", 9],
  ] as const)("检索 %s 命中新章并定位渲染内容", (query, discipline, chapter) => {
    const hit = searchArticles(index, query).find(result =>
      result.article.discipline === discipline && result.article.chapter === chapter);
    const href = `/knowledge/${discipline}/${chapters[discipline][chapter - 1]}/`;
    expect(hit?.article.href).toBe(href);
    expect(hit?.snippet.trim()).toBeTruthy();
    const anchor = hit?.href.split("#")[1];
    if (anchor) expect(pages.get(href)).toContain(`id="${anchor}"`);
  });

  it("匹配实际学科、标题、副标题、标签和公式名称", () => {
    for (const article of index) {
      const fields = [article.discipline, article.title, article.subtitle, ...article.tags, ...article.formulas];
      for (const field of fields) {
        expect(searchArticles(index, field).map((result) => result.article)).toContain(article);
      }
    }
  });

  it("中英文混合词跨字段相交，允许大小写和连字符变体", () => {
    expect(tokenize("cIp CIP， 利率 ")).toEqual(["cip", "利率"]);
    expect(searchArticles(index, "国际金融学 cIp")[0].article.discipline).toBe("international");
    expect(searchArticles(index, "货币银行学 Nelson–Siegel")[0].article.discipline).toBe("monetary");
    expect(searchArticles(index, "国际金融学 无此关键词")).toEqual([]);
    expect(searchArticles(index, "  ").map((hit) => hit.article)).toEqual(index);
  });

  it.each([
    ["货币银行学 回存比例", "回存比例", "逐轮回存与几何级数"],
    ["QE 期限风险预算", "期限风险预算", "量化宽松与期限溢价"],
    ["定期存款如何进入乘数", "定期存款如何进入乘数", "定期存款如何进入乘数"],
    ["LCR 流入上限", "流入上限", "流动性覆盖率 LCR"],
    ["单次集中清算", "单次集中清算", "价格冲击如何反馈到卖单"],
    ["NIIP 暂时性减产", "暂时性减产", "跨期消费平滑与逆差的偿付"],
    ["CIP 授信额度", "授信额度", "交叉货币基差"],
    ["稳健标准误", "稳健标准误", "非抛补利率平价 UIP 与 Fama 检验"],
    ["7.027751", "7.027751", "中美利差情景"],
    ["海外紧缩为何", "海外紧缩为何", "反向检查汇率与政策溢出"],
    ["一阶敏感度与对冲", "一阶敏感度与对冲", "Delta 对冲比率"],
    ["351.7171", "351.7171", "广义美元指数与新兴市场主权利差"],
  ])("在实际正文、批注、算例和章节中定位「%s」", (query, text, heading) => {
    const [hit] = searchArticles(index, query);
    const section = hit.article.sections.find((item) => item.title === heading);
    expect(section?.id).toBeTruthy();
    expect(hit.href).toBe(`${hit.article.href}#${section?.id}`);
    expect(pages.get(hit.article.href)).toContain(`id="${section?.id}"`);
    expect(hit.snippet).toContain(text);
  });

  it("正文中间命中时返回上下文和章节深链，标题查询同样可跳转", () => {
    const section = { id: "example", title: "资本账户", text: "甲".repeat(110) + "跨境资金流" + "乙".repeat(120) };
    const [source] = index.filter(article => article.discipline === "international");
    const entry = { ...source, sections: [section] };
    const [hit] = searchArticles([entry], "国际金融学 跨境资金流");
    expect(hit.snippet).toContain("甲跨境资金流乙");
    expect(hit.snippet.length).toBeLessThan(100);
    expect(hit.href).toBe(`${entry.href}#example`);
    expect(searchArticles([entry], "资本账户")[0].href).toBe(hit.href);
  });
});
