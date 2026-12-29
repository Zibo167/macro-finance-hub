import type { Task } from "@/lib/pyodide/types";
import { parseCurveState, type CurveState } from "@/lib/quant/curvePresets";
import { macroDatasets } from "@/lib/quant/datasets";
import { scenarios, type ScenarioId } from "@/lib/quant/scenarios";

type Query = string | Pick<URLSearchParams, "getAll" | "keys">;
type Pair = [string, string];
export type PublicUnit = "bp" | "pp";

export type DataRoute =
  | {
      source: "simulation";
      dataset: string;
      version?: string;
      start?: string;
      end?: string;
      spread: Pair | null;
      unit?: PublicUnit;
    }
  | {
      source: "official";
      dataset: "us_treasury_history";
      version?: string;
      start?: string;
      end?: string;
      spread: Pair | null;
      unit?: "bp";
      aggregation: "eom" | "mean";
    }
  | {
      source: "official";
      dataset: "cn_monetary_vintages";
      version?: string;
      start?: string;
      end?: string;
      spread: Pair | null;
      unit?: PublicUnit;
      definition: "legacy" | "m1_2025" | null;
      asOf: string | null;
    };

export type DataUrlParseResult =
  | { status: "empty" }
  | { status: "valid"; route: DataRoute }
  | { status: "invalid"; reason: string };

type SandboxRoute = { tab: "quiz"; scenario: ScenarioId } | { tab: "policy"; curve: CurveState };

const paramsOf = (query: Query) => typeof query === "string" ? new URLSearchParams(query) : query;
export const tasks = ["adf", "arima", "garch", "coint_var"] as const satisfies readonly Task[];
const ALLOWED_DATA_KEYS = new Set([
  "source", "dataset", "version", "start", "end", "spread", "unit", "aggregation", "definition", "asOf",
]);
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const QUARTER_RE = /^\d{4}-Q[1-4]$/;
const VERSION_RE = /^[a-zA-Z0-9._-]{2,48}$/;

function isValidIsoDay(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
}

function isValidPeriod(value: string, frequency: "monthly" | "quarterly"): boolean {
  return frequency === "quarterly" ? QUARTER_RE.test(value) : MONTH_RE.test(value);
}

export function parseWorkbenchQuery(query: Query): { task: Task } | null {
  const values = paramsOf(query).getAll("task");
  const task = tasks.find(key => key === values[0]);
  return values.length === 1 && task ? { task } : null;
}

export function parseSandboxQuery(query: Query): SandboxRoute | null {
  const params = paramsOf(query);
  const tabs = params.getAll("tab");
  const ids = params.getAll("scenario");
  if (tabs.length > 1 || ids.length > 1) return null;
  if (tabs[0] === "quiz") {
    const scenario = scenarios.find(item => item.id === ids[0]);
    return scenario && !params.getAll("preset").length ? { tab: "quiz", scenario: scenario.id } : null;
  }
  if (ids.length || (tabs.length && tabs[0] !== "policy")) return null;
  return { tab: "policy", curve: parseCurveState(params) };
}

/** Strict allowlist decoder returning explicit failure reason for invalid public dashboard URLs. */
export function parseDataUrlState(query: Query): DataUrlParseResult {
  const params = paramsOf(query);
  const presentKeys = [...new Set(params.keys())];
  if (presentKeys.length === 0) return { status: "empty" };
  for (const key of presentKeys) {
    if (!ALLOWED_DATA_KEYS.has(key)) {
      return { status: "invalid", reason: `包含未登记或不可公开还原的参数「${key}」。` };
    }
    if (params.getAll(key).length > 1) {
      return { status: "invalid", reason: `参数「${key}」重复出现，请修正链接后重试。` };
    }
  }

  const get = (k: string) => params.getAll(k)[0];
  const source = get("source");
  const dataset = get("dataset");
  const version = get("version");
  const start = get("start");
  const end = get("end");
  const rawPair = get("spread");
  const rawUnit = get("unit");
  const aggregation = get("aggregation");
  const definition = get("definition");
  const asOf = get("asOf");

  if (version !== undefined && !VERSION_RE.test(version)) {
    return { status: "invalid", reason: "版本号格式无效，请检查快照或样本版本。" };
  }
  const parts = rawPair?.split(",");
  if (parts && (parts.length !== 2 || !parts[0] || !parts[1] || parts[0] === parts[1])) {
    return { status: "invalid", reason: "差值指标对格式无效，需为两个不同列名。" };
  }
  const spread: Pair | null = parts ? [parts[0], parts[1]] : null;
  if (rawUnit !== undefined && rawUnit !== "bp" && rawUnit !== "pp") {
    return { status: "invalid", reason: `不支持的公开单位参数「${rawUnit}」。` };
  }
  const unit: PublicUnit | undefined = rawUnit;

  if (source === "simulation") {
    const meta = macroDatasets.find(item => item.id === dataset);
    if (!meta) return { status: "invalid", reason: "未找到对应的教学模拟数据集。" };
    if ([aggregation, definition, asOf].some(v => v !== undefined)) {
      return { status: "invalid", reason: "教学模拟链接不得混入历史快照专属参数（aggregation / definition / asOf）。" };
    }
    if (version !== undefined && version !== "sim-v1") {
      return { status: "invalid", reason: `未知的教学模拟版本「${version}」。` };
    }
    if (spread && !spread.every(key => meta.columns.some(column => column.key === key))) {
      return { status: "invalid", reason: "差值列名不属于当前教学模拟数据集。" };
    }
    if (rawPair === "us_2y,us_10y") {
      return { status: "invalid", reason: "美债利差直达链接需使用标准方向 10Y−2Y。" };
    }
    const freq = meta.frequency === "quarterly" ? "quarterly" : "monthly";
    if ((start !== undefined && !isValidPeriod(start, freq)) || (end !== undefined && !isValidPeriod(end, freq))) {
      return { status: "invalid", reason: "起止日期格式与数据集频率不匹配。" };
    }
    if (start && end && start > end) {
      return { status: "invalid", reason: "起始期晚于结束期，请检查区间参数。" };
    }
    return {
      status: "valid",
      route: { source, dataset: meta.id, version, start, end, spread, unit },
    };
  }

  if (source !== "official") {
    return { status: "invalid", reason: "数据来源仅支持 official（历史观测）或 simulation（教学模拟）。" };
  }

  if (dataset === "us_treasury_history") {
    if (definition !== undefined || asOf !== undefined) {
      return { status: "invalid", reason: "美债历史观测不支持中国货币口径参数（definition / asOf）。" };
    }
    if (spread && rawPair !== "ust_10y_pct,ust_2y_pct") {
      return { status: "invalid", reason: "美债历史观测直达链接仅支持 ust_10y_pct,ust_2y_pct 方向。" };
    }
    if (unit !== undefined && unit !== "bp") {
      return { status: "invalid", reason: "美债期限利差单位仅支持 bp。" };
    }
    if (aggregation !== undefined && aggregation !== "eom" && aggregation !== "mean") {
      return { status: "invalid", reason: `不支持的美债月度聚合方式「${aggregation}」，仅支持 eom 或 mean。` };
    }
    if ((start !== undefined && !MONTH_RE.test(start)) || (end !== undefined && !MONTH_RE.test(end))) {
      return { status: "invalid", reason: "美债起止月份须为 YYYY-MM 格式。" };
    }
    if (start && end && start > end) {
      return { status: "invalid", reason: "美债起始月份晚于结束月份。" };
    }
    return {
      status: "valid",
      route: {
        source, dataset, version, start, end, spread, unit,
        aggregation: aggregation ?? "eom",
      },
    };
  }

  if (dataset === "cn_monetary_vintages") {
    if (aggregation !== undefined) {
      return { status: "invalid", reason: "中国货币版本试点不支持 aggregation 参数。" };
    }
    if (spread && rawPair !== "cn_m1_yoy,cn_m2_yoy") {
      return { status: "invalid", reason: "中国货币试点直达链接仅支持 cn_m1_yoy,cn_m2_yoy。" };
    }
    if (definition !== undefined && definition !== "legacy" && definition !== "m1_2025") {
      return { status: "invalid", reason: `不支持的 M1 口径「${definition}」。` };
    }
    if (asOf !== undefined && !isValidIsoDay(asOf)) {
      return { status: "invalid", reason: `日终截止日期「${asOf}」无效，须为合法 YYYY-MM-DD。` };
    }
    if ((start !== undefined && !MONTH_RE.test(start)) || (end !== undefined && !MONTH_RE.test(end))) {
      return { status: "invalid", reason: "观察月起止须为 YYYY-MM 格式。" };
    }
    if (start && end && start > end) {
      return { status: "invalid", reason: "起始观察月晚于结束观察月。" };
    }
    return {
      status: "valid",
      route: {
        source, dataset, version, start, end, spread, unit,
        definition: definition ?? null, asOf: asOf ?? null,
      },
    };
  }

  return { status: "invalid", reason: "未找到对应的官方历史观测数据集。" };
}

/** Only accept registered sources and ordered pairs. No paths or uploaded columns enter a deep link. */
export function parseDataQuery(query: Query): DataRoute | null {
  const parsed = parseDataUrlState(query);
  return parsed.status === "valid" ? parsed.route : null;
}

/** Serialize only allowlisted public dashboard parameters, stripping stale keys across sources. */
export function serializeDataQuery(route: DataRoute): string {
  const params = new URLSearchParams();
  params.set("source", route.source);
  params.set("dataset", route.dataset);
  if (route.version) params.set("version", route.version);
  if (route.start) params.set("start", route.start);
  if (route.end) params.set("end", route.end);
  if (route.spread) params.set("spread", `${route.spread[0]},${route.spread[1]}`);
  if (route.unit) params.set("unit", route.unit);
  if (route.source === "official" && route.dataset === "us_treasury_history") {
    params.set("aggregation", route.aggregation);
  }
  if (route.source === "official" && route.dataset === "cn_monetary_vintages") {
    if (route.definition) params.set("definition", route.definition);
    if (route.asOf) params.set("asOf", route.asOf);
  }
  return "/data/?" + params.toString();
}
