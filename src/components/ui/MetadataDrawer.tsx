"use client";

import { useEffect, useState } from "react";
import { Check, Copy, Download, Info } from "lucide-react";
import type { MetricMetadata } from "@/lib/quant/metadata";

const kindLabels: Record<MetricMetadata["kind"], string> = {
  article: "文章模型",
  policy: "政策情景",
  simulation: "教学模拟",
  history: "历史观测",
  upload: "用户导入",
  private: "私人研究",
};

const parameterLabels: Record<string, string> = {
  beta0: "长期水平 β₀",
  beta1: "斜率因子 β₁",
  beta2: "曲率因子 β₂",
  lambda: "衰减尺度 λ",
  policyRate: "政策利率",
  demandReserveRatio: "存款准备金率",
  excessReserveRatio: "超额准备金率",
  currencyRatio: "现金漏损率",
  timeDepositRatio: "定期存款比率",
  timeReserveRatio: "定存准备金率",
  inflationExpectation: "通胀预期",
  outputGap: "产出缺口",
  monetaryBase: "基础货币",
  neutralRealRate: "中性实际利率",
  targetInflation: "目标通胀",
  termPremium: "期限溢价",
  inflationWeight: "通胀权重",
  outputWeight: "产出缺口权重",
  curvatureWeight: "曲率传导权重",
  frequency: "时间频率",
  dataset: "数据集标识",
  task: "所选模型",
  strategy: "样本处理策略",
  adfRegression: "ADF 回归设定",
  adfAutolag: "ADF 选阶准则",
  adfLag: "ADF 固定滞后",
  requestedD: "差分阶数设定",
  requestedMode: "VAR 输入设定",
  requestedLag: "VAR 滞后设定",
  regression: "ADF 回归设定",
  autolag: "滞后选阶准则",
  lag: "实际滞后",
  p: "AR 阶数 p",
  d: "差分阶数 d",
  q: "MA 阶数 q",
  h: "预测期数 h",
  transform: "序列变换",
  periodsPerYear: "年化期数",
  y: "因变量 Y",
  x: "自变量 X",
  mode: "VAR 实际变换",
  varGate: "VAR 准入状态",
  aggregation: "聚合口径",
  definition: "统计口径",
  asOf: "北京时间日终截止",
};

const timePrecisionLabels = {
  unknown: "未核实公告时点（不可用于严格实时回测）",
  cn_eod: "北京时间日终可见（不可视作盘中已知）",
  timestamp: "精确发布时间戳",
} as const;

function formatParamValue(key: string, value: string | number | boolean | null | undefined, unit?: string) {
  if (value == null) return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "string") return value;
  const formatted = Number.isInteger(value) ? String(value) : Number(value.toFixed(6)).toString();
  if (!unit) return formatted;
  if (unit === "小数") return `${formatted}（${Number((value * 100).toFixed(4))}%）`;
  return `${formatted} ${unit}`;
}

function triggerDownload(filename: string, content: string) {
  const blob = new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function ScopeTag({ label, kind }: { label: string; kind: MetricMetadata["kind"] }) {
  return <span className="scope-tag" data-kind={kind}>{label}</span>;
}

export function MetadataDrawer({
  metadata,
  summary = "口径、参数与来源",
  code,
  csv,
  csvFilename,
  compact = false,
}: {
  metadata: MetricMetadata | null | undefined;
  summary?: string;
  code?: string;
  csv?: string;
  csvFilename?: string;
  compact?: boolean;
}) {
  const [feedback, setFeedback] = useState<{ script: string; copied: boolean }>();
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(undefined), 1800);
    return () => clearTimeout(timer);
  }, [feedback]);
  if (!metadata) return null;
  const copied = feedback?.script === code ? feedback?.copied : undefined;
  const segmented = metadata.parameters.strategy === "segmented-diff";
  const params = Object.entries(metadata.parameters);
  const unitPairs = Object.entries(metadata.units).filter(([, u]) => u);

  return (
    <details className={compact ? "meta-drawer meta-compact" : "meta-drawer"}>
      <summary>
        <Info size={14} strokeWidth={1.65} />
        <span>{summary}</span>
        <ScopeTag label={metadata.label} kind={metadata.kind} />
      </summary>
      <div className="meta-body tabular-nums">
        <dl className="meta-dl">
          <div>
            <dt>口径类别</dt>
            <dd>{kindLabels[metadata.kind]}</dd>
          </div>
          <div>
            <dt>数据来源</dt>
            <dd className="meta-mono">{metadata.claimedSource
              ? `文件声明 · ${metadata.claimedSource}（${metadata.verifiedAgainstSnapshot ? "已核对快照" : "未经核对"}）`
              : metadata.source}</dd>
          </div>
          <div>
            <dt>数据版本</dt>
            <dd className="meta-mono">{metadata.version}</dd>
          </div>
          <div>
            <dt>样本区间</dt>
            <dd>
              {segmented ? "各连续区间分别列示，见分段表" : metadata.sample
                ? `${metadata.sample.start} 至 ${metadata.sample.end}（${metadata.sample.count} 期）`
                : metadata.kind === "article" || metadata.kind === "policy"
                  ? "期限截面模型（无历史时间样本）" : "当前区间无有效观测"}
            </dd>
          </div>
          {metadata.spread && (
            <div>
              <dt>利差配对与终点</dt>
              <dd>
                {metadata.spread.left} − {metadata.spread.right}（单位 {metadata.spread.unit}）
                {segmented ? " · 有效区间见分段表" : metadata.spread.sample
                  ? ` · 有效 ${metadata.spread.sample.start} 至 ${metadata.spread.sample.end}（${metadata.spread.sample.count} 期）`
                  : " · 当前区间无成对有效值"}
              </dd>
            </div>
          )}
          {metadata.observationDate && (
            <div>
              <dt>原始观测日期</dt>
              <dd className="meta-mono">{metadata.observationDate}</dd>
            </div>
          )}
          {metadata.snapshotId && (
            <div>
              <dt>快照标识与摘要</dt>
              <dd className="meta-mono" title={metadata.contentHash}>
                {metadata.snapshotId}
                {metadata.contentHash ? ` · ${metadata.contentHash.slice(0, 12)}…` : ""}
              </dd>
            </div>
          )}
          {metadata.sourceKind === "official" && (
            <>
              {metadata.definition && (
                <div>
                  <dt>统计定义与口径</dt>
                  <dd>{metadata.definition}{metadata.aggregation ? `（${metadata.aggregation === "mean" ? "月内有效日均值" : "月末最后有效值"}）` : ""}</dd>
                </div>
              )}
              {metadata.asOf && (
                <div>
                  <dt>截止日终（asOf）</dt>
                  <dd className="meta-mono">{metadata.asOf}</dd>
                </div>
              )}
              {metadata.timePrecision && (
                <div>
                  <dt>发布时点精度</dt>
                  <dd>
                    {timePrecisionLabels[metadata.timePrecision]}
                    {metadata.point_in_time === "unverified" ? " · point_in_time = unverified" : ""}
                  </dd>
                </div>
              )}
              {typeof metadata.validCount === "number" && (
                <div>
                  <dt>有效配对覆盖</dt>
                  <dd>
                    {metadata.validCount} {metadata.seriesId === "us_treasury_par_yield" ? "个有效配对日" : "个可见观察月"}
                    {metadata.lastPairDate ? ` · 最近配对 ${metadata.lastPairDate}` : ""}
                    {metadata.qualityFlag ? ` · ${metadata.qualityFlag}` : ""}
                  </dd>
                </div>
              )}
              {metadata.retrievedAt && (
                <div>
                  <dt>本地保存时间（UTC）</dt>
                  <dd className="meta-mono">{metadata.retrievedAt}</dd>
                </div>
              )}
            </>
          )}
          <div className="meta-wide">
            <dt>计算变换</dt>
            <dd>
              {metadata.transformation}
              {metadata.spread?.transformation ? `；利差公式：${metadata.spread.transformation}` : ""}
            </dd>
          </div>
          {params.length > 0 && (
            <div className="meta-wide">
              <dt>参数设定</dt>
              <dd className="meta-chips">
                {params.map(([key, value]) => (
                  <span key={key}>
                    {Object.hasOwn(parameterLabels, key) ? parameterLabels[key] : key} = {formatParamValue(key, value, metadata.units[key])}
                  </span>
                ))}
              </dd>
            </div>
          )}
          {unitPairs.length > 0 && (
            <div className="meta-wide">
              <dt>字段单位</dt>
              <dd className="meta-chips">
                {unitPairs.map(([key, unit]) => (
                  <span key={key}>{key}: {unit}</span>
                ))}
              </dd>
            </div>
          )}
          <div className="meta-wide">
            <dt>假设与口径说明</dt>
            <dd>{metadata.assumptions}</dd>
          </div>
        </dl>
        {(csv || code) && (
          <div className="meta-tools">
            {csv && csvFilename && (
              <button type="button" className="data-link" onClick={() => triggerDownload(csvFilename, csv)}>
                <Download size={14} strokeWidth={1.65} />导出带口径 CSV
              </button>
            )}
            {code && (
              <button type="button" className="data-link" onClick={async () => {
                try {
                  await navigator.clipboard.writeText(code);
                  setFeedback({ script: code, copied: true });
                } catch {
                  setFeedback({ script: code, copied: false });
                }
              }}>
                {copied ? <Check size={14} strokeWidth={1.65} /> : <Copy size={14} strokeWidth={1.65} />}
                {copied ? "已复制复现脚本" : copied === false ? "请展开下方脚本手动复制" : "复制 Python 复现脚本"}
              </button>
            )}
          </div>
        )}
        {code && (
          <details className="meta-code">
            <summary>查看口径复现 Python 脚本</summary>
            <pre tabIndex={0}><code>{code}</code></pre>
          </details>
        )}
      </div>
    </details>
  );
}
