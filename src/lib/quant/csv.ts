import {
  derivedId, isBlockedSpread, metadataComment, readMetadata, spreadSeries, spreadValue, withSample,
  type MetricMetadata, type SourceKind, type SpreadDefinition,
} from "./metadata";
import {
  auditTimeIndex, isoDate, lastDay, periodBounds, periodEnd, periodStart,
  TimeIndexConflictError, type TimeIndexAudit,
} from "./timeIndex";

export { periodEnd, periodStart };

type Observation = number | null;

export type MacroRow = {
  date: string;
  values: Record<string, Observation>;
};

export type MacroDataset = {
  sourceKind?: SourceKind;
  dateColumn: string;
  columns: string[];
  rows: MacroRow[];
  missingCounts: Record<string, number>;
  ignoredColumns?: string[];
  audit: TimeIndexAudit;
  metadata?: MetricMetadata;
};

// Scan logical records so commas, newlines and escaped quotes inside fields survive.
export function readRecords(text: string) {
  const records: string[][] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === undefined) throw new Error(`第 ${records.length + 1} 条记录的双引号未闭合。`);
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === "," || c === "\n" || c === "\r" || c === undefined) {
      fields.push(field.trim());
      if (c !== ",") {
        if (fields.length > 1 || fields[0] || closed) records.push(fields);
        fields = [];
        if (c === "\r" && text[i + 1] === "\n") i++;
      }
      field = "";
      closed = false;
    } else if (c === '"' && !closed && !field.trim()) {
      field = "";
      quoted = true;
    } else if (c === '"' || (closed && c.trim())) {
      throw new Error(`第 ${records.length + 1} 条记录的双引号格式有误。`);
    } else {
      field += c;
    }
  }
  return records;
}

function parseNumber(field: string): Observation | undefined {
  if (!field || /^(?:NA|N\/A|null|NaN|-)$/i.test(field)) return null;
  const decimal = /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  if (!decimal.test(field)) return undefined;
  const value = Number(field.replaceAll(",", ""));
  return Number.isFinite(value) ? value : undefined;
}

function columnClaim(header: string[], records: string[][]): MetricMetadata | undefined {
  const names = header.map(key => key.toLowerCase());
  const claims = ["source", "provider", "来源", "sourcekind", "source_kind", "kind"].flatMap(key => {
    const index = names.indexOf(key);
    if (index < 0) return [];
    return records.map(row => row[index]).filter(value => value && parseNumber(value) === undefined);
  });
  if (!claims.length) return;
  const claimedSource = [...new Set(claims)].slice(0, 3).join(" · ");
  return {
    kind: "upload", sourceKind: "upload", label: "用户导入", source: claimedSource, claimedSource,
    version: "本地文件，版本未提供", assumptions: "用户提供，未核实历史出处。", parameters: {},
    units: {}, transformation: "按日期升序保留原列原值，空值不插补", sample: null, observationDate: null,
  };
}

export function parseMacroCsv(rawText: string): MacroDataset {
  const { csv, metadata: comment } = readMetadata(rawText, true);
  const [header, ...records] = readRecords(csv);
  if (!records.length) throw new Error("CSV 至少需要 2 行，包括表头和一行观测值。");
  if (header.includes("") || new Set(header).size !== header.length) {
    throw new Error("CSV 列名不能为空或重复。");
  }
  records.forEach((record, index) => {
    if (record.length !== header.length) {
      throw new Error(`第 ${index + 2} 条记录的列数为 ${record.length}，与表头的 ${header.length} 列不符。`);
    }
  });

  const metadata = comment ?? columnClaim(header, records);
  const names = header.map(name => name.toLowerCase());
  const dateIndex = ["date", "period", "month", "quarter", "time", "year"]
    .map(name => names.indexOf(name))
    .find(index => index >= 0) ?? header.findIndex((_, i) =>
      records.some(row => parseNumber(row[i]) === undefined));
  if (dateIndex < 0) throw new Error("未识别到日期列，请将日期字段命名为 date。");

  const ignoredColumns: string[] = [];
  const numeric: { name: string; values: Observation[]; missing: number }[] = [];
  let hasNumber = false;
  header.forEach((name, i) => {
    if (i === dateIndex) return;
    const values: Observation[] = [];
    let missing = 0;
    for (const row of records) {
      const value = parseNumber(row[i]);
      if (value === undefined) {
        ignoredColumns.push(name);
        return;
      }
      if (value === null) missing++;
      values.push(value);
    }
    numeric.push({ name, values, missing });
    if (missing < records.length) hasNumber = true;
  });
  // A filtered dashboard export can contain only nulls. Its header still declares the numeric fields.
  if (!hasNumber && (!metadata || !numeric.length || numeric.some(c => !Object.hasOwn(metadata.units, c.name)))) {
    throw new Error("未发现包含有效观测值的数值列，请检查分隔符和数字格式。");
  }
  const columns = numeric.map(column => column.name);
  const missingCounts = Object.fromEntries(numeric.map(column => [column.name, column.missing]));
  const rawRows = records.map((record, index) => {
    const date = record[dateIndex];
    if (!date) throw new Error(`第 ${index + 2} 条记录缺少日期。`);
    const values = Object.fromEntries(numeric.map(column => [column.name, column.values[index]]));
    return { date, values };
  });
  const audit = auditTimeIndex(rawRows, columns);
  if (audit.duplicates.length) throw new TimeIndexConflictError(audit.duplicates);
  audit.wasUnsorted ||= metadata?.sourceWasUnsorted === true;
  const rows = orderedRows(rawRows);
  if (metadata) validateDerived(columns, rows, metadata);
  return { sourceKind: "upload", dateColumn: header[dateIndex], columns, rows, missingCounts, ignoredColumns, audit,
    metadata: metadata && withSample(metadata, rows) };
}

function orderedRows(rows: readonly MacroRow[]): MacroRow[] {
  return rows.map(row => ({ row, start: periodStart(row.date) }))
    .sort((a, b) => a.start.localeCompare(b.start)).map(item => item.row);
}

// Re-audit the visible range, retaining nulls so the workbench can select columns later.
export function selectDataset(data: MacroDataset, rows: MacroRow[]): MacroDataset {
  const audit = auditTimeIndex(rows, data.columns);
  if (audit.duplicates.length) throw new TimeIndexConflictError(audit.duplicates);
  const ordered = audit.wasUnsorted ? orderedRows(rows) : rows;
  audit.wasUnsorted ||= data.audit.wasUnsorted;
  const metadata = data.metadata && withSample(data.metadata, ordered);
  if (metadata && audit.wasUnsorted) metadata.sourceWasUnsorted = true;
  const missingCounts = Object.fromEntries(data.columns.map(key => [key, audit.missingByColumn[key].length]));
  return { ...data, sourceKind: metadata?.sourceKind ?? data.sourceKind, rows: ordered, audit, missingCounts, metadata };
}

function validateDerived(columns: string[], rows: MacroRow[], metadata: MetricMetadata) {
  const spread = metadata.spread;
  if (!spread) return;
  if (!spread.columnId) {
    if (metadata.aggregation || spread.aggregation) spreadSeries(rows, spread, metadata);
    return;
  }
  const { columnId, left, right, multiplier, unit } = spread;
  if (isBlockedSpread(spread, metadata.units)) {
    throw new Error("异量纲指标默认禁止直接原值相减并生成派生列，须提供显式自定义单位、变换、公式及风险标记。");
  }
  if (left === right || columnId !== derivedId(left, right) ||
      ![left, right, columnId].every(key => columns.includes(key)) ||
      metadata.units[columnId] !== unit || (unit === "个百分点" && multiplier !== 1) ||
      (multiplier === 100 && unit !== "bp") ||
      (unit === "bp" && metadata.units[left] === "%" && metadata.units[right] === "%" && multiplier !== 100)) {
    throw new Error("派生列标识、原始列或单位有误。");
  }
  const computed = spreadSeries(rows, spread, metadata);
  if (rows.some((row, i) => row.values[columnId] !== computed[i])) {
    throw new Error("派生列与原始配对值不一致，请核对公式和单位。");
  }
}

export type TransferOptions = {
  includeSpread: boolean;
  spread?: SpreadDefinition;
  start?: string;
  end?: string;
};

/** Materialize at most one current spread. Re-selecting a unit always starts from the raw legs. */
export function prepareWorkbenchDataset(data: MacroDataset, options: TransferOptions): MacroDataset {
  const selected = selectDataset(data, filterRowsByDateRange(data, options.start, options.end));
  const metadata = selected.metadata;
  const spread = options.spread ?? metadata?.spread;
  if (!metadata || !spread) {
    if (options.includeSpread) throw new Error("请先选择配对指标并确认来源与单位。");
    return selected;
  }
  const { left, right, unit } = spread;
  if (metadata.aggregation && spread.aggregation && metadata.aggregation !== spread.aggregation) {
    throw new Error("聚合口径不一致，请先从对应快照重建收益率。");
  }
  const prior = metadata.spread?.columnId;
  const columns = selected.columns.filter(c => c !== prior);
  if (left === right || !columns.includes(left) || !columns.includes(right)) {
    throw new Error("派生列需要两列不同的原始指标。");
  }
  const columnId = options.includeSpread ? derivedId(left, right) : undefined;
  const units = { ...metadata.units };
  if (prior) delete units[prior];
  if (columnId) {
    if (isBlockedSpread(spread, units)) {
      throw new Error(
        `异量纲指标（${units[left] || "未标注"} 与 ${units[right] || "未标注"}）默认禁止直接原值相减并送入建模工作台；请改选同量纲指标，或提供显式单位、变换、公式及风险说明。`,
      );
    }
    if (columns.includes(columnId)) throw new Error("派生列与原始列重名，请先重命名。");
    columns.push(columnId);
    units[columnId] = unit;
  }
  const definition = { ...spread, columnId, aggregation: metadata.aggregation ?? spread.aggregation };
  const values = columnId ? spreadSeries(selected.rows, definition, metadata) : [];
  const rows = selected.rows.map(row => {
    const copy = { ...row.values };
    if (prior) delete copy[prior];
    return { date: row.date, values: copy };
  });
  if (columnId) rows.forEach((row, i) => { row.values[columnId] = values[i]; });
  return selectDataset({ ...selected, columns, metadata: {
    ...metadata, spread: definition, units, formulaId: derivedId(left, right),
    inputVersions: metadata.inputVersions ?? [metadata.version, metadata.version],
  } }, rows);
}

// Include a monthly or quarterly observation whenever its period overlaps the selection.
export function filterRowsByDateRange(dataset: MacroDataset, startDate?: string, endDate?: string): MacroRow[] {
  const start = startDate && periodStart(startDate);
  const end = endDate && periodEnd(endDate);
  if (start && end && start > end) return [];
  return dataset.rows.filter(({ date }) => {
    const period = periodBounds(date);
    return (!start || period.end >= start) && (!end || period.start <= end);
  });
}

export function recentStartDate(rows: readonly MacroRow[], years: number): string {
  if (!rows.length || years <= 0) return rows[0]?.date ?? "";
  const [year, month, day] = periodStart(rows[rows.length - 1].date).split("-").map(Number);
  const cutoffYear = year - years;
  const cutoff = isoDate(cutoffYear, month, Math.min(day, lastDay(cutoffYear, month)));
  return rows.find(row => periodStart(row.date) > cutoff)?.date ?? "";
}

function isValid(value: Observation): value is number {
  return Number.isFinite(value);
}

function finiteOrNull(value: number) {
  return Number.isFinite(value) ? value : null;
}

// Linear interpolation on the zero-based rank (n - 1) * p.
function quantile(sorted: readonly number[], p: number) {
  if (!sorted.length) return null;
  const rank = (sorted.length - 1) * p;
  const weight = rank - Math.floor(rank);
  return sorted[Math.floor(rank)] * (1 - weight) + sorted[Math.ceil(rank)] * weight;
}

export function computeSeriesStats(values: readonly Observation[]) {
  const samples = values.filter(isValid);
  const count = samples.length;
  const first = samples.at(0) ?? null;
  const latest = samples.at(-1) ?? null;
  let mean = 0;
  let sumSquares = 0;
  samples.forEach((value, index) => {
    const delta = value - mean;
    mean += delta / (index + 1);
    sumSquares += delta * (value - mean);
  });
  samples.sort((a, b) => a - b);
  return {
    count,
    missingCount: values.length - count,
    mean: count ? finiteOrNull(mean) : null,
    stdDev: count > 1 ? finiteOrNull(Math.sqrt(sumSquares / (count - 1))) : null,
    min: samples.at(0) ?? null,
    p25: quantile(samples, 0.25),
    median: quantile(samples, 0.5),
    p75: quantile(samples, 0.75),
    max: samples.at(-1) ?? null,
    first,
    latest,
    change: first !== null && latest !== null ? finiteOrNull(latest - first) : null,
  };
}

export function computeDerivedSpread(seriesA: readonly Observation[], seriesB: readonly Observation[], multiplier = 1) {
  const values = seriesA.map((a, i) => spreadValue(a, seriesB[i], multiplier));
  const { count, latest, mean, min, max } = computeSeriesStats(values);
  const negativeCount = values.filter(value => value !== null && value < 0).length;
  return { values, latest, mean, min, max, negativeRatio: count ? negativeCount / count : null };
}

export function normalizeBase100(values: readonly Observation[]): Observation[] {
  const base = values.find(value => isValid(value) && value !== 0);
  return values.map(value => base && isValid(value) ? finiteOrNull(value / base * 100) : null);
}

export type PairCorrelationStatus = "ok" | "descriptive" | "insufficient" | "constant";

export type PairCorrelationInfo = {
  r: number | null;
  n: number;
  show: boolean;
  status: PairCorrelationStatus;
  label: string;
};

// Each pair needs its own means because the overlapping sample changes across pairs.
function pearsonWithStats(rows: readonly MacroRow[], x: string, y: string) {
  let n = 0;
  let xMean = 0;
  let yMean = 0;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const { values } of rows) {
    const a = values[x];
    const b = values[y];
    if (!isValid(a) || !isValid(b)) continue;
    n++;
    const dx = a - xMean;
    const dy = b - yMean;
    xMean += dx / n;
    yMean += dy / n;
    xx += dx * (a - xMean);
    yy += dy * (b - yMean);
    xy += dx * (b - yMean);
  }
  if (n < 2) return { r: null, n, constant: false };
  if (xx <= 0 || yy <= 0) return { r: null, n, constant: true };
  const r = xy / Math.sqrt(xx) / Math.sqrt(yy);
  return { r: Number.isFinite(r) ? Math.min(1, Math.max(-1, r)) : null, n, constant: false };
}

function pearson(rows: readonly MacroRow[], x: string, y: string) {
  return pearsonWithStats(rows, x, y).r;
}

export function evaluatePairCorrelation(
  rows: readonly MacroRow[],
  x: string,
  y: string,
  contiguous = true,
): PairCorrelationInfo {
  const { r, n, constant } = pearsonWithStats(rows, x, y);
  if (n < 3) return { r: null, n, show: false, status: "insufficient", label: "样本不足" };
  if (constant || r === null) return { r: null, n, show: false, status: "constant", label: "无波动" };
  if (n === 3 || !contiguous) {
    return { r, n, show: true, status: "descriptive", label: "仅作描述" };
  }
  return { r, n, show: true, status: "ok", label: "" };
}

export function computeCorrelationDetails(
  columns: readonly string[],
  rows: readonly MacroRow[],
  contiguous = true,
): PairCorrelationInfo[][] {
  const matrix: PairCorrelationInfo[][] = columns.map(col => {
    const n = rows.reduce((sum, row) => sum + (isValid(row.values[col]) ? 1 : 0), 0);
    return Array.from({ length: columns.length }, () => ({
      r: 1, n, show: true, status: "ok" as const, label: "",
    }));
  });
  columns.forEach((column, i) => {
    for (let j = 0; j < i; j++) {
      const info = evaluatePairCorrelation(rows, column, columns[j], contiguous);
      matrix[i][j] = matrix[j][i] = info;
    }
  });
  return matrix;
}

export function computeCorrelationMatrix(columns: readonly string[], rows: readonly MacroRow[]): Observation[][] {
  const matrix = columns.map(() => Array<Observation>(columns.length).fill(1));
  columns.forEach((column, i) => {
    for (let j = 0; j < i; j++) {
      matrix[i][j] = matrix[j][i] = pearson(rows, column, columns[j]);
    }
  });
  return matrix;
}

function escapeCsv(field: string) {
  return /[",\r\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
}

export function serializeDatasetToCsv(data: MacroDataset): string {
  const { dateColumn, columns, rows, metadata } = selectDataset(data, data.rows);
  if (metadata) validateDerived(columns, rows, metadata);
  const lines = [[dateColumn, ...columns].map(escapeCsv).join(",")];
  if (metadata) lines.unshift(metadataComment(metadata));
  for (const { date, values } of rows) {
    const fields = columns.map(key => isValid(values[key]) ? String(values[key]) : "");
    lines.push([escapeCsv(date), ...fields].join(","));
  }
  return lines.join("\r\n") + "\r\n";
}
