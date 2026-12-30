import { ArrowUpDown, CalendarCheck2, TriangleAlert } from "lucide-react";
import type { TimeIndexAudit } from "@/lib/quant/timeIndex";

export const frequencyLabels = {
  annual: "年度",
  quarterly: "季度",
  monthly: "月度",
  weekly: "统计周",
  market_day: "交易日",
  daily: "自然日",
} as const;

function formatDates(dates: readonly string[], limit = 6, count = dates.length) {
  if (!dates.length) return "无";
  const head = dates.slice(0, limit).join("、");
  return count > limit ? `${head} 等共 ${count} 期` : head;
}

export function TimeAuditBanner({
  audit,
  columns,
  columnLabels,
  scopeLabel = "当前选列",
}: {
  audit: TimeIndexAudit;
  columns: readonly string[];
  columnLabels?: Record<string, string>;
  scopeLabel?: string;
}) {
  const hasGaps = audit.after.gapCount > 0;
  const hasRawGaps = audit.before.gapCount > 0;
  const hasMissing = Object.values(audit.missingByColumn).some(list => list.length > 0);
  const hasTrim = audit.trimmedStart > 0 || audit.trimmedEnd > 0;
  const hasIssue = hasGaps || hasRawGaps || audit.wasUnsorted || audit.alignmentLoss > 0 || audit.duplicates.length > 0;
  const labelOf = (key: string) => columnLabels?.[key] && columnLabels[key] !== key ? `${columnLabels[key]} (${key})` : key;
  const blocked = audit.duplicates.length > 0 || audit.after.count === 0;

  return (
    <section
      className="audit-banner tabular-nums"
      data-tone={hasGaps || blocked ? "warning" : hasIssue ? "info" : "ok"}
      aria-label="时间序列日历审计"
    >
      <div className="audit-head">
        {hasGaps || blocked
          ? <TriangleAlert size={16} strokeWidth={1.65} />
          : audit.wasUnsorted
            ? <ArrowUpDown size={16} strokeWidth={1.65} />
            : <CalendarCheck2 size={16} strokeWidth={1.65} />}
        <strong>
          {audit.duplicates.length
            ? `${scopeLabel}存在重复日期（${formatDates(audit.duplicates.map(item => item.date))}），请先核对冲突值`
            : audit.after.count === 0
            ? `${scopeLabel}没有完整观测`
            : hasGaps
            ? `${scopeLabel}存在 ${audit.after.gapCount} 期中间时间断点（严禁跨缺口差分）`
            : audit.wasUnsorted
              ? `${scopeLabel}原表乱序，已按日历升序重排且无中间断点`
              : `${scopeLabel}日历连续 · ${audit.after.count} 期完整观测`}
        </strong>
        {audit.frequency && <span className="audit-freq">{frequencyLabels[audit.frequency]}序列</span>}
      </div>
      <div className="audit-metrics">
        <span>清洗前：{audit.before.start ?? "—"} 至 {audit.before.end ?? "—"}（{audit.before.count} 行，缺期 {audit.before.gapCount}）</span>
        <span>清洗后：{audit.after.start ?? "—"} 至 {audit.after.end ?? "—"}（{audit.after.count} 期，中间断点 {audit.after.gapCount}）</span>
        {hasTrim && <span>首尾裁剪：首端 {audit.trimmedStart} 期 / 末端 {audit.trimmedEnd} 期</span>}
        {audit.alignmentLoss > 0 && <span>{columns.length > 1 ? "多列对齐剔除" : "本列缺失剔除"}：{audit.alignmentLoss} 行</span>}
        {audit.structuralEmptyMonths !== undefined && audit.structuralEmptyMonths > 0 && (
          <span>结构性非季末空月：{audit.structuralEmptyMonths} 个（非漏报）</span>
        )}
        {audit.dateOffsetCount !== undefined && audit.dateOffsetCount > 0 && (
          <span>周内节假日偏移：{audit.dateOffsetCount} 期</span>
        )}
      </div>
      {audit.calendarNote && <p className="audit-note">{audit.calendarNote}</p>}
      {audit.mixedQuarterMonthlyBlock && <p className="audit-note"><strong>混频拦截：</strong>{audit.mixedQuarterMonthlyBlock}</p>}
      {audit.wasUnsorted && (
        <p className="audit-note">检测到原始文件日期乱序，已自动按日历升序排列并同步记录于口径元数据。</p>
      )}
      {hasRawGaps && (
        <p className="audit-note">
          <strong>原始表缺期（整行缺失）：</strong>{formatDates(audit.before.gaps, 6, audit.before.gapCount)}。
        </p>
      )}
      {hasGaps && (
        <p className="audit-note">
          <strong>清洗后中间断点：</strong>{formatDates(audit.after.gaps, 6, audit.after.gapCount)}。系统不自动插值，也禁止将断点前后两期直接相减作为单期变化。连续分段共 {audit.segments.length} 段（{audit.segments.map(s => `${s.start}–${s.end} · ${s.count} 期`).join("；")}）。
        </p>
      )}
      {hasMissing && (
        <ul className="audit-cols">
          {columns.map(key => {
            const miss = audit.missingByColumn[key] ?? [];
            const alignLoss = audit.alignmentLossByColumn[key] ?? 0;
            if (!miss.length && !alignLoss) return null;
            return (
              <li key={key}>
                <strong>{labelOf(key)}</strong>：
                {miss.length ? `空值 ${miss.length} 期（${formatDates(miss, 4)}）` : "本列无空值"}
                {alignLoss > 0 ? `；因其他选中列缺失另损失 ${alignLoss} 期有效观测` : ""}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
