// Keep related words together while allowing long clauses to wrap on narrow screens.
export function ArticleTitle({ title }: { title: string }) {
  return title.split(/(?<=[、：])|(?=与|“)/u).map((clause, i) => (
    <span className="inline-block max-w-full" key={i}>{clause}</span>
  ));
}
