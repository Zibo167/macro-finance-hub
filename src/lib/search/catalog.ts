import { normalizeSearchQuery, searchArticles, tokenize } from "@/lib/content/search";
import { serializeCurveState } from "@/lib/quant/curvePresets";
import { macroDatasets } from "@/lib/quant/datasets";
import { policyPresets } from "@/lib/quant/monetary";
import { scenarios } from "@/lib/quant/scenarios";
import {
  catalogGroups, type CatalogEntry, type CatalogResults, type CatalogSource, type CatalogType, type SearchEntry,
} from "@/types/content";
import { tasks } from "./links";

const treasury = "/data/?source=official&dataset=us_treasury_history";
const monetary = "/data/?source=official&dataset=cn_monetary_vintages";
const simulation = (dataset: string) => `/data/?source=simulation&dataset=${dataset}`;
const yields = ["10Y−2Y", "期限利差", "美债利差"];
const scissors = ["M1−M2", "剪刀差", "增速差"];
const models = {
  adf: ["ADF 单位根检验", "检验原序列与一阶差分的平稳性。"],
  arima: ["ARIMA 时间序列预测", "选择自回归、差分和移动平均阶数。"],
  garch: ["GARCH(1,1) 条件波动率", "估计波动率聚集和条件方差。"],
  coint_var: ["协整与 VAR", "相关性、Engle–Granger 检验与向量自回归脉冲响应。"],
};

function entry(
  type: CatalogType, key: string, sourceKind: CatalogSource, title: string, href: string, summary: string,
  aliases: string[] = [],
): CatalogEntry {
  return { id: `${type}:${key}`, type, group: catalogGroups[type], sourceKind, title, href, summary, aliases };
}

/** Keep the catalog serializable. Only the exercise prompt, never its answers, enters the index. */
export function buildSearchCatalog(articles: readonly SearchEntry[]): CatalogEntry[] {
  return [
    ...tasks.map(task => entry("model", task, "研究工具", models[task][0],
      `/workbench/?task=${task}`, models[task][1], [task])),
    entry("indicator", "cn-simulation", "教学模拟", "中国 M1−M2 剪刀差",
      simulation("china_credit_macro_monthly") + "&spread=m1_yoy,m2_yoy",
      "M1 同比减 M2 同比，单位为百分点。", scissors),
    entry("indicator", "cn-official", "历史观测", "中国 M1−M2 剪刀差 · 新口径",
      monetary + "&spread=cn_m1_yoy,cn_m2_yoy&definition=m1_2025",
      "按北京时间日终选择可见版本，区分原口径与新口径回溯。", scissors),
    entry("indicator", "us-simulation", "教学模拟", "美债 10Y−2Y 期限利差",
      simulation("us_cn_rates_fx_monthly") + "&spread=us_10y,us_2y",
      "教学样本中的十年期减两年期利率，单位为 bp。", yields),
    entry("indicator", "us-official", "历史观测", "美债 10Y−2Y 期限利差",
      treasury + "&spread=ust_10y_pct,ust_2y_pct&aggregation=eom",
      "恒定期限名义平价收益率，月末取最后有效同日配对。", yields),
    ...macroDatasets.map(data => entry("dataset", data.id, "教学模拟", data.name, simulation(data.id),
      data.description, [data.id, ...data.columns.flatMap(column => [column.key, column.label])])),
    entry("dataset", "us_treasury_par_yield", "历史观测", "美国财政部名义平价收益率",
      treasury, "按有效同日配对查看月末与月均利差。", [...yields, "us_treasury_par_yield", "us_treasury_history"]),
    entry("dataset", "cn_monetary_vintages", "历史观测", "中国人民银行 M1 与 M2 同比",
      monetary, "按统计口径和可见日期查询非连续观察月。", [...scissors, "cn_monetary_vintages"]),
    ...articles.map(article => {
      const rates = article.slug === "interest-rates-and-yield-curve";
      return {
        ...entry("article", article.slug, "文章模型", article.title, article.href, article.summary,
          rates ? [...yields, "表 1"] : []),
        article,
      };
    }),
    ...policyPresets.map(([title, , preset]) => entry("policy", preset, "政策情景", `政策操演 · ${title}`,
      "/sandbox/" + serializeCurveState({ preset }), "央行政策与零息即期收益率曲线。",
      preset === "steady" ? yields : [preset])),
    ...scenarios.map((scenario, index) => entry("scenario", scenario.id, "政策情景",
      `第 ${String(index + 1).padStart(2, "0")} 题 · ${scenario.title}`,
      `/sandbox/?tab=quiz&scenario=${scenario.id}`, scenario.background + scenario.event,
      [scenario.id, scenario.market, scenario.reading])),
  ];
}

/** Reverse queries require an explicit comparison choice before opening a forward spread. */
export function searchCatalog(index: readonly CatalogEntry[], query: string): CatalogResults {
  const normalized = normalizeSearchQuery(query);
  const reversedYield = /(^|[^0-9])2y-10y/.test(normalized);
  if (reversedYield || normalized.includes("m2-m1")) {
    const [requested, available, target] = reversedYield
      ? ["2Y−10Y", "10Y−2Y", "indicator:us-official"] : ["M2−M1", "M1−M2", "indicator:cn-official"];
    return {
      groups: [],
      directionNotice: {
        message: `${requested} 与站内 ${available} 的减法方向相反。同一对观测的差值互为相反数。`,
        label: `对照查看 ${available}（历史观测）`,
        href: index.find(item => item.id === target)?.href ?? (reversedYield ? treasury : monetary),
      },
    };
  }

  const terms = tokenize(normalized);
  const articles = index.flatMap(item => item.article ? [item.article] : []);
  const matches = searchArticles(articles, normalized);
  const byArticle = new Map(matches.map((match, rank) => [match.article, { ...match, rank }]));
  const groups: CatalogResults["groups"] = [];
  for (const type of Object.keys(catalogGroups) as CatalogType[]) {
    const hits: { item: CatalogEntry; rank: number }[] = [];
    for (const item of index) {
      if (item.type !== type) continue;
      const match = item.article && byArticle.get(item.article);
      const fields = normalizeSearchQuery([item.title, item.group, item.sourceKind, item.summary, ...item.aliases].join(" "));
      if (!match && !terms.every(term => fields.includes(term))) continue;
      const table = item.article?.slug === "interest-rates-and-yield-curve" && normalized.includes("10y-2y")
        ? item.article.sections.find(section => section.title === "六个期限的定价结果") : null;
      const hit = table ? { ...item, href: `${item.href}#${table.id}`, summary: "表 1 · 国债零息曲线与 10Y−2Y 期限利差" }
        : match ? { ...item, href: match.href, summary: match.snippet } : item;
      hits.push({ item: hit, rank: match?.rank ?? matches.length });
    }
    if (hits.length) {
      const entries = hits.sort((a, b) => a.rank - b.rank).map(hit => hit.item);
      groups.push({ type, group: catalogGroups[type], entries });
    }
  }
  return { groups, directionNotice: null };
}
