import type { MDXContent } from "mdx/types";

export const disciplineIds = ["monetary", "international"] as const;
export type Discipline = (typeof disciplineIds)[number];

export const disciplines = {
  monetary: {
    name: "货币银行学",
    topics: [
      "货币供给与创造机制",
      "中央银行与货币政策工具",
      "利率决定理论与期限结构（收益率曲线）",
      "商业银行资产负债管理（ALM）",
      "通货膨胀与金融危机传导",
      "影子银行、回购市场与抵押品乘数",
      "量化宽松、量化紧缩与影子利率",
      "数字货币、稳定币与货币主权",
      "财政货币协调与价格水平财政理论（FTPL）",
    ],
  },
  international: {
    name: "国际金融学",
    topics: [
      "国际收支平衡表（BoP）",
      "汇率决定理论（PPP 购买力平价、IRP 利率平价）",
      "蒙代尔-弗莱明模型与“不可能三角”",
      "外汇市场与汇率风险对冲",
      "全球流动性与美元周期",
      "货币危机三代模型与资本突然中断",
      "主权债务定价与主权银行风险传导",
      "外汇套息交易、崩盘风险与因子定价",
      "国际货币体系与人民币国际化",
    ],
  },
} as const;

export interface Frontmatter {
  title: string;
  subtitle: string;
  discipline: Discipline;
  chapter: number;
  summary: string;
  tags: string[];
  formulas: string[];
  readingMinutes: number;
}

export interface TocItem {
  id: string;
  title: string;
  depth: 2 | 3;
}

export interface SearchEntry extends Frontmatter {
  slug: string;
  href: string;
  sections: { id: string; title: string; text: string }[];
}

export interface Article extends SearchEntry {
  toc: TocItem[];
  Content: MDXContent;
}

export interface SearchResult {
  article: SearchEntry;
  href: string;
  snippet: string;
}

export const catalogGroups = {
  model: "计量模型",
  indicator: "派生指标",
  dataset: "数据集",
  article: "知识库文章",
  policy: "政策操演",
  scenario: "情景测验题",
} as const;

export type CatalogType = keyof typeof catalogGroups;
export type CatalogSource = "历史观测" | "教学模拟" | "文章模型" | "政策情景" | "研究工具";

export interface CatalogEntry {
  id: string;
  type: CatalogType;
  group: (typeof catalogGroups)[CatalogType];
  sourceKind: CatalogSource;
  title: string;
  href: string;
  summary: string;
  aliases: string[];
  article?: SearchEntry;
}

export interface CatalogResults {
  groups: { type: CatalogType; group: CatalogEntry["group"]; entries: CatalogEntry[] }[];
  directionNotice: { message: string; label: string; href: string } | null;
}
