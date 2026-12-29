"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { articleCurveHref, articleCurvePreset, curveCsv, curveReproductionCode } from "@/lib/quant/curvePresets";
import { MetadataDrawer, ScopeTag } from "./MetadataDrawer";

export function ArticleCurveReproduce() {
  const { spreadBps, params, metadata } = articleCurvePreset;
  const pct = (v: number) => `${(v * 100).toFixed(2)}%`;

  return (
    <aside className="article-reproduce not-prose" aria-label="复现表 1 收益率曲线">
      <div className="reproduce-top">
        <div>
          <div className="reproduce-tags">
            <ScopeTag label={metadata.label} kind={metadata.kind} />
            <span className="reproduce-spread tabular-nums">10Y−2Y = +{spreadBps.toFixed(2)} bp</span>
          </div>
          <p className="reproduce-params tabular-nums">
            固定系数：β₀ = {pct(params.beta0)} · β₁ = {pct(params.beta1)} · β₂ = {pct(params.beta2)} · λ = {params.lambda.toFixed(2)} 年（与操演政策情景及看板模拟序列独立）
          </p>
        </div>
        <Link href={articleCurveHref} className="button-primary reproduce-cta">
          复现本文曲线 <ArrowRight size={16} strokeWidth={1.65} />
        </Link>
      </div>
      <MetadataDrawer
        metadata={metadata}
        summary="查看表 1 参数口径、CSV 导出与 Python 复现代码"
        code={curveReproductionCode(articleCurvePreset)}
        csv={curveCsv(articleCurvePreset)}
        csvFilename="article_table1_nelson_siegel.csv"
        compact
      />
    </aside>
  );
}
