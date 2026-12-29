import { disciplines, type SearchEntry, type SearchResult } from "@/types/content";

export function tokenize(query: string): string[] {
  const terms = query.toLowerCase().split(/[\s，,、；;‐‑–—−-]+/);
  return [...new Set(terms.filter(Boolean))];
}

function excerpt(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const hits = terms.map((term) => lower.indexOf(term)).filter((pos) => pos >= 0);
  if (hits.length === 0) return text;
  const start = Math.max(0, Math.min(...hits) - 20);
  const end = start + 96;
  return (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
}

export function searchArticles(index: readonly SearchEntry[], query: string): SearchResult[] {
  const terms = tokenize(query);
  if (!terms.length) {
    return index.map((article) => ({ article, href: article.href, snippet: article.summary }));
  }

  const matches: (SearchResult & { score: number })[] = [];
  for (const article of index) {
    const discipline = disciplines[article.discipline];
    const metadata = [
      article.subtitle, article.summary, article.discipline,
      discipline.topics[article.chapter - 1], ...article.tags, ...article.formulas,
    ];
    const title = `${article.title} ${discipline.name}`.toLowerCase();
    const fields = metadata.join(" ").toLowerCase();
    const sections = article.sections.map(({ id, title, text }) => ({
      id,
      text: title && text ? `${title} · ${text}` : title || text,
      heading: title.toLowerCase(),
      body: text.toLowerCase(),
    }));

    // Each term must occur somewhere in the article, even when the terms span fields.
    const weights = terms.map((term) => {
      if (title.includes(term)) return 5;
      if (fields.includes(term)) return 3;
      if (sections.some((section) => section.heading.includes(term))) return 2;
      return sections.some((section) => section.body.includes(term)) ? 1 : 0;
    });
    if (weights.includes(0)) continue;

    let href = article.href;
    let snippet = metadata.find((value) =>
      terms.some((term) => !title.includes(term) && value.toLowerCase().includes(term)),
    ) ?? article.summary;
    // A broad tag such as CIP must not hide a more specific match in the body.
    const bodyTerms = terms.filter((_, i) => weights[i] <= 2);
    const focus = bodyTerms.length ? bodyTerms : terms;
    let best = 0;
    for (const section of sections) {
      const hits = focus.filter((term) => section.heading.includes(term) || section.body.includes(term));
      const rank = hits.length * 2 + Number(hits.some((term) => section.heading.includes(term)));
      if (rank > best) {
        best = rank;
        snippet = section.text;
        href = section.id ? `${article.href}#${section.id}` : article.href;
      }
    }
    const score = weights.reduce<number>((sum, weight) => sum + weight, 0);
    matches.push({ article, href, snippet: excerpt(snippet, focus), score });
  }
  return matches.sort((a, b) => b.score - a.score).map(({ score, ...match }) => match);
}
