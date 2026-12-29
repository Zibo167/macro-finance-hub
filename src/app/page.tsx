import Link from "next/link";
import { ArrowRight, BookOpen, Clock3 } from "lucide-react";
import { SearchTrigger } from "@/components/search/GlobalSearchDialog";
import { getArticles } from "@/lib/content";
import { disciplines } from "@/types/content";
import { Benchmarks } from "@/components/ui/Benchmarks";
import { DisciplineIcon } from "@/components/ui/DisciplineIcon";
import { Engraving } from "@/components/ui/Engraving";
import { ArticleTitle } from "@/components/ui/ArticleTitle";

const roadmap = [
  ["研究知识库", "双学科专题、公式推导与全文检索"],
  ["实战操演", "政策模拟、抛补套利与情景测验"],
  ["数据看板", "宏观序列对比与利差分析"],
  ["计量工作台", "时间序列建模与实证检验"],
];

export default async function HomePage() {
  const articles = await getArticles();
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

      <Benchmarks articles={articles} />

      <section className="subjects">
        <div className="section-heading">
          <h2>学科版图</h2><span>Disciplines</span>
          <Link href="/knowledge/">浏览知识库 <ArrowRight size={15} strokeWidth={1.65} /></Link>
        </div>
        <div className="subject-grid">
          {articles.map(article => {
            const id = article.discipline;
            const subject = disciplines[id];
            return (
              <section className={`subject-card ${id}`} key={id}>
                <div className="subject-heading flex items-center gap-3.5">
                  <DisciplineIcon discipline={id} />
                  <div>
                    <h3 className="editorial">{subject.name}</h3>
                    <p>{id === "monetary" ? "Money & Banking" : "International Finance"}</p>
                  </div>
                  <span className="meta ml-auto">{subject.topics.length} 个专题</span>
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
                  {subject.topics.map((topic, i) => (
                    <li key={topic} data-published={article.chapter === i + 1}>
                      <span>0{i + 1}</span>
                      {article.chapter === i + 1 ? <Link href={article.href}>{topic}</Link> : topic}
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
          {roadmap.map(([title, description], i) => (
            <li key={title}>
              <div className="flex items-center gap-2">
                <span>R{i + 1}</span><strong>{title}</strong>
                <small>{i === 0 ? "已上线" : "规划中"}</small>
              </div>
              <p>{description}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
