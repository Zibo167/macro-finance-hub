import { useMemo, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { EChartsClient } from "@/components/charts/EChartsClient";
import { correlationOptions } from "@/components/charts/macroOptions";
import type { computeSeriesStats, MacroRow, PairCorrelationInfo } from "@/lib/quant/csv";
import type { MacroColumn } from "@/lib/quant/datasets";
import { numberText } from "./format";

export function Correlation({ columns, matrix, primary, details, contiguous = true, gapMonths = 0, rowCount }: {
  columns: MacroColumn[];
  matrix: (number | null)[][];
  primary: MacroColumn;
  details?: PairCorrelationInfo[][];
  contiguous?: boolean;
  gapMonths?: number;
  rowCount?: number;
}) {
  const option = useMemo(() => correlationOptions(columns, matrix, details), [columns, matrix, details]);
  const primaryIdx = columns.indexOf(primary);
  const allPeers = matrix[primaryIdx]
    .map((r, i) => ({ r, info: details?.[primaryIdx]?.[i], column: columns[i] }))
    .filter(item => item.column !== primary);
  const rankablePeers = allPeers
    .filter(item => !item.info || item.info.show)
    .sort((a, b) => (b.r === null ? -1 : Math.abs(b.r)) - (a.r === null ? -1 : Math.abs(a.r)));
  const excludedPeers = allPeers.filter(item => item.info && !item.info.show);
  const hasDescriptive = allPeers.some(item => item.info?.status === "descriptive");
  const allPairInfos = useMemo(() => {
    if (!details) return [];
    const list: PairCorrelationInfo[] = [];
    for (let i = 0; i < details.length; i++) {
      for (let j = 0; j < i; j++) {
        list.push(details[i][j]);
      }
    }
    return list;
  }, [details]);
  const insufficientPairs = allPairInfos.filter(info => info.status === "insufficient");
  const descriptivePairs = allPairInfos.filter(info => info.status === "descriptive");
  const descriptiveNs = [...new Set(descriptivePairs.map(info => info.n))].sort((a, b) => a - b);
  const insufficientNs = [...new Set(insufficientPairs.map(info => info.n))].sort((a, b) => a - b);
  const minSampleText = descriptiveNs.length === 1
    ? `n = ${descriptiveNs[0]}`
    : descriptiveNs.length > 1
      ? `n = ${descriptiveNs[0]}–${descriptiveNs[descriptiveNs.length - 1]}`
      : "";
  const insufficientText = insufficientNs.length === 1
    ? `n = ${insufficientNs[0]}`
    : insufficientNs.length > 1
      ? `n = ${insufficientNs[0]}–${insufficientNs[insufficientNs.length - 1]}`
      : "";
  const hasSmallDescriptive = descriptivePairs.some(info => info.n <= 3);
  return (
    <section className="data-panel">
      <div className="data-heading">
        <h2>相关性矩阵</h2>
        <div className="data-scale">−1 <span /> +1</div>
      </div>
      <div className="data-correlation">
        <div className="heatmap-scroll" tabIndex={0} role="region" aria-label="全指标相关系数">
          <div style={{ minWidth: Math.max(670, columns.length * 65 + 155), height: columns.length * 45 + 145 }}>
            <EChartsClient label="皮尔逊相关系数热力图，蓝色正相关，红色负相关" option={option} />
          </div>
        </div>
        {allPeers.length > 0 && <div className="data-ranking">
          <h3>与{primary.label}的相关性</h3>
          {rankablePeers.length > 0 ? (
            <ul>
              {rankablePeers.map(({ column, r, info }) => (
                <li key={column.key}>
                  <span>
                    {column.label}
                    {info?.status === "descriptive" && (
                      <small className="corr-inline-note">（n={info.n} · 仅作描述）</small>
                    )}
                  </span>
                  <span className="data-bar" aria-hidden="true">
                    <span data-negative={r !== null && r < 0} style={{ width: Math.abs(r ?? 0) * 50 + "%" }} />
                  </span>
                  <b>{numberText(r, 2, true)}</b>
                </li>
              ))}
            </ul>
          ) : (
            <p className="lab-note">
              {excludedPeers[0]?.info
                ? `${excludedPeers[0].info.label}（有效配对 n = ${excludedPeers[0].info.n}），不纳入相关性排名。`
                : "暂无满足配对门槛的相关性排名。"}
            </p>
          )}
          {rankablePeers.length > 0 && excludedPeers.length > 0 && (
            <p className="lab-note">
              已排除 {excludedPeers.length} 项{excludedPeers[0].info?.label ?? "样本不足"}指标。
            </p>
          )}
        </div>}
      </div>
      <p className="lab-note">
        皮尔逊相关系数按同日期共同有限观测逐对计数（零值有效，空值不转零）。有效配对不足 3 对显示“样本不足”，任一列无波动显示“无波动”，均不纳入排名。
        {(insufficientPairs.length > 0 || hasDescriptive || !contiguous) && (
          <>
            {rowCount !== undefined ? ` 当前共 ${rowCount} 行观测` : " 当前样本"}
            {insufficientPairs.length > 0 && `，有效成对样本不足 3 对（${insufficientText}），已禁止输出相关系数（总行数不等于有效配对数）`}
            {hasDescriptive && `，${hasSmallDescriptive ? `存在极小样本（有效配对 ${minSampleText}）` : `有效配对 ${minSampleText}`}，相关系数仅作描述`}
            {!contiguous && `，存在时间断点${gapMonths > 0 ? `（缺 ${gapMonths} 个月）` : ""}，不可作趋势或因果推断`}
            。
          </>
        )}
      </p>
    </section>
  );
}

const fields = [
  ["count", "有效数"], ["mean", "均值"], ["stdDev", "标准差"], ["min", "最小"],
  ["p25", "P25"], ["median", "中位数"], ["p75", "P75"], ["max", "最大"], ["latest", "最新值"],
] as const;

function heading(column: MacroColumn) {
  return <>{column.label}{column.unit && <small> ({column.unit})</small>}</>;
}

type TableProps = { columns: MacroColumn[]; rows: MacroRow[] };

function Observations({ columns, rows }: TableProps) {
  const size = 12;
  const [page, setPage] = useState(0);
  const pages = Math.ceil(rows.length / size);
  return (
    <>
      <div className="lab-table" role="region" tabIndex={0} aria-label="逐期观测数据">
        <table className="tabular-nums">
          <thead><tr><th scope="col">日期</th>
            {columns.map(column => <th scope="col" key={column.key} title={column.key}>{heading(column)}</th>)}
          </tr></thead>
          <tbody>
            {rows.slice(page * size, (page + 1) * size).map(({ date, values }, i) => (
              <tr key={i}>
                <th scope="row">{date}</th>
                {columns.map(({ key, digits }) => {
                  const value = values[key];
                  return value === null ? <td key={key} className="data-missing">缺失</td> :
                    <td key={key}>{Number(value.toFixed(digits)) === value ? numberText(value, digits) : value}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="data-paging">
        <span>共 {rows.length} 期</span>
        <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>
          <ChevronLeft size={15} strokeWidth={1.65} /> 上一页
        </button>
        <span aria-live="polite">{page + 1} / {pages}</span>
        <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
          下一页 <ChevronRight size={15} strokeWidth={1.65} />
        </button>
      </div>
    </>
  );
}

export function DataTables({ columns, rows, stats }: TableProps & {
  stats: ReturnType<typeof computeSeriesStats>[];
}) {
  return (
    <section className="data-panel data-tables">
      <div className="data-heading">
        <h2>描述统计</h2>
        <span className="meta">{rows[0].date} 至 {rows[rows.length - 1].date}</span>
      </div>
      <div className="lab-table" role="region" tabIndex={0} aria-label="全指标描述统计">
        <table className="tabular-nums">
          <thead><tr>
            <th scope="col">指标</th>
            {fields.map(([key, label]) => <th scope="col" key={key}>{label}</th>)}
          </tr></thead>
          <tbody>
            {columns.map((column, index) => (
              <tr key={column.key}>
                <th scope="row" title={column.key}>{heading(column)}</th>
                {fields.map(([key]) => <td key={key}>
                  {numberText(stats[index][key], key === "count" ? 0 : Math.max(2, column.digits))}
                </td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="lab-note">各列分别剔除缺失值，标准差采用样本口径（n − 1），分位数采用线性插值。最新值取区间内最后一个有效观测。</p>
      <details>
        <summary>数据明细 <ChevronDown size={17} strokeWidth={1.65} /></summary>
        <Observations key={rows[0].date + "/" + rows[rows.length - 1].date} columns={columns} rows={rows} />
      </details>
    </section>
  );
}
