import Link from "next/link";
import { Info } from "lucide-react";
import type { Article } from "@/types/content";
import {
  buildNelsonSiegelCurve, calculateMoneyMultiplier, calculateTaylorRule,
  multiplierBenchmark, nelsonSiegelBenchmark, taylorBenchmark,
} from "@/lib/quant/monetary";
import { calculateCoveredInterestParity, cipBenchmark } from "@/lib/quant/international";

function ModelLine({ values, label }: { values: number[]; label: string }) {
  const low = Math.min(...values);
  const range = Math.max(...values) - low || 1;
  const points = values.map((value, i) => [
    3 + 90 * i / (values.length - 1),
    32 - 26 * (value - low) / range,
  ]);
  const last = points[points.length - 1];
  const coordinates = points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  return (
    <svg className="model-line" viewBox="0 0 98 38" role="img" aria-label={label}>
      <title>{label}</title>
      <polygon points={`3,37 ${coordinates} 93,37`} fill="currentColor" opacity="0.06" />
      <polyline points={coordinates} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
      <circle cx={last[0]} cy={last[1]} r="3.1" fill="currentColor" />
    </svg>
  );
}

function sectionLink(article: Article, text: string) {
  const section = article.toc.find(heading => heading.title.includes(text));
  return section ? `${article.href}#${section.id}` : article.href;
}

const pct = (v: number) => `${Number((v * 100).toFixed(2))}%`;

export function Benchmarks({ articles }: { articles: Article[] }) {
  const money = articles.find(a => a.discipline === "monetary" && a.chapter === 3);
  const fx = articles.find(a => a.discipline === "international" && a.chapter === 2);
  if (!money || !fx) throw new Error("宏观基准缺少利率或汇率专题");
  const { targetRate } = calculateTaylorRule(taylorBenchmark);
  const { multiplier } = calculateMoneyMultiplier(multiplierBenchmark);
  const { forwardRate } = calculateCoveredInterestParity(cipBenchmark);
  const steps = Array.from({ length: 25 }, (_, i) => i / 24);
  const { spread10Y2Y, points } = buildNelsonSiegelCurve(steps.map(t => 10 * t), nelsonSiegelBenchmark);

  const items = [
    {
      name: "泰勒规则基准利率", value: (100 * targetRate).toFixed(2), unit: "%",
      notes: [`通胀 ${pct(taylorBenchmark.inflationRate)}`, `产出缺口 ${pct(taylorBenchmark.outputGap)}`],
      href: sectionLink(money, "泰勒规则"),
      label: "通胀逐步从目标水平升至基准情景时的政策目标利率",
      values: steps.map(t => calculateTaylorRule({
        ...taylorBenchmark,
        inflationRate: taylorBenchmark.targetInflation + t * (taylorBenchmark.inflationRate - taylorBenchmark.targetInflation),
      }).targetRate),
    },
    {
      name: "10Y−2Y 期限利差", value: (spread10Y2Y > 0 ? "+" : "") + (10_000 * spread10Y2Y).toFixed(2), unit: "bp",
      notes: ["Nelson-Siegel", `λ = ${nelsonSiegelBenchmark.lambda.toFixed(2)}`],
      href: sectionLink(money, "六个期限"),
      label: "零至十年的 Nelson-Siegel 即期收益率曲线",
      values: points.map(point => point.yield),
    },
    {
      name: "扩展货币乘数", value: multiplier.toFixed(4), unit: "倍",
      notes: [`活期准备金率 ${pct(multiplierBenchmark.demandReserveRatio)}`, `现金比率 ${pct(multiplierBenchmark.currencyRatio)}`],
      href: sectionLink(money, "银行体系"),
      label: "现金比率从零升至基准值时的货币乘数",
      values: steps.map(t => calculateMoneyMultiplier({
        ...multiplierBenchmark, currencyRatio: t * multiplierBenchmark.currencyRatio,
      }).multiplier),
    },
    {
      name: "USD/CNY 1Y 理论远期", value: forwardRate.toFixed(4), unit: "",
      notes: [`即期 ${cipBenchmark.spotRate.toFixed(2)}`, `利差 ${((cipBenchmark.domesticRate - cipBenchmark.foreignRate) * 10_000).toFixed(0)} bp`],
      href: sectionLink(fx, "中美利差"),
      label: "由即期至一年期的理论远期汇率",
      values: steps.map(t => t === 0 ? cipBenchmark.spotRate : calculateCoveredInterestParity({
        ...cipBenchmark, tenorYears: t * cipBenchmark.tenorYears,
      }).forwardRate),
    },
  ];

  return (
    <section className="benchmarks">
      <div className="section-heading">
        <h2>宏观基准</h2><span>Benchmarks</span>
        <p className="meta inline-flex items-center gap-1.5">
          <Info size={14} strokeWidth={1.65} /> 模型测算，非市场行情
        </p>
      </div>
      <div className="benchmark-grid">
        {items.map(({ name, value, unit, notes, href, values, label }) => (
          <Link key={name} href={href} className="benchmark tabular-nums">
            <h3>{name}</h3>
            <div className="flex items-center justify-between gap-1.5">
              <strong>{value}<small>{unit}</small></strong>
              <ModelLine values={values} label={label} />
            </div>
            <p>{notes.map(note => <span key={note}>{note}</span>)}</p>
          </Link>
        ))}
      </div>
    </section>
  );
}
