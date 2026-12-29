import { useMemo, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { EChartsClient } from "@/components/charts/EChartsClient";
import { correlationOptions } from "@/components/charts/macroOptions";
import type { computeSeriesStats, MacroRow } from "@/lib/quant/csv";
import type { MacroColumn } from "@/lib/quant/datasets";
import { numberText } from "./format";

export function Correlation({ columns, matrix, primary }: {
  columns: MacroColumn[];
  matrix: (number | null)[][];
  primary: MacroColumn;
}) {
  const option = useMemo(() => correlationOptions(columns, matrix), [columns, matrix]);
  const peers = matrix[columns.indexOf(primary)]
    .map((r, i) => ({ r, column: columns[i] }))
    .filter(item => item.column !== primary)
    .sort((a, b) => (b.r === null ? -1 : Math.abs(b.r)) - (a.r === null ? -1 : Math.abs(a.r)));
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
        {peers.length > 0 && <div className="data-ranking">
          <h3>与{primary.label}的相关性</h3>
          <ul>
            {peers.map(({ column, r }) => (
              <li key={column.key}>
                <span>{column.label}</span>
                <span className="data-bar" aria-hidden="true">
                  <span data-negative={r !== null && r < 0} style={{ width: Math.abs(r ?? 0) * 50 + "%" }} />
                </span>
                <b>{numberText(r, 2, true)}</b>
              </li>
            ))}
          </ul>
        </div>}
      </div>
      <p className="lab-note">皮尔逊相关系数按两列共同有效的观测计算。样本少于两期或任一列无波动时，非对角项显示为“—”。</p>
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
