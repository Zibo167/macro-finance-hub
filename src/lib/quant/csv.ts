type Observation = number | null;

export type MacroRow = {
  date: string;
  values: Record<string, Observation>;
};

export type MacroDataset = {
  dateColumn: string;
  columns: string[];
  rows: MacroRow[];
  missingCounts: Record<string, number>;
  ignoredColumns?: string[];
};

// Scan logical records so commas, newlines and escaped quotes inside fields survive.
function readRecords(text: string) {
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

function lastDay(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function isoDate(year: number, month: number, day: number) {
  return [String(year).padStart(4, "0"), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
}

function periodBounds(label: string) {
  const match = /^(\d{4})(?:[-/]?(?:Q([1-4])|(\d{1,2})(?:[-/](\d{1,2}))?))?$/i.exec(label);
  if (match) {
    const year = Number(match[1]);
    const quarter = Number(match[2]);
    const month = quarter ? 3 * quarter - 2 : Number(match[3] ?? 1);
    const day = Number(match[4] ?? 1);
    if (year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= lastDay(year, month)) {
      const start = isoDate(year, month, day);
      const endMonth = quarter ? quarter * 3 : Number(match[3] ?? 12);
      const end = match[4] ? start : isoDate(year, endMonth, lastDay(year, endMonth));
      return { start, end };
    }
  }
  throw new Error(`无效日期「${label}」，请使用 YYYY、YYYY-MM、YYYY-Q1 或 YYYY-MM-DD 格式。`);
}

export function periodStart(date: string) {
  return periodBounds(date).start;
}

export function periodEnd(date: string) {
  return periodBounds(date).end;
}

export function parseMacroCsv(rawText: string): MacroDataset {
  const [header, ...records] = readRecords(rawText);
  if (!records.length) throw new Error("CSV 至少需要 2 行，包括表头和一行观测值。");
  if (header.includes("") || new Set(header).size !== header.length) {
    throw new Error("CSV 列名不能为空或重复。");
  }
  records.forEach((record, index) => {
    if (record.length !== header.length) {
      throw new Error(`第 ${index + 2} 条记录的列数为 ${record.length}，与表头的 ${header.length} 列不符。`);
    }
  });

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
  if (!hasNumber) throw new Error("未发现包含有效观测值的数值列，请检查分隔符和数字格式。");
  const columns = numeric.map(column => column.name);
  const missingCounts = Object.fromEntries(numeric.map(column => [column.name, column.missing]));
  const ordered = records.map((record, index) => {
    const date = record[dateIndex];
    if (!date) throw new Error(`第 ${index + 2} 条记录缺少日期。`);
    const values = Object.fromEntries(numeric.map(column => [column.name, column.values[index]]));
    return { start: periodStart(date), row: { date, values } };
  });
  ordered.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
  return { dateColumn: header[dateIndex], columns, rows: ordered.map(item => item.row), missingCounts, ignoredColumns };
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
  const values = seriesA.map((a, i) => {
    const b = seriesB[i];
    return isValid(a) && isValid(b) ? finiteOrNull((a - b) * multiplier) : null;
  });
  const { count, latest, mean, min, max } = computeSeriesStats(values);
  const negativeCount = values.filter(value => value !== null && value < 0).length;
  return { values, latest, mean, min, max, negativeRatio: count ? negativeCount / count : null };
}

export function normalizeBase100(values: readonly Observation[]): Observation[] {
  const base = values.find(value => isValid(value) && value !== 0);
  return values.map(value => base && isValid(value) ? finiteOrNull(value / base * 100) : null);
}

// Each pair needs its own means because the overlapping sample changes across pairs.
function pearson(rows: readonly MacroRow[], x: string, y: string) {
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
  if (n < 2 || xx <= 0 || yy <= 0) return null;
  const r = xy / Math.sqrt(xx) / Math.sqrt(yy);
  return Number.isFinite(r) ? Math.min(1, Math.max(-1, r)) : null;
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

export function serializeDatasetToCsv({ dateColumn, columns, rows }: MacroDataset): string {
  const lines = [[dateColumn, ...columns].map(escapeCsv).join(",")];
  for (const { date, values } of rows) {
    const fields = columns.map(key => isValid(values[key]) ? String(values[key]) : "");
    lines.push([escapeCsv(date), ...fields].join(","));
  }
  return lines.join("\r\n") + "\r\n";
}
