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
