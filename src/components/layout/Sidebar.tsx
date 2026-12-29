import Link from "next/link";
import { ChevronLeft, PanelLeft } from "lucide-react";
import { Drawer } from "@/components/ui/Drawer";
import { DisciplineIcon } from "@/components/ui/DisciplineIcon";
import { disciplines, disciplineIds, type Article } from "@/types/content";
import { TableOfContents } from "./TableOfContents";

export function Sidebar({ articles, current }: { articles: Article[]; current: Article }) {
  const nav = (
    <nav className="article-nav" aria-label="学科导航">
      <Link className="inline-flex items-center gap-1" href="/knowledge/">
        <ChevronLeft size={16} strokeWidth={1.65} /> 知识库目录
      </Link>
      {disciplineIds.map(id => (
        <section key={id}>
          <h2 className="flex items-center gap-2.5"><DisciplineIcon discipline={id} />{disciplines[id].name}</h2>
          {articles.filter(a => a.discipline === id).map(a => (
            <Link key={a.href} href={a.href} title={a.title} aria-current={current.href === a.href ? "page" : undefined}>
              <span>0{a.chapter}</span>{disciplines[id].topics[a.chapter - 1]}
            </Link>
          ))}
        </section>
      ))}
    </nav>
  );
  return (
    <>
      <aside className="reading-sidebar">{nav}</aside>
      <div className="reading-mobile">
        <Drawer title="学科导航与本文目录" trigger={<><PanelLeft size={17} strokeWidth={1.65} /> 学科与目录</>}>
          <TableOfContents items={current.toc} />
          {nav}
        </Drawer>
      </div>
    </>
  );
}
