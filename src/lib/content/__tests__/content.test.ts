import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { MdxRenderer } from "@/components/mdx/MdxRenderer";
import { frontmatterSchema, getArticles, getSearchIndex } from "@/lib/content";
import { searchArticles, tokenize } from "@/lib/content/search";
import type { Article, SearchEntry } from "@/types/content";

let articles: Article[];
let index: SearchEntry[];

beforeAll(async () => {
  articles = await getArticles();
  index = await getSearchIndex();
});

describe("知识库构建", () => {
  it("两篇研究都来自对应的学科目录，搜索条目可直接序列化", () => {
    expect(articles.map((article) => article.href)).toEqual([
      "/knowledge/monetary/interest-rates-and-yield-curve/",
      "/knowledge/international/exchange-rate-parity-and-trilemma/",
    ]);
    expect(articles.map((article) => article.title)).toEqual([
      "利率决定理论、泰勒规则与国债收益率曲线",
      "汇率决定理论：利率平价、抛补套利边界与蒙代尔-弗莱明“不可能三角”",
    ]);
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

  it("渲染行间公式、数据表和可定位的两级标题，检索文本不混入标记", () => {
    for (const article of articles) {
      const html = renderToStaticMarkup(createElement(MdxRenderer, { article }));
      expect(html).toContain('class="katex-display"');
      expect(html).not.toContain("katex-error");
      expect(html).toContain("<table");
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
    }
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
    ["CIP 授信额度", "授信额度", "交叉货币基差"],
    ["稳健标准误", "稳健标准误", "非抛补利率平价 UIP 与 Fama 检验"],
    ["7.027751", "7.027751", "中美利差情景"],
    ["定期存款如何进入乘数", "定期存款如何进入乘数", "定期存款如何进入乘数"],
  ])("在实际正文、批注、算例和章节中定位「%s」", (query, text, heading) => {
    const [hit] = searchArticles(index, query);
    const section = hit.article.sections.find((item) => item.title === heading);
    expect(section?.id).toBeTruthy();
    expect(hit.href).toBe(`${hit.article.href}#${section?.id}`);
    expect(hit.snippet).toContain(text);
  });

  it("正文中间命中时返回上下文和章节深链，标题查询同样可跳转", () => {
    const section = { id: "example", title: "资本账户", text: "甲".repeat(110) + "跨境资金流" + "乙".repeat(120) };
    const entry = { ...index[1], sections: [section] };
    const [hit] = searchArticles([entry], "国际金融学 跨境资金流");
    expect(hit.snippet).toContain("甲跨境资金流乙");
    expect(hit.snippet.length).toBeLessThan(100);
    expect(hit.href).toBe(`${entry.href}#example`);
    expect(searchArticles([entry], "资本账户")[0].href).toBe(hit.href);
  });
});
