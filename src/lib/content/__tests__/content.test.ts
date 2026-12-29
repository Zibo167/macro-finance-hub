import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import HomePage from "@/app/page";
import { MdxRenderer } from "@/components/mdx/MdxRenderer";
import { frontmatterSchema, getArticles, getSearchIndex } from "@/lib/content";
import { searchArticles, tokenize } from "@/lib/content/search";
import { solveMundellFleming } from "@/lib/quant/international";
import { calculateMoneyMultiplier, multiplierBenchmark } from "@/lib/quant/monetary";
import { scenarios } from "@/lib/quant/scenarios";
import { disciplineIds, type Article, type SearchEntry } from "@/types/content";

const chapters = {
  monetary: [
    "money-supply-and-credit-creation", "central-bank-and-monetary-policy",
    "interest-rates-and-yield-curve", "commercial-bank-alm", "inflation-and-financial-crisis",
  ],
  international: [
    "balance-of-payments", "exchange-rate-parity-and-trilemma", "mundell-fleming-and-trilemma",
    "fx-market-and-risk-hedging", "global-liquidity-and-usd-cycle",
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
  it("双学科各五章顺序与路径唯一，保留两篇样板文章，完整索引可序列化", () => {
    const expected = disciplineIds.flatMap(discipline =>
      chapters[discipline].map((slug, i) => ({
        discipline, slug, chapter: i + 1, href: `/knowledge/${discipline}/${slug}/`,
      })),
    );
    expect(articles.map(({ discipline, slug, chapter, href }) => ({ discipline, slug, chapter, href })))
      .toEqual(expected);
    expect(pages.size).toBe(10);
    expect(articles.map(article => article.title)).toEqual(expect.arrayContaining([
      "利率决定理论、泰勒规则与国债收益率曲线",
      "汇率决定理论：利率平价、抛补套利边界与蒙代尔-弗莱明“不可能三角”",
    ]));
    expect(index).toStrictEqual(articles.map(({ Content, toc, ...entry }) => entry));
    expect(JSON.parse(JSON.stringify(index))).toStrictEqual(index);
  });

  it("校验字段完整性、学科枚举、章节范围及正整数时长", () => {
    const { slug, href, sections, ...valid } = index[0];
    expect(frontmatterSchema.parse(valid)).toEqual(valid);
    for (const invalid of [
      { title: " " }, { subtitle: undefined }, { discipline: "finance" },
      { chapter: 0 }, { chapter: 6 }, { tags: [] }, { formulas: [""] },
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

  it("八道情景题的研读链接都能直达已渲染的章节", () => {
    expect(scenarios).toHaveLength(8);
    for (const scenario of scenarios) {
      expect(pages.has(scenario.href), scenario.title).toBe(true);
    }
  });
});

describe("文章算例与操演口径", () => {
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
