import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, ChevronRight, Clock3 } from "lucide-react";
import { Sidebar } from "@/components/layout/Sidebar";
import { TableOfContents } from "@/components/layout/TableOfContents";
import { MdxRenderer } from "@/components/mdx/MdxRenderer";
import { ArticleTitle } from "@/components/ui/ArticleTitle";
import { getArticles } from "@/lib/content";
import { disciplines } from "@/types/content";

type Params = { discipline: string; slug: string };
type Props = { params: Promise<Params> };

export const dynamicParams = false;

export async function generateStaticParams(): Promise<Params[]> {
  return (await getArticles()).map(({ discipline, slug }) => ({ discipline, slug }));
}

async function getArticle({ discipline, slug }: Params) {
  const articles = await getArticles();
  const article = articles.find(a => a.slug === slug && a.discipline === discipline);
  if (!article) notFound();
  return { article, articles };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { article } = await getArticle(await params);
  return { title: article.title, description: article.summary, keywords: article.tags };
}

export default async function ReadingPage({ params }: Props) {
  const { article, articles } = await getArticle(await params);
  const next = articles.find(a => a.discipline !== article.discipline);
  return (
    <div className="reading-layout">
      <Sidebar articles={articles} current={article} />
      <article className="reading-column">
        <header className="article-header">
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/knowledge/">知识库</Link>
            <ChevronRight size={13} strokeWidth={1.65} />
            <span>{disciplines[article.discipline].name}</span>
            <ChevronRight size={13} strokeWidth={1.65} />
            <span>专题 0{article.chapter}</span>
            <span className="ml-auto inline-flex items-center gap-1.5"><Clock3 size={14} strokeWidth={1.65} />{article.readingMinutes} 分钟</span>
          </div>
          <h1 className="editorial"><ArticleTitle title={article.title} /></h1>
          <p>{article.subtitle}</p>
        </header>
        <MdxRenderer article={article} />
        {next && <Link className="cross-read" href={next.href}>
          <span className="meta">延伸阅读 · {disciplines[next.discipline].name}</span>
          <strong className="mt-2 flex items-center justify-between gap-6">{next.title}
            <ArrowRight size={20} strokeWidth={1.65} className="shrink-0" />
          </strong>
        </Link>}
      </article>
      <aside className="reading-outline">
        <TableOfContents items={article.toc} />
      </aside>
    </div>
  );
}
