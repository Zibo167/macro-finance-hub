import type { ReactNode } from "react";
import { ChartNoAxesCombined, Landmark, Workflow } from "lucide-react";
import { ArticleCurveReproduce } from "@/components/ui/ArticleCurveReproduce";
import type { Article } from "@/types/content";

function FormulaBlock({ title, number, note, children }: {
  title: string;
  number: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <figure className="formula not-prose">
      <figcaption className="flex items-baseline justify-between gap-4">
        <strong>{title}</strong><span>{number}</span>
      </figcaption>
      <div tabIndex={0} role="region" aria-label={title} className="equation">{children}</div>
      {note && <p>{note}</p>}
    </figure>
  );
}

const callouts = {
  mechanism: { label: "传导机制", icon: Workflow },
  policy: { label: "政策解读", icon: Landmark },
  empirical: { label: "实证观察", icon: ChartNoAxesCombined },
};

function MacroCallout({ variant, title, children }: {
  variant: keyof typeof callouts;
  title: string;
  children: ReactNode;
}) {
  const { label, icon: Icon } = callouts[variant];
  return (
    <aside className={`annotation ${variant}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5">
          <Icon size={16} strokeWidth={1.65} />{label}
        </span>
        <strong>{title}</strong>
      </div>
      {children}
    </aside>
  );
}

function MetricTable({ caption, columns, rows }: {
  caption: string;
  columns: string[];
  rows: (string | number)[][];
}) {
  return (
    <figure className="metric-table not-prose">
      <figcaption>{caption}</figcaption>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={caption}>
        <table aria-label={caption}>
          <thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
          <tbody>
            {rows.map(([label, ...values], i) => (
              <tr key={i}>
                <th scope="row">{label}</th>
                {values.map((value, j) => <td key={j}>{value}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

const components = { FormulaBlock, MacroCallout, MetricTable, ArticleCurveReproduce };

export function MdxRenderer({ article }: { article: Article }) {
  const { Content } = article;
  return <div className="prose article-body"><Content components={components} /></div>;
}
