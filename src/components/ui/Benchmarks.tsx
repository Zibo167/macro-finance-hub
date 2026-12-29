import Link from "next/link";
import { ArrowRight, Info } from "lucide-react";
import type { Article } from "@/types/content";
import {
  buildNelsonSiegelCurve, calculateMoneyMultiplier, calculateTaylorRule,
  multiplierBenchmark, nelsonSiegelBenchmark, simulateCentralBankPolicy, steadyPolicy, taylorBenchmark,
} from "@/lib/quant/monetary";
import { articleCurveHref, articleCurvePreset, curveCsv, curveReproductionCode } from "@/lib/quant/curvePresets";
import type { MacroDataset } from "@/lib/quant/csv";
import { dashboardSpread } from "@/lib/quant/datasets";
import { calculateCoveredInterestParity, cipBenchmark } from "@/lib/quant/international";
import { MetadataDrawer, ScopeTag } from "./MetadataDrawer";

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
const bps = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)} bp`;

export function Benchmarks({ articles, sample }: { articles: Article[]; sample: MacroDataset }) {
  const money = articles.find(a => a.discipline === "monetary" && a.chapter === 3);
  const fx = articles.find(a => a.discipline === "international" && a.chapter === 2);
  if (!money || !fx) throw new Error("宏观基准缺少利率或汇率专题");
  const { targetRate } = calculateTaylorRule(taylorBenchmark);
  const { multiplier } = calculateMoneyMultiplier(multiplierBenchmark);
  const { forwardRate } = calculateCoveredInterestParity(cipBenchmark);
  const steps = Array.from({ length: 25 }, (_, i) => i / 24);
  const { points } = buildNelsonSiegelCurve(steps.map(t => 10 * t), nelsonSiegelBenchmark);
  const baseline = simulateCentralBankPolicy(steadyPolicy);
  const spread = sample.metadata?.spread;
  if (spread?.left !== "us_10y" || spread.right !== "us_2y" || spread.unit !== "bp") {
    throw new Error("请核对看板美债 10Y−2Y 利差口径");
  }
  const { latest } = dashboardSpread(sample.rows, spread);
  const dashboard = latest !== null && spread.sample
    ? `教学模拟 · 美债 · ${spread.sample.end} ${bps(latest)}` : "看板美债暂无成对有效值";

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
      scope: "文章算例 · 静态规则",
      reproduceHref: null as string | null,
    },
    {
      name: "10Y−2Y 期限利差",
      value: (articleCurvePreset.spreadBps > 0 ? "+" : "") + articleCurvePreset.spreadBps.toFixed(2),
      unit: "bp",
      notes: ["Nelson-Siegel", `λ = ${nelsonSiegelBenchmark.lambda.toFixed(2)}`],
      href: sectionLink(money, "六个期限"),
      label: "零至十年的 Nelson-Siegel 即期收益率曲线",
      values: points.map(point => point.yield),
      scope: articleCurvePreset.metadata.label,
      reproduceHref: articleCurveHref,
    },
    {
      name: "扩展货币乘数", value: multiplier.toFixed(4), unit: "倍",
      notes: [`活期准备金率 ${pct(multiplierBenchmark.demandReserveRatio)}`, `现金比率 ${pct(multiplierBenchmark.currencyRatio)}`],
      href: sectionLink(money, "银行体系"),
      label: "现金比率从零升至基准值时的货币乘数",
      values: steps.map(t => calculateMoneyMultiplier({
        ...multiplierBenchmark, currencyRatio: t * multiplierBenchmark.currencyRatio,
      }).multiplier),
      scope: "文章算例 · 广义乘数",
      reproduceHref: null as string | null,
    },
    {
      name: "USD/CNY 1Y 理论远期", value: forwardRate.toFixed(4), unit: "",
      notes: [`即期 ${cipBenchmark.spotRate.toFixed(2)}`, `利差 ${((cipBenchmark.domesticRate - cipBenchmark.foreignRate) * 10_000).toFixed(0)} bp`],
      href: sectionLink(fx, "中美利差"),
      label: "由即期至一年期的理论远期汇率",
      values: steps.map(t => t === 0 ? cipBenchmark.spotRate : calculateCoveredInterestParity({
        ...cipBenchmark, tenorYears: t * cipBenchmark.tenorYears,
      }).forwardRate),
      scope: "文章算例 · 抛补平价",
      reproduceHref: null as string | null,
    },
  ];

  return (
    <section className="benchmarks">
      <div className="section-heading">
        <h2>宏观基准</h2><span>Benchmarks</span>
        <p className="meta inline-flex items-center gap-1.5">
          <Info size={14} strokeWidth={1.65} /> 文章固定模型测算，非市场行情
        </p>
      </div>
      <div className="benchmark-grid">
        {items.map(({ name, value, unit, notes, href, values, label, scope, reproduceHref }) => (
          <article key={name} className="benchmark tabular-nums">
            <Link href={href} className="benchmark-main">
              <h3>{name}</h3>
              <div className="flex items-center justify-between gap-1.5">
                <strong>{value}<small>{unit}</small></strong>
                <ModelLine values={values} label={label} />
              </div>
              <p>{notes.map(note => <span key={note}>{note}</span>)}</p>
            </Link>
            <div className="benchmark-scope">
              <ScopeTag label={scope} kind="article" />
              {reproduceHref && (
                <Link href={reproduceHref} className="benchmark-reproduce">
                  复现本文曲线 <ArrowRight size={13} strokeWidth={1.65} />
                </Link>
              )}
            </div>
          </article>
        ))}
      </div>
      <MetadataDrawer
        metadata={articleCurvePreset.metadata}
        summary={`10Y−2Y 期限利差口径与参数（${baseline.metadata.label} ${bps(baseline.spreadBps)}，${dashboard}）`}
        code={curveReproductionCode(articleCurvePreset)}
        csv={curveCsv(articleCurvePreset)}
        csvFilename="article_table1_nelson_siegel.csv"
        compact
      />
    </section>
  );
}
