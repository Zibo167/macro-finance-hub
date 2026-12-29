import { parseMacroCsv, type MacroDataset } from "./csv";

export type MacroColumn = {
  key: string;
  label: string;
  unit: string;
  axis: "left" | "right";
  digits: number;
  isRate?: boolean;
};

export type DatasetMeta = {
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
  return data;
}

export function describeUpload(name: string, data: MacroDataset): DatasetMeta {
  const known = macroDatasets.flatMap(meta => meta.columns);
  const columns = data.columns.map((key, index) =>
    known.find(item => item.key === key) ?? column(key, key, "", index === 1 ? "right" : "left", 4));
  const matching = macroDatasets.find(meta => meta.columns.every(item => data.columns.includes(item.key)));
  return {
    id: "upload", name, frequency: "custom", path: "", dateColumn: data.dateColumn, columns,
    description: "仅在本机浏览器中解析。",
    defaultSeries: matching?.defaultSeries ?? data.columns.slice(0, 2),
    defaultSpread: matching?.defaultSpread ?? (data.columns.length > 1 ? [data.columns[0], data.columns[1]] : null),
    alternativeSpread: matching?.alternativeSpread,
  };
}
