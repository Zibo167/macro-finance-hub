"use client";

import { useState } from "react";
import { ArrowRight, Clock3, Search, X } from "lucide-react";
import Link from "next/link";
import { disciplineIds, disciplines, type SearchEntry } from "@/types/content";
import { searchArticles } from "@/lib/content/search";
import { DisciplineIcon } from "@/components/ui/DisciplineIcon";
import { ArticleTitle } from "@/components/ui/ArticleTitle";

const filters = ["all", ...disciplineIds] as const;

export function KnowledgeCatalog({ index }: { index: SearchEntry[] }) {
  const [subject, setSubject] = useState<typeof filters[number]>("all");
  const [query, setQuery] = useState("");
  const articles = subject === "all" ? index : index.filter(a => a.discipline === subject);
  const matches = searchArticles(articles, query);
  return (
    <>
      <div className="catalog-tools flex flex-wrap items-center justify-between gap-5 border-b">
        <div role="group" aria-label="按学科筛选">
          {filters.map(filter => (
            <button key={filter} type="button" aria-pressed={subject === filter} onClick={() => setSubject(filter)}>
              {filter === "all" ? "全部" : disciplines[filter].name}
            </button>
          ))}
        </div>
        <div className="filter-field flex items-center gap-2">
          <Search size={17} strokeWidth={1.65} />
          <input className="min-w-0 flex-1" type="text" aria-label="筛选文章" value={query}
            onChange={event => setQuery(event.target.value)} placeholder="输入关键词筛选文章" />
          {query && <button type="button" aria-label="清空" onClick={() => setQuery("")}>
            <X size={16} strokeWidth={1.65} />
          </button>}
        </div>
      </div>
      <p className="meta my-5" role="status">共 {matches.length} 篇研究文章</p>
      <div className="subject-grid">
        {matches.map(({ article }) => {
          const { name, topics } = disciplines[article.discipline];
          return (
            <Link className="catalog-card" key={article.slug} href={article.href}>
              <div className="flex items-center gap-3">
                <DisciplineIcon discipline={article.discipline} />
                <strong>{name}</strong>
                <span className="meta ml-auto flex items-center gap-1.5">
                  <Clock3 size={14} strokeWidth={1.65} />{article.readingMinutes} 分钟
                </span>
              </div>
              <p className="meta">专题 0{article.chapter} · {topics[article.chapter - 1]}</p>
              <h2 className="editorial"><ArticleTitle title={article.title} /></h2>
              <p>{article.summary}</p>
              <div className="mt-auto flex flex-wrap items-center gap-2 pt-6">
                {article.formulas.map(name => <span className="formula-chip" key={name}>{name}</span>)}
                <ArrowRight size={19} strokeWidth={1.65} className="ml-auto" />
              </div>
            </Link>
          );
        })}
      </div>
      {!matches.length && <div className="empty-results">
        <p>没有符合当前条件的文章。</p>
        <button type="button" onClick={() => { setSubject("all"); setQuery(""); }}>清除筛选条件</button>
      </div>}
    </>
  );
}
