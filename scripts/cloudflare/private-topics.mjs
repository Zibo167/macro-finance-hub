/**
 * Topic membership, interpretation notes and retrospective dashboard views.
 * Exact Cloudflare Worker port of scripts/private-server/research_topics.py.
 */

export const NAMES = {
  cn_cpi_ppi_pp: "中国 CPI 与 PPI 同比差",
  cn_orders_stock_pts: "中国制造业 PMI 新订单减产成品库存",
  cn_fiscal_growth_pp: "中国财政支出与收入累计增速差",
  us_10y_3m_bp: "美国国债 10 年与 3 个月利差",
  us_breakeven_10y_pp: "美国 10 年期盈亏平衡通胀近似值",
  us_cpi_core_pp: "美国 CPI 与核心 CPI 同比差",
  cn_lpr_5y_1y_bp: "中国 5 年与 1 年 LPR 利差",
  cn_core_cpi_yoy: "中国核心 CPI 同比",
  us_payroll_change_k: "美国非农就业月增",
  us_m2_yoy: "美国 M2 同比",
  cn_tsf_sum_12m: "中国过去 12 个月社融增量合计",
  us_10y_2y_bp: "美国国债 10 年与 2 年利差",
  cn_10y_1y_bp: "中国国债 10 年与 1 年利差",
  cn_10y_2y_bp: "中国国债 10 年与 2 年利差",
  cn_minus_us_10y_bp: "中美 10 年国债利差",
  cn_m1_m2_pp: "中国 M1 与 M2 同比差（剪刀差）",
  cn_hs300_ey_pct: "沪深 300 盈利收益率",
  cn_hs300_ey_gov10_pp: "沪深 300 盈利收益率减 10 年期中债收益率",
  cn_aaa_3y_gov_bp: "中国 3 年期 AAA 信用利差",
  cn_aa_3y_gov_bp: "中国 3 年期 AA 信用利差",
  cn_aa_aaa_bp: "中国 3 年期 AA 与 AAA 等级利差",
  cn_gov_30y_10y_bp: "中国国债 30 年与 10 年利差",
  gl_brent_wti_usd: "布伦特减 WTI 月现货差价",
  us_wage_yoy: "美国私人非农平均时薪同比",
};

export const TOPICS = {
  overview: "各行最新观察月可以不同。比较时请选统一月份，缺前月时留空。",
  china_macro: "制造业 PMI 是扩散指数，不能与同比增速直接相减。",
  us_macro: "初请采用周度终值，请勿把本周数据当作月度发布时已经可知。",
  money_credit: "连续 12 个月社融增量合计不能解释为信用脉冲。逆回购操作利率有别于 DR007。",
  fiscal_property: "累计同比不可直接相减得到单月增速。土地出让收入单列。",
  rates_credit: "信用利差仅比较同期限、同日收益率。跨市场同日收盘时间可能不同。",
  equity_valuation: "价格指数非总回报，未计入股息再投资。宽基估值保留源端负值。",
  equity_bond: "仅正滚动市盈率可换算盈利收益率。股债利差和样本历史分位无法预测未来收益。",
  commodities_risk: "境内期货与美元现货需分别标准化。CCC 及以下 OAS 仅代表该评级组合。",
  comparison: "降频需明确选择月末规则。缺少同一期的记录留空。",
  econometrics: "按日历核对缺口，缺月或缺季不插值，建模前确认连续样本和变换。",
  business_cycle: "经济周期象限仅作事后分析，未核实历史可见性，不支持实时回测。",
};

export const RETROSPECTIVE = "发布日期仅供事后参考，未保留完整修订版本。";

export const INDICES = {
  sse50: ["上证 50", /sz50|sse50|上证50/],
  hs300: ["沪深 300", /hs300|csi300|沪深300/],
  csi500: ["中证 500", /zz500|csi500|中证500/],
  csi1000: ["中证 1000", /zz1000|csi1000|中证1000/],
  chinext: ["创业板指", /cyb|chinext|创业板/],
};

const US_EQUITY = /sp500|s&p500|nasdaq|标普500|标准普尔500|纳斯达克/;
const FUTURES = /shfe|期货|主力连续|沪金|沪铜|goldclose|copperclose|futures/;
const SPOT = /brent|wti|布伦特|库欣|现货|spot/;
const GROWTH = /industrial(yoy|production|value|va|output)|industryyoy|工业增加值/;
const RATES = /gov|mtn|aaa?3y|ust[0-9]|tips|lpr|[0-9]y.*bp|ccc|oas|yield|treasury|creditspread|breakeven|mortgage|fedfunds|国债|票据|利差|收益率|利率/;
const CYCLE = /industrial(yoy|production|value|va|output)|industryyoy|工业增加值|cpi|ppi|pmi|tsf|ordersstock|cn10y1ybp|社融|社会融资|采购经理|居民消费价格/;
const MONEY = /m[12]|tsf|loan|lpr|repo|fed|reer|usdcny|money|centralbank|货币|社融|社会融资|贷款|逆回购|汇率|美联储|金融机构/;
const FISCAL = /fiscal|budget|property|realestate|land|infra|housing|财政|预算|房地|商品房|房屋|土地|基建|基础设施/;
const RISK = /vix|ccc|波动率/;
const PROPERTY = /property|realestate|商品房|房屋|房地/;

function labelOf(meta) {
  return `${meta.code} ${meta.name}`.replace(/[\s_./:-]/g, "").toLowerCase();
}

// Existing D1 catalogs store annotations produced at import time.
export function withUnitCaveats(meta) {
  const unit = meta.unit || "";
  const notes = [...(meta.caveats ?? [])];
  if (!unit && !notes.some(note => note.includes("源目录单位留空"))) {
    notes.push("源目录单位留空（指数类请按原始来源核对单位与基期，不猜测覆盖原定义）。");
  }
  if (unit === "%" && /pmi|采购经理/.test(labelOf(meta)) && !notes.some(note => note.includes("扩散指数"))) {
    notes.push("源目录原标为 %，PMI 实为扩散指数（50 为荣枯线，概览页按指数点展示），保留原目录定义不直接覆盖。");
  }
  return { ...meta, unit, caveats: notes };
}

export function annotate(meta, watchSet) {
  const out = { ...meta };
  for (const key of ["unit", "provider", "publisher", "notes"]) {
    out[key] = out[key] || "";
  }
  out.batch = out.batch !== null && out.batch !== undefined ? Number(out.batch) : null;
  out.gapSlots = out.gapSlots || 0;

  const label = labelOf(out);
  const code = out.code;
  const cn = code.startsWith("cn_") || /中国|全国|人民币|china|chinese/.test(label);
  const us = code.startsWith("us_") || /美国|美债|美联储|unitedstates|american/.test(label);
  const hs300 = INDICES.hs300[1].test(label);
  const valuation =
    Object.values(INDICES).some(([, pattern]) => pattern.test(label)) ||
    (US_EQUITY.test(label) && !/vix|波动率/.test(label));
  const commoditiesRisk = FUTURES.test(label) || SPOT.test(label) || /vix|ccc|oas|波动率|大宗商品/.test(label);

  const categories = {
    overview: watchSet.has(code),
    china_macro: cn && !(valuation || commoditiesRisk),
    us_macro: us && !(valuation || commoditiesRisk),
    money_credit: MONEY.test(label),
    fiscal_property: cn && FISCAL.test(label),
    rates_credit: !valuation && RATES.test(label),
    equity_valuation: valuation,
    equity_bond: hs300 || code === "cn_gov_10y",
    commodities_risk: commoditiesRisk,
    comparison: true,
    econometrics: true,
    business_cycle: cn && CYCLE.test(label),
  };

  const notes = withUnitCaveats({ ...out, caveats: [RETROSPECTIVE] }).caveats;
  if (/累计|ytd|fiscalgrowth/.test(label)) notes.push("累计同比不可直接相减推算单月同比。");
  if (/m1/.test(label)) notes.push("M1 在 2025 年前后的口径待核实。");
  if (valuation) notes.push(TOPICS.equity_valuation);
  if (FUTURES.test(label)) notes.push("连续合约含展期价差，不能直接作为投资组合收益。");
  if (/ccc/.test(label)) notes.push("仅代表 CCC 及以下评级组合。");
  if (/breakeven/.test(label)) notes.push("盈亏平衡通胀为近似值，未剔除风险及流动性溢价。");
  if (/infra|基建|基础设施/.test(label)) notes.push("基建投资是否包含电力尚未单独核实。");
  if (code === "cn_fiscal_growth_pp") notes.push("财政支出与收入增速差不代表赤字率。");
  if (code === "cn_tsf_sum_12m") notes.push("过去 12 个月社融增量合计不等于信用脉冲。");

  out.sourceKind = "private";
  out.pointInTimeReady = false;
  out.caveats = notes;
  out.topics = Object.entries(categories)
    .filter(([, match]) => Boolean(match))
    .map(([key]) => key);
  return out;
}

export function comparisonWarnings(metas) {
  const labels = metas.map(labelOf);
  const units = new Set(metas.map((m) => m.unit));
  const warnings = [];

  if (new Set(metas.map((m) => m.frequency)).size > 1) {
    warnings.push("混频序列的观察窗口不同，对齐观察期不代表各项数据在同一天可得。");
  }
  if (labels.some((l) => /累计|ytd|fiscalgrowth/.test(l))) {
    warnings.push("累计同比不可直接相减推算单月同比。");
  }
  if (units.size > 1) {
    warnings.push("不同单位不能直接相减，比较变化方向可分别标准化。");
  }
  if (units.has("")) {
    warnings.push("部分源单位未标明，请先核实。");
  }
  const currencies = new Set();
  const currencyPatterns = [
    ["USD", /美元|USD|\$/i],
    ["CNY", /(?<![美欧日])元|人民币|RMB|CNY|¥/i],
    ["EUR", /欧元|EUR|€/i],
    ["JPY", /日元|JPY/i],
    ["GBP", /英镑|GBP|£/i],
  ];
  for (const unit of units) {
    for (const [name, pattern] of currencyPatterns) {
      if (pattern.test(unit)) currencies.add(name);
    }
  }
  if (currencies.size > 1) {
    warnings.push("不同币种的价格未作汇率折算。");
  }
  if (labels.some((l) => FUTURES.test(l)) && labels.some((l) => SPOT.test(l))) {
    warnings.push("期货与现货混选，连续合约含展期价差，请分别标准化。");
  }
  return warnings;
}

function previousCalendarMonth(month) {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  if (m === 1) return `${String(year - 1).padStart(4, "0")}-12`;
  return `${String(year).padStart(4, "0")}-${String(m - 1).padStart(2, "0")}`;
}

/**
 * Determine which series codes a topic bundle needs so the caller can fetch them
 * in a single batched D1 query before calling buildBundle.
 */
export function topicRequiredCodes(topic, items) {
  const entries = new Map(items.map((m) => [m.code, m]));
  const match = (pattern) =>
    items.filter((m) => pattern.test(labelOf(m))).map((m) => m.code);
  const codes = new Set();
  const add = (list) => {
    for (const code of list) {
      if (entries.has(code)) codes.add(code);
    }
  };

  if (topic === "rates_credit") {
    add([1, 2, 3, 5, 7, 10, 20, 30].map((t) => `cn_gov_${t}y`));
    add(["3m", "1y", "2y", "3y", "5y", "7y", "10y", "20y", "30y"].map((t) => `us_ust_${t}`));
    add(["cn_gov_3y", "cn_mtn_aaa_3y", "cn_mtn_aa_3y"]);
    add(["cn_aaa_3y_gov_bp", "cn_aa_3y_gov_bp", "cn_aa_aaa_bp"]);
    add([
      "cn_10y_1y_bp",
      "cn_10y_2y_bp",
      "cn_gov_30y_10y_bp",
      "us_10y_2y_bp",
      "us_10y_3m_bp",
      "cn_minus_us_10y_bp",
    ]);
  } else if (topic === "equity_valuation") {
    for (const [, pattern] of Object.values(INDICES)) {
      add(match(pattern).filter((c) => entries.get(c).recordType === "raw"));
    }
    add(match(US_EQUITY));
  } else if (topic === "equity_bond") {
    add(["cn_hs300_ey_gov10_pp", "cn_hs300_ey_pct", "cn_gov_10y", "cn_hs300_pe_ttm"]);
  } else if (topic === "commodities_risk") {
    add(["gl_brent_spot_month", "gl_wti_spot_month", "gl_brent_wti_usd"]);
    add(match(FUTURES));
    add(match(RISK));
  } else if (topic === "business_cycle") {
    const growth = items.find(
      (m) => m.frequency === "M" && GROWTH.test(labelOf(m)) && !m.name.includes("累计"),
    )?.code;
    add([growth, "cn_cpi_yoy", "cn_orders_stock_pts", "cn_tsf_sum_12m", "cn_10y_1y_bp"].filter(Boolean));
  } else if (topic === "overview") {
    add(items.map((m) => m.code));
  } else {
    const groups = {
      china_macro: ["cn_cpi_yoy", "cn_ppi_yoy", "cn_cpi_ppi_pp", "cn_orders_stock_pts"],
      us_macro: ["us_payroll_change_k", "us_wage_yoy", "us_core_cpi_yoy", "us_cpi_yoy"],
      money_credit: ["cn_m1_yoy", "cn_m2_yoy", "cn_m1_m2_pp", "cn_tsf_sum_12m"],
      fiscal_property: ["cn_fiscal_exp_ytd_yoy", "cn_fiscal_rev_ytd_yoy", "cn_fiscal_growth_pp"],
      comparison: ["cn_gov_10y", "us_ust_10y", "cn_minus_us_10y_bp"],
      econometrics: ["cn_cpi_yoy", "cn_ppi_yoy"],
    };
    add(groups[topic] || []);
    if (topic === "fiscal_property") {
      add(match(PROPERTY));
    }
  }
  return [...codes];
}

function buildCycle(entries, readPoints) {
  const growth = [...entries.values()].find(
    (m) => m.frequency === "M" && GROWTH.test(labelOf(m)) && !m.name.includes("累计"),
  )?.code;
  const keys = {
    growth,
    inflation: "cn_cpi_yoy",
    ordersSpread: "cn_orders_stock_pts",
    credit: "cn_tsf_sum_12m",
    termSpread: "cn_10y_1y_bp",
  };
  const inputs = {};
  for (const [k, code] of Object.entries(keys)) {
    if (code && entries.has(code)) inputs[k] = code;
  }
  const data = {};
  for (const [k, code] of Object.entries(inputs)) {
    const map = new Map();
    for (const p of readPoints(entries.get(code), true)) {
      map.set(p.period, p.value);
    }
    data[k] = map;
  }
  const monthsSet = new Set([
    ...(data.growth ? data.growth.keys() : []),
    ...(data.inflation ? data.inflation.keys() : []),
  ]);
  const months = [...monthsSet].sort();

  const momentum = (key, month, prev) => {
    const obs = data[key];
    if (!obs) return null;
    const now = obs.get(month);
    const before = obs.get(prev);
    return now !== undefined && now !== null && before !== undefined && before !== null
      ? now - before
      : null;
  };

  const trajectory = months.map((month) => {
    const prev = previousCalendarMonth(month);
    const g = momentum("growth", month, prev);
    const i = momentum("inflation", month, prev);
    let quadrant = null;
    if (g !== null && i !== null) {
      if (g === 0 || i === 0) quadrant = "边界";
      else if (g > 0) quadrant = i > 0 ? "过热" : "复苏";
      else quadrant = i > 0 ? "滞胀" : "衰退";
    }
    return {
      period: month,
      growthMomentum: g,
      inflationMomentum: i,
      inflation: data.inflation?.get(month) ?? null,
      ordersSpread: data.ordersSpread?.get(month) ?? null,
      credit: data.credit?.get(month) ?? null,
      termSpread: data.termSpread?.get(month) ?? null,
      quadrant,
    };
  });

  return {
    pointInTimeReady: false,
    inputs,
    trajectory,
    method:
      "工业增加值同比与 CPI 同比相对前一日历月的百分点变化定象限。" +
      "任一变化为零时标边界，缺期不分类。辅助观察 PMI 新订单减产成品库存、" +
      "连续 12 个月社融增量和中债 10 年减 1 年月末利差，仅作事后分析。",
  };
}

export function buildBundle(topic, items, readPoints) {
  const entries = new Map(items.map((m) => [m.code, m]));
  const sections = [];
  const recommended = [];
  const cache = new Map();

  const match = (pattern) =>
    items.filter((m) => pattern.test(labelOf(m))).map((m) => m.code);

  const section = (key, title, codes, samePeriod = false) => {
    const available = codes.filter((c) => entries.has(c));
    if (!available.length) return;

    for (const code of available) {
      if (!cache.has(code)) {
        const map = new Map();
        for (const pt of readPoints(entries.get(code), false)) {
          if (pt.value !== null && pt.value !== undefined) {
            map.set(pt.period, pt.value);
          }
        }
        cache.set(code, map);
      }
    }

    let common = null;
    if (samePeriod) {
      let intersect = null;
      for (const code of available) {
        const keys = new Set(cache.get(code).keys());
        if (intersect === null) {
          intersect = keys;
        } else {
          for (const k of intersect) {
            if (!keys.has(k)) intersect.delete(k);
          }
        }
      }
      if (intersect && intersect.size > 0) {
        common = [...intersect].sort().at(-1);
      }
    }

    const cards = available.map((code) => {
      const m = entries.get(code);
      const samples = cache.get(code);
      const period = samePeriod
        ? common
        : samples.size > 0
          ? [...samples.keys()].sort().at(-1)
          : null;
      const value = period !== null ? (samples.get(period) ?? null) : null;
      const history = [];
      if (period !== null) {
        for (const [p, v] of samples.entries()) {
          if (p <= period) history.push(v);
        }
      }
      let rank = null;
      if (history.length > 0 && value !== null) {
        let le = 0;
        for (const v of history) if (v <= value) le++;
        rank = (100 * le) / history.length;
      }
      return {
        code,
        name: m.name,
        unit: m.unit,
        period,
        value,
        latestPercentile: rank,
      };
    });

    sections.push({ key, title, cards });
    if (cards.length > 1) {
      const top = available.slice(0, 8);
      const mixed = new Set(top.map((c) => entries.get(c).frequency)).size > 1;
      recommended.push({
        label: title,
        codes: top,
        align: mixed ? "monthly_eom" : "exact",
      });
    }
  };

  let cycle = null;
  if (topic === "rates_credit") {
    section("cn_curve", "中债国债收益率曲线", [1, 2, 3, 5, 7, 10, 20, 30].map((t) => `cn_gov_${t}y`), true);
    section("us_curve", "美国国债收益率曲线", ["3m", "1y", "2y", "3y", "5y", "7y", "10y", "20y", "30y"].map((t) => `us_ust_${t}`), true);
    section("credit", "三年期票据与国债", ["cn_gov_3y", "cn_mtn_aaa_3y", "cn_mtn_aa_3y"], true);
    section("credit_spreads", "三年期信用与等级利差", ["cn_aaa_3y_gov_bp", "cn_aa_3y_gov_bp", "cn_aa_aaa_bp"], true);
    section("term_spreads", "期限与跨市场利差", [
      "cn_10y_1y_bp",
      "cn_10y_2y_bp",
      "cn_gov_30y_10y_bp",
      "us_10y_2y_bp",
      "us_10y_3m_bp",
      "cn_minus_us_10y_bp",
    ]);
  } else if (topic === "equity_valuation") {
    for (const [key, [name, pattern]] of Object.entries(INDICES)) {
      section(key, name, match(pattern).filter((c) => entries.get(c).recordType === "raw"), true);
    }
    section("us_equity", "美国股指", match(US_EQUITY));
  } else if (topic === "equity_bond") {
    section("equity_bond", "沪深 300 盈利收益率及股债利差", [
      "cn_hs300_ey_gov10_pp",
      "cn_hs300_ey_pct",
      "cn_gov_10y",
      "cn_hs300_pe_ttm",
    ], true);
  } else if (topic === "commodities_risk") {
    section("oil", "原油月现货及差价", ["gl_brent_spot_month", "gl_wti_spot_month", "gl_brent_wti_usd"], true);
    section("metals", "沪金与沪铜主力连续合约", match(FUTURES));
    section("risk", "波动率与信用风险", match(RISK));
  } else if (topic === "business_cycle") {
    cycle = buildCycle(entries, readPoints);
    section("cycle", "增长、通胀与辅助指标", Object.values(cycle.inputs));
  } else if (topic === "overview") {
    for (const [prefix, title] of [["cn_", "中国月度观察"], ["us_", "美国月度观察"], ["gl_", "全球月度观察"]]) {
      section(prefix.slice(0, 2), title, items.map((m) => m.code).filter((c) => c.startsWith(prefix)));
    }
    section(
      "other",
      "其他月度观察",
      items.map((m) => m.code).filter((c) => !c.startsWith("cn_") && !c.startsWith("us_") && !c.startsWith("gl_")),
    );
  } else {
    const groups = {
      china_macro: ["cn_cpi_yoy", "cn_ppi_yoy", "cn_cpi_ppi_pp", "cn_orders_stock_pts"],
      us_macro: ["us_payroll_change_k", "us_wage_yoy", "us_core_cpi_yoy", "us_cpi_yoy"],
      money_credit: ["cn_m1_yoy", "cn_m2_yoy", "cn_m1_m2_pp", "cn_tsf_sum_12m"],
      fiscal_property: ["cn_fiscal_exp_ytd_yoy", "cn_fiscal_rev_ytd_yoy", "cn_fiscal_growth_pp"],
      comparison: ["cn_gov_10y", "us_ust_10y", "cn_minus_us_10y_bp"],
      econometrics: ["cn_cpi_yoy", "cn_ppi_yoy"],
    };
    section("core", "重点指标", groups[topic]);
    if (topic === "fiscal_property") {
      section("property", "销售、开工与到位资金", match(PROPERTY));
    }
  }

  const cards = sections.flatMap((g) => g.cards);
  return {
    topic,
    raw: items.filter((m) => m.recordType === "raw"),
    derived: items.filter((m) => m.recordType === "derived"),
    cards,
    sections,
    recommended,
    caveats: [RETROSPECTIVE, TOPICS[topic]],
    cycle,
    pointInTimeReady: false,
  };
}
