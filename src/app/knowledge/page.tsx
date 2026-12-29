import { KnowledgeCatalog } from "@/components/search/KnowledgeCatalog";
import { getSearchIndex } from "@/lib/content";

export const metadata = { title: "知识库" };

export default async function KnowledgePage() {
  return (
    <div className="wrap catalog">
      <header>
        <p className="eyebrow">Research Library</p>
        <h1 className="editorial">知识库</h1>
      </header>
      <KnowledgeCatalog index={await getSearchIndex()} />
    </div>
  );
}
