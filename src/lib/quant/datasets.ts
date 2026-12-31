import { computeSeriesStats, parseMacroCsv, selectDataset, type MacroDataset, type MacroRow } from "./csv";
import {
  asUpload, derivedId, isBlockedSpread, normalizeMetadata, spreadSeries, verifySpreadPython, withSample,
  type MetricMetadata, type SourceKind, type SpreadDefinition,
} from "./metadata";

export type MacroColumn = {
  key: string;
  label: string;
  unit: string;
  axis: "left" | "right";
  digits: number;
  isRate?: boolean;
};

export type DatasetMeta = {
  sourceKind?: SourceKind;
  claimedSource?: string;
  id: string;
  name: string;
  frequency: "monthly" | "quarterly" | "custom";
  description: string;
  path: string;
  dateColumn: string;
  columns: MacroColumn[];
  defaultSeries: string[];
  defaultSpread: [string, string] | null;
  alternativeSpread?: [string, string];
};

type BuiltinMeta = DatasetMeta & {
  frequency: "monthly" | "quarterly";
  defaultSpread: [string, string];
};

function column(key: string, label: string, unit = "%", axis: MacroColumn["axis"] = "left", digits = 2): MacroColumn {
  return { key, label, unit, axis, digits };
}

function rate(key: string, label: string): MacroColumn {
  return { ...column(key, label), isRate: true };
}

const us10y = rate("us_10y", "美债 10Y");
const dxy = column("dxy", "美元指数", "点", "right");

export const macroDatasets: BuiltinMeta[] = [
  {
    id: "us_cn_rates_fx_monthly",
    name: "中美利率与汇率",
    frequency: "monthly",
    description: "对照美债期限结构、中美长端利差与人民币汇率。",
    path: "/datasets/us_cn_rates_fx_monthly.csv",
    dateColumn: "date",
    columns: [
      rate("us_2y", "美债 2Y"), us10y,
      rate("cn_10y", "中国国债 10Y"), rate("fed_funds", "联邦基金利率"),
      column("usdcny", "美元兑人民币", "元", "right", 4),
      column("us_cpi_yoy", "美国 CPI 同比"), column("cn_cpi_yoy", "中国 CPI 同比"), dxy,
    ],
    defaultSeries: ["us_10y", "usdcny", "cn_10y"],
    defaultSpread: ["us_10y", "us_2y"],
    alternativeSpread: ["cn_10y", "us_10y"],
  },
  {
    id: "g3_policy_inflation_quarterly",
    name: "美欧日政策与通胀",
    frequency: "quarterly",
    description: "比较美欧日央行利率、通胀与主要货币汇率。",
    path: "/datasets/g3_policy_inflation_quarterly.csv",
    dateColumn: "date",
    columns: [
      rate("fed_rate", "美联储政策利率"), rate("ecb_rate", "欧央行存款利率"),
      rate("boj_rate", "日本政策利率"), column("us_cpi", "美国 CPI 同比"),
      column("ez_cpi", "欧元区 CPI 同比"), column("jp_cpi", "日本 CPI 同比"),
      column("eurusd", "欧元兑美元", "美元", "right", 4),
      column("usdjpy", "美元兑日元", "日元", "right"),
    ],
    defaultSeries: ["fed_rate", "usdjpy", "ecb_rate", "boj_rate"],
    defaultSpread: ["fed_rate", "ecb_rate"],
    alternativeSpread: ["fed_rate", "boj_rate"],
  },
  {
    id: "global_liquidity_em_monthly",
    name: "全球流动性与新兴市场",
    frequency: "monthly",
    description: "观察美元、市场波动与新兴市场主权利差的联动。",
    path: "/datasets/global_liquidity_em_monthly.csv",
    dateColumn: "date",
    columns: [
      dxy, us10y, column("vix", "波动率 VIX", "点", "right"),
      column("embi_spread_bps", "新兴市场利差", "bp", "left", 0),
      column("brent_oil", "布伦特油价", "美元/桶", "right"),
      column("gold_usd", "黄金价格", "美元/金衡盎司", "right"),
      column("m2_us_yoy", "美国 M2 同比"),
    ],
    defaultSeries: ["embi_spread_bps", "dxy"],
    defaultSpread: ["m2_us_yoy", "us_10y"],
  },
  {
    id: "fed_balance_sheet_liquidity_monthly",
    name: "美联储资产负债表与流动性",
    frequency: "monthly",
    description: "净流动性按总资产扣除 TGA 和 ON RRP 估算。2018 年 4 月前的 SOFR 用模拟隔夜回购利率代替。",
    path: "/datasets/fed_balance_sheet_liquidity_monthly.csv",
    dateColumn: "date",
    columns: [
      column("fed_assets_tn", "联储总资产", "万亿美元", "left", 3),
      column("reserves_tn", "银行准备金", "万亿美元", "left", 3),
      column("on_rrp_tn", "隔夜逆回购 ON RRP", "万亿美元", "left", 3),
      column("tga_tn", "财政部账户 TGA", "万亿美元", "left", 3),
      column("net_liquidity_tn", "净流动性", "万亿美元", "left", 3),
      rate("sofr", "SOFR"),
      column("hy_oas_bps", "高收益债 OAS", "bp", "left", 0),
      column("sp500", "标普 500", "点", "right"),
    ],
    defaultSeries: ["net_liquidity_tn", "sp500", "fed_assets_tn"],
    defaultSpread: ["fed_assets_tn", "net_liquidity_tn"],
  },
  {
    id: "china_credit_macro_monthly",
    name: "中国货币与信用周期",
    frequency: "monthly",
    description: "以 M1 与 M2 同比增速差衡量剪刀差。全期按统一假设模拟 M1，2019 年 8 月前的 LPR 采用旧机制口径。",
    path: "/datasets/china_credit_macro_monthly.csv",
    dateColumn: "date",
    columns: [
      column("m1_yoy", "M1 同比"), column("m2_yoy", "M2 同比"),
      column("tsf_yoy", "社融存量同比"), rate("dr007", "DR007"),
      rate("lpr_1y", "一年期 LPR"), rate("cn_10y", "中国国债 10Y"),
      column("pmi_mfg", "制造业 PMI", "点", "right", 1), column("ppi_yoy", "PPI 同比"),
    ],
    defaultSeries: ["m1_yoy", "m2_yoy", "tsf_yoy", "pmi_mfg"],
    defaultSpread: ["m1_yoy", "m2_yoy"],
    alternativeSpread: ["cn_10y", "dr007"],
  },
  {
    id: "fx_carry_volatility_monthly",
    name: "外汇套息与波动率",
    frequency: "monthly",
    description: "美日利差减美墨利差得到墨日利差。套息月收益（%）≈ 比索兑日元对数涨幅（%）＋ 前月墨日利差（bp）÷ 1200。",
    path: "/datasets/fx_carry_volatility_monthly.csv",
    dateColumn: "date",
    columns: [
      column("usdjpy", "美元兑日元", "日元", "right"),
      column("audusd", "澳元兑美元", "美元", "right", 4),
      column("usdmxn", "美元兑比索", "比索", "right", 4),
      column("eurusd", "欧元兑美元", "美元", "right", 4),
      column("us_jp_2y_spread", "美日 2Y 利差", "bp", "left", 0),
      column("us_mx_2y_spread", "美墨 2Y 利差", "bp", "left", 0),
      column("fx_vol_index", "外汇波动率指数", "点", "right"),
      column("carry_excess_ret", "套息超额收益", "%", "right", 4),
    ],
    defaultSeries: ["us_jp_2y_spread", "us_mx_2y_spread", "fx_vol_index"],
    defaultSpread: ["us_jp_2y_spread", "us_mx_2y_spread"],
  },
];

async function fetchText(path: string) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`无法加载数据集 ${path}（${response.status}）`);
  return response.text();
}

// The static page supplies a file reader. Browsers can load the same assets by URL.
export async function loadMacroDataset(meta: DatasetMeta, readText = fetchText): Promise<MacroDataset> {
  const data = parseMacroCsv(await readText(meta.path));
  if (data.dateColumn !== meta.dateColumn || data.columns.length !== meta.columns.length ||
    meta.columns.some((column, index) => column.key !== data.columns[index])) {
    throw new Error(`${meta.name}的日期列或指标与数据集清单不符`);
  }
  return annotateDataset(data, meta);
}

export function describeUpload(name: string, data: MacroDataset): DatasetMeta {
  const known = macroDatasets.flatMap(meta => meta.columns);
  known.push(rate("ust_10y_pct", "美债 10Y"), rate("ust_2y_pct", "美债 2Y"));
  const columns = data.columns.map((key, index) => {
    const base = known.find(item => item.key === key) ?? column(key, key, "", index === 1 ? "right" : "left", 4);
    const units = data.metadata?.units;
    return units && Object.hasOwn(units, key) ? { ...base, unit: units[key] } : base;
  });
  const matching = macroDatasets.find(meta => meta.columns.every(item => data.columns.includes(item.key)));
  const spread = data.metadata?.spread;
  const pair: [string, string] | null = spread && spread.left !== spread.right &&
    [spread.left, spread.right].every(key => data.columns.includes(key))
    ? [spread.left, spread.right]
    : matching?.defaultSpread ?? (data.columns.length > 1 ? [data.columns[0], data.columns[1]] : null);
  const alternative = matching?.alternativeSpread;
  return {
    id: "upload", name, frequency: "custom", path: "", dateColumn: data.dateColumn, columns,
    sourceKind: "upload", claimedSource: data.metadata && asUpload(data.metadata).claimedSource,
    description: "仅在本机浏览器中解析。",
    defaultSeries: matching?.defaultSeries ?? data.columns.slice(0, 2),
    defaultSpread: pair,
    alternativeSpread: alternative && pair && pair[0] === alternative[0] && pair[1] === alternative[1]
      ? matching.defaultSpread : alternative,
  };
}

// These are constraints of the teaching scenarios. No historical prices or generator seeds are inferred.
const scenarioAssumptions: Record<string, string> = {
  us_cn_rates_fx_monthly: "按月模拟政策利率、通胀和汇率路径，包含美债长短端倒挂区间。美债列为教学利率，无日值聚合。",
  g3_policy_inflation_quarterly: "按季度模拟三地政策和通胀周期，美元兑日元与欧元兑美元按季度末月份与月表对齐。",
  global_liquidity_em_monthly: "模拟波动率与新兴市场利差的联动。美元指数与美债长端沿用中美利率样本。",
  fed_balance_sheet_liquidity_monthly: "净流动性为总资产减 TGA 和 ON RRP。2018 年 4 月前以模拟隔夜回购利率代替 SOFR。",
  china_credit_macro_monthly: "全期统一假设模拟 M1，2019 年 8 月前 LPR 使用旧机制口径。",
  fx_carry_volatility_monthly: "模拟墨日套息月收益，近似为比索兑日元对数涨幅百分数加上月墨日利差 bp 除以 1200。",
};

export function rateMarket(key: string): "us" | "cn" | "eu" | "jp" | undefined {
  if (/^(us_|ust_|fed_|sofr)/.test(key)) return "us";
  if (/^(cn_|dr007|lpr_)/.test(key)) return "cn";
  if (/^ecb_/.test(key)) return "eu";
  if (/^boj_/.test(key)) return "jp";
}

export function areUnitsCompatible(a: Pick<MacroColumn, "unit">, b: Pick<MacroColumn, "unit">): boolean {
  const ua = a.unit.trim();
  const ub = b.unit.trim();
  if (!ua && !ub) return true;
  return ua === ub;
}

export function isCrossCountryRateSpread(a: MacroColumn, b: MacroColumn): boolean {
  const ma = rateMarket(a.key);
  const mb = rateMarket(b.key);
  return Boolean(a.isRate && b.isRate && ma && mb && ma !== mb);
}

const tenorDays: Record<string, number> = {
  fed_funds: 1, dr007: 7, lpr_1y: 365, us_2y: 730, ust_2y_pct: 730,
  us_10y: 3650, ust_10y_pct: 3650, cn_10y: 3650,
};

export function isSameCountryTermSpread(a: MacroColumn, b: MacroColumn): boolean {
  if (!a.isRate || !b.isRate) return false;
  const ma = rateMarket(a.key);
  const mb = rateMarket(b.key);
  if (!ma || !mb || ma !== mb) return false;
  return tenorDays[a.key] > tenorDays[b.key];
}

export function spreadDefinition(
  a: MacroColumn,
  b: MacroColumn,
  convert = false,
  customDefinition?: SpreadDefinition["customDefinition"],
): SpreadDefinition {
  const compatible = areUnitsCompatible(a, b);
  if (!compatible) {
    if (customDefinition) {
      return {
        left: a.key,
        right: b.key,
        multiplier: 1,
        unit: customDefinition.unit.trim(),
        title: `自定义异量纲组合 · ${a.label} − ${b.label}`,
        sample: null,
        dimensionCompatible: false,
        customDefinition: {
          unit: customDefinition.unit.trim(),
          formula: customDefinition.formula.trim(),
          transformation: customDefinition.transformation.trim(),
          riskNote: customDefinition.riskNote.trim(),
        },
        transformation:
          `${customDefinition.formula.trim()}；${customDefinition.transformation.trim()}；[异量纲风险标记] ${customDefinition.riskNote.trim()}`,
      };
    }
    return {
      left: a.key,
      right: b.key,
      multiplier: 1,
      unit: "异量纲（已阻止）",
      title: `异量纲组合 · ${a.label} 与 ${b.label}（默认禁止原值相减）`,
      sample: null,
      dimensionCompatible: false,
      transformation: `异量纲指标（${a.unit || "未标注"} 与 ${b.unit || "未标注"}）默认禁止直接原值相减`,
    };
  }
  const bothPercent = a.unit === "%" && b.unit === "%";
  const growth = [a, b].every(c => /^(?:cn_)?m[12]_yoy$/.test(c.key));
  const cross = isCrossCountryRateSpread(a, b);
  const title = growth ? "增速差与负值区间" : cross ? `跨国利差 · ${a.label} − ${b.label}`
    : isSameCountryTermSpread(a, b) ? "利差与倒挂区间" : "差值与负值区间";
  const multiplier = (convert && a.unit !== "bp" && b.unit !== "bp") || (bothPercent && !growth) ? 100 : 1;
  const unit = multiplier === 100 ? "bp" : growth ? "个百分点" : a.unit && a.unit === b.unit ? a.unit : "原值";
  const assumption = convert && !bothPercent ? "按用户指定将两列视为百分数，" : "";
  return {
    left: a.key, right: b.key, multiplier, unit, title, sample: null,
    transformation: assumption + "(" + a.key + " − " + b.key + ") × " + multiplier + "，仅使用同一期成对有效观测",
  };
}

export function annotateDataset(data: MacroDataset, meta: DatasetMeta): MacroDataset {
  const upload = meta.frequency === "custom" || meta.id === "upload" || data.metadata?.sourceKind === "upload";
  const units = Object.fromEntries(meta.columns.map(c => [c.key, c.unit]));
  const metadata: MetricMetadata = data.metadata ? (upload ? asUpload(data.metadata) : data.metadata) : {
    kind: upload ? "upload" : "simulation",
    sourceKind: upload ? "upload" : "simulation",
    label: upload ? "用户导入" : "教学模拟 · " + meta.name,
    source: upload ? meta.name : meta.path,
    version: upload ? "本地文件，版本未提供" : "84ed514",
    parameters: { frequency: data.audit.frequency ?? "unknown", dataset: meta.id },
    units, transformation: "按日期升序保留原列原值，空值不插补",
    sample: null, observationDate: null,
    assumptions: upload ? "用户提供，未核实历史出处。已知列名沿用站内单位，其他列按原值处理。"
      : scenarioAssumptions[meta.id] + " 教学模拟，不代表历史观测。",
  };
  const [a, b] = (meta.defaultSpread ?? []).map(key => meta.columns.find(c => c.key === key));
  const spread = a && b ? metadata.spread?.left === a.key && metadata.spread.right === b.key
    ? metadata.spread : spreadDefinition(a, b) : undefined;
  return selectDataset({ ...data, metadata: {
    ...metadata, units, spread, formulaId: spread && derivedId(spread.left, spread.right),
    inputVersions: metadata.inputVersions ?? (spread && [metadata.version, metadata.version]),
  } }, data.rows);
}

export function dashboardSpread(rows: readonly MacroRow[], definition: SpreadDefinition, metadata?: MetricMetadata) {
  const values = spreadSeries(rows, definition, metadata);
  const { count, latest, mean, min, max } = computeSeriesStats(values);
  const negativeRatio = count ? values.filter(v => v !== null && v < 0).length / count : null;
  const context = metadata && withSample({
    ...metadata, spread: definition, formulaId: derivedId(definition.left, definition.right),
  }, rows);
  return { values, latest, mean, min, max, negativeRatio, metadata: context };
}

export function spreadReproductionCode(data: MacroDataset): string {
  const { rows, metadata } = selectDataset(data, data.rows);
  if (!metadata?.spread) throw new Error("请先选择两个指标。");
  if (isBlockedSpread(metadata.spread, metadata.units)) throw new Error("异量纲差值未启用，无法生成复现脚本。");
  const { left, right, columnId } = metadata.spread;
  const encoded = JSON.stringify(JSON.stringify({
    metadata: normalizeMetadata(metadata), dates: rows.map(r => r.date),
    spreadInputs: rows.map(r => [r.values[left], r.values[right]]),
    columns: columnId ? [columnId] : [], values: columnId && rows.map(r => [r.values[columnId]]),
  }));
  return `import json
import math
source = json.loads(${encoded})
metadata = source["metadata"]
${verifySpreadPython}
verify_spread(source)
values = list(zip(source["dates"], spread_values(metadata, source["dates"], source["spreadInputs"])))
latest = next((value for _, value in reversed(values) if value is not None), None)
print(json.dumps(dict(metadata=metadata, values=values, latest=latest), ensure_ascii=False, allow_nan=False))`;
}
