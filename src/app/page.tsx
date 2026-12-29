import { readFile } from "node:fs/promises";
import { join } from "node:path";
import Link from "next/link";
import { ArrowRight, BookOpen, Clock3 } from "lucide-react";
import { SearchTrigger } from "@/components/search/GlobalSearchDialog";
import { getArticles } from "@/lib/content";
import { loadMacroDataset, macroDatasets } from "@/lib/quant/datasets";
import { disciplineIds, disciplines } from "@/types/content";
import { Benchmarks } from "@/components/ui/Benchmarks";
import { DisciplineIcon } from "@/components/ui/DisciplineIcon";
import { Engraving } from "@/components/ui/Engraving";
import { ArticleTitle } from "@/components/ui/ArticleTitle";

const roadmap = [
  ["研究知识库", "双学科专题、公式推导与全文检索", "/knowledge/"],
  ["实战操演", "政策模拟、抛补套利与情景测验", "/sandbox/"],
  ["数据看板", "宏观序列对比与利差分析", "/data/"],
  ["计量工作台", "时间序列建模与实证检验", "/workbench/"],
];

export default async function HomePage() {
  const rates = macroDatasets.find(meta => meta.id === "us_cn_rates_fx_monthly");
  if (!rates) throw new Error("宏观基准缺少中美利率与汇率样本");
  const [articles, sample] = await Promise.all([
    getArticles(),
    loadMacroDataset(rates, path => readFile(join(process.cwd(), "public", path), "utf8")),
  ]);
  return (
    <div className="wrap home">
      <section className="masthead">
        <div className="masthead-copy">
          <p className="eyebrow">Macro-Finance Research</p>
          <h1 className="editorial">宏观金融研究库</h1>
          <p className="intro">从利率曲线到汇率平价，研读<span>货币银行学</span>与<span>国际金融学</span>。结合公式推导与数值算例，理解宏观政策如何传导。</p>
          <div className="hero-actions flex items-center gap-3">
            <SearchTrigger large />
            <Link href={articles[0].href} className="button-primary">
              开始阅读 <ArrowRight size={17} strokeWidth={1.65} />
            </Link>
          </div>
        </div>
        <Engraving />
      </section>

      <Benchmarks articles={articles} sample={sample} />

      <section className="subjects">
        <div className="section-heading">
          <h2>学科版图</h2><span>Disciplines</span>
          <Link href="/knowledge/">浏览知识库 <ArrowRight size={15} strokeWidth={1.65} /></Link>
        </div>
        <div className="subject-grid">
          {disciplineIds.map(id => {
            const subject = disciplines[id];
            const chapters = articles.filter(a => a.discipline === id).sort((a, b) => a.chapter - b.chapter);
            const article = chapters.find(a => a.chapter === (id === "monetary" ? 3 : 2)) ?? chapters[0];
            return (
              <section className={`subject-card ${id}`} key={id}>
                <div className="subject-heading flex items-center gap-3.5">
                  <DisciplineIcon discipline={id} />
                  <div>
                    <h3 className="editorial">{subject.name}</h3>
                    <p>{id === "monetary" ? "Money & Banking" : "International Finance"}</p>
                  </div>
                  <span className="meta ml-auto">{chapters.length} 个专题</span>
                </div>
                <Link className="featured" href={article.href}>
                  <span className="flex items-center gap-2">
                    <BookOpen size={15} strokeWidth={1.65} /> 推荐研读
                    <span className="meta ml-2 inline-flex items-center gap-1">
                      <Clock3 size={13} strokeWidth={1.65} />{article.readingMinutes} 分钟
                    </span>
                  </span>
                  <strong><ArticleTitle title={article.title} /></strong>
                  <ArrowRight className="feature-arrow" size={20} strokeWidth={1.65} />
                </Link>
                <ol>
                  {chapters.map(({ chapter, href }) => (
                    <li key={href} data-published="true">
                      <span>0{chapter}</span>
                      <Link href={href}>{subject.topics[chapter - 1]}</Link>
                    </li>
                  ))}
                </ol>
              </section>
            );
          })}
        </div>
      </section>
      <section className="roadmap">
        <div className="section-heading"><h2>平台演进</h2><span>Roadmap</span></div>
        <ol>
          {roadmap.map(([title, description, href], i) => (
            <li key={title}>
              <Link href={href} className="block">
                <div className="flex items-center gap-2">
                  <span>R{i + 1}</span><strong>{title}</strong><small>已上线</small>
                  <ArrowRight size={15} strokeWidth={1.65} className="ml-auto" />
                </div>
                <p>{description}</p>
              </Link>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
