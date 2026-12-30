"""Topic membership, interpretation notes and retrospective dashboard views."""
from datetime import date, timedelta
import re

# The 24 V3 labels from local_workspace.NAMES, without importing the offline unlocker.
NAMES = {
    "cn_cpi_ppi_pp": "中国 CPI 与 PPI 同比差",
    "cn_orders_stock_pts": "中国制造业 PMI 新订单减产成品库存",
    "cn_fiscal_growth_pp": "中国财政支出与收入累计增速差",
    "us_10y_3m_bp": "美国国债 10 年与 3 个月利差",
    "us_breakeven_10y_pp": "美国 10 年期盈亏平衡通胀近似值",
    "us_cpi_core_pp": "美国 CPI 与核心 CPI 同比差",
    "cn_lpr_5y_1y_bp": "中国 5 年与 1 年 LPR 利差",
    "cn_core_cpi_yoy": "中国核心 CPI 同比",
    "us_payroll_change_k": "美国非农就业月增",
    "us_m2_yoy": "美国 M2 同比",
    "cn_tsf_sum_12m": "中国过去 12 个月社融增量合计",
    "us_10y_2y_bp": "美国国债 10 年与 2 年利差",
    "cn_10y_1y_bp": "中国国债 10 年与 1 年利差",
    "cn_10y_2y_bp": "中国国债 10 年与 2 年利差",
    "cn_minus_us_10y_bp": "中美 10 年国债利差",
    "cn_m1_m2_pp": "中国 M1 与 M2 同比差（剪刀差）",
    "cn_hs300_ey_pct": "沪深 300 盈利收益率",
    "cn_hs300_ey_gov10_pp": "沪深 300 盈利收益率减 10 年期中债收益率",
    "cn_aaa_3y_gov_bp": "中国 3 年期 AAA 信用利差",
    "cn_aa_3y_gov_bp": "中国 3 年期 AA 信用利差",
    "cn_aa_aaa_bp": "中国 3 年期 AA 与 AAA 等级利差",
    "cn_gov_30y_10y_bp": "中国国债 30 年与 10 年利差",
    "gl_brent_wti_usd": "布伦特减 WTI 月现货差价",
    "us_wage_yoy": "美国私人非农平均时薪同比",
}

TOPICS = {
    "overview": "各行最新观察月可以不同。比较时请选统一月份，缺前月时留空。",
    "china_macro": "制造业 PMI 是扩散指数，不能与同比增速直接相减。",
    "us_macro": "初请采用周度终值，请勿把本周数据当作月度发布时已经可知。",
    "money_credit": "连续 12 个月社融增量合计不能解释为信用脉冲。逆回购操作利率有别于 DR007。",
    "fiscal_property": "累计同比不可直接相减得到单月增速。土地出让收入单列。",
    "rates_credit": "信用利差仅比较同期限、同日收益率。跨市场同日收盘时间可能不同。",
    "equity_valuation": "价格指数非总回报，未计入股息再投资。宽基估值保留源端负值。",
    "equity_bond": "仅正滚动市盈率可换算盈利收益率。股债利差和样本历史分位无法预测未来收益。",
    "commodities_risk": "境内期货与美元现货需分别标准化。CCC 及以下 OAS 仅代表该评级组合。",
    "comparison": "降频需明确选择月末规则。缺少同一期的记录留空。",
    "econometrics": "按日历核对缺口，缺月或缺季不插值，建模前确认连续样本和变换。",
    "business_cycle": "经济周期象限仅作事后分析，未核实历史可见性，不支持实时回测。",
}
RETROSPECTIVE = "发布日期仅供事后参考，未保留完整修订版本。"

# Stable keys are preferable. Compact display names cover EDB/CSD spelling variations.
INDICES = {
    "sse50": ("上证 50", r"sz50|sse50|上证50"),
    "hs300": ("沪深 300", r"hs300|csi300|沪深300"),
    "csi500": ("中证 500", r"zz500|csi500|中证500"),
    "csi1000": ("中证 1000", r"zz1000|csi1000|中证1000"),
    "chinext": ("创业板指", r"cyb|chinext|创业板"),
}
US_EQUITY = r"sp500|s&p500|nasdaq|标普500|标准普尔500|纳斯达克"
FUTURES = r"shfe|期货|主力连续|沪金|沪铜|goldclose|copperclose|futures"
SPOT = r"brent|wti|布伦特|库欣|现货|spot"
GROWTH = r"industrial(yoy|production|value|va|output)|industryyoy|工业增加值"
RATES = (r"gov|mtn|aaa?3y|ust[0-9]|tips|lpr|[0-9]y.*bp|ccc|oas|yield|treasury|creditspread|"
         r"breakeven|mortgage|fedfunds|国债|票据|利差|收益率|利率")
CYCLE = GROWTH + r"|cpi|ppi|pmi|tsf|ordersstock|cn10y1ybp|社融|社会融资|采购经理|居民消费价格"
MONEY = r"m[12]|tsf|loan|lpr|repo|fed|reer|usdcny|money|centralbank|货币|社融|社会融资|贷款|逆回购|汇率|美联储|金融机构"
FISCAL = r"fiscal|budget|property|realestate|land|infra|housing|财政|预算|房地|商品房|房屋|土地|基建|基础设施"


def _label(meta):
    return re.sub(r"[\s_./:-]", "", meta["code"] + " " + meta["name"]).casefold()


def annotate(meta, watch):
    for key in ("unit", "provider", "publisher", "notes"):
        meta[key] = meta[key] or ""
    if meta["batch"] is not None:
        meta["batch"] = int(meta["batch"])
    meta["gapSlots"] = meta["gapSlots"] or 0
    label, code = _label(meta), meta["code"]
    cn = code.startswith("cn_") or re.search(r"中国|全国|人民币|china|chinese", label)
    us = code.startswith("us_") or re.search(r"美国|美债|美联储|unitedstates|american", label)
    hs300 = re.search(INDICES["hs300"][1], label)
    valuation = any(re.search(pattern, label) for _, pattern in INDICES.values()) or (
        re.search(US_EQUITY, label) and not re.search("vix|波动率", label))
    commodities_risk = re.search(FUTURES + "|" + SPOT + r"|vix|ccc|oas|波动率|大宗商品", label)
    categories = {
        "overview": code in watch,
        "china_macro": cn and not (valuation or commodities_risk),
        "us_macro": us and not (valuation or commodities_risk),
        "money_credit": re.search(MONEY, label),
        "fiscal_property": cn and re.search(FISCAL, label),
        "rates_credit": not valuation and re.search(RATES, label),
        "equity_valuation": valuation,
        "equity_bond": hs300 or code == "cn_gov_10y",
        "commodities_risk": commodities_risk,
        "comparison": True,
        "econometrics": True,
        "business_cycle": cn and re.search(CYCLE, label),
    }
    notes = [RETROSPECTIVE]
    if not meta["unit"]:
        notes.append("源目录单位留空（指数类请按原始来源核对单位与基期，不猜测覆盖原定义）。")
    if re.search(r"pmi|采购经理", label) and meta["unit"] == "%":
        notes.append("源目录原标为 %，PMI 实为扩散指数（50 为荣枯线，概览页按指数点展示），保留原目录定义不直接覆盖。")
    if re.search(r"累计|ytd|fiscalgrowth", label):
        notes.append("累计同比不可直接相减推算单月同比。")
    if re.search("m1", label):
        notes.append("M1 在 2025 年前后的口径待核实。")
    if valuation:
        notes.append(TOPICS["equity_valuation"])
    if re.search(FUTURES, label):
        notes.append("连续合约含展期价差，不能直接作为投资组合收益。")
    if re.search("ccc", label):
        notes.append("仅代表 CCC 及以下评级组合。")
    if re.search("breakeven", label):
        notes.append("盈亏平衡通胀为近似值，未剔除风险及流动性溢价。")
    if re.search(r"infra|基建|基础设施", label):
        notes.append("基建投资是否包含电力尚未单独核实。")
    if code == "cn_fiscal_growth_pp":
        notes.append("财政支出与收入增速差不代表赤字率。")
    if code == "cn_tsf_sum_12m":
        notes.append("过去 12 个月社融增量合计不等于信用脉冲。")
    meta.update(sourceKind="private", pointInTimeReady=False, caveats=notes,
                topics=[key for key, match in categories.items() if match])
    return meta


def comparison_warnings(metas):
    labels = [_label(m) for m in metas]
    units = {m["unit"] for m in metas}
    warnings = []
    if len({m["frequency"] for m in metas}) > 1:
        warnings.append("混频序列的观察窗口不同，对齐观察期不代表各项数据在同一天可得。")
    if any(re.search(r"累计|ytd|fiscalgrowth", label) for label in labels):
        warnings.append("累计同比不可直接相减推算单月同比。")
    if len(units) > 1:
        warnings.append("不同单位不能直接相减，比较变化方向可分别标准化。")
    if "" in units:
        warnings.append("部分源单位未标明，请先核实。")
    currencies = set()
    for unit in units:
        for name, pattern in (("USD", r"美元|USD|\$"), ("CNY", r"(?<![美欧日])元|人民币|RMB|CNY|¥"),
                              ("EUR", "欧元|EUR|€"), ("JPY", "日元|JPY"), ("GBP", "英镑|GBP|£")):
            if re.search(pattern, unit, re.I):
                currencies.add(name)
    if len(currencies) > 1:
        warnings.append("不同币种的价格未作汇率折算。")
    if any(re.search(FUTURES, text) for text in labels) and any(re.search(SPOT, text) for text in labels):
        warnings.append("期货与现货混选，连续合约含展期价差，请分别标准化。")
    return warnings


def _cycle(entries, read_points):
    growth = next((m["code"] for m in entries.values() if m["frequency"] == "M"
                   and re.search(GROWTH, _label(m)) and "累计" not in m["name"]), None)
    keys = dict(growth=growth, inflation="cn_cpi_yoy", ordersSpread="cn_orders_stock_pts",
                credit="cn_tsf_sum_12m", termSpread="cn_10y_1y_bp")
    inputs = {k: code for k, code in keys.items() if code in entries}
    data = {k: {p["period"]: p["value"] for p in read_points(entries[code], monthly=True)}
            for k, code in inputs.items()}
    months = set(data.get("growth", {})) | set(data.get("inflation", {}))
    trajectory = []
    for month in sorted(months):
        previous = (date.fromisoformat(month + "-01") - timedelta(days=1)).isoformat()[:7]

        def momentum(key):
            observations = data.get(key, {})
            now, before = observations.get(month), observations.get(previous)
            return now - before if now is not None and before is not None else None

        g, i = momentum("growth"), momentum("inflation")
        quadrant = None
        if g is not None and i is not None:
            if g == 0 or i == 0:
                quadrant = "边界"
            elif g > 0:
                quadrant = "过热" if i > 0 else "复苏"
            else:
                quadrant = "滞胀" if i > 0 else "衰退"
        trajectory.append(dict(period=month, growthMomentum=g, inflationMomentum=i,
                               inflation=data.get("inflation", {}).get(month),
                               ordersSpread=data.get("ordersSpread", {}).get(month),
                               credit=data.get("credit", {}).get(month),
                               termSpread=data.get("termSpread", {}).get(month), quadrant=quadrant))
    return dict(pointInTimeReady=False, inputs=inputs, trajectory=trajectory,
                method="工业增加值同比与 CPI 同比相对前一日历月的百分点变化定象限。"
                       "任一变化为零时标边界，缺期不分类。辅助观察 PMI 新订单减产成品库存、"
                       "连续 12 个月社融增量和中债 10 年减 1 年月末利差，仅作事后分析。")


def build_bundle(topic, items, read_points):
    entries = {m["code"]: m for m in items}
    sections, recommended = [], []
    cache = {}

    def match(pattern):
        return [code for code, meta in entries.items() if re.search(pattern, _label(meta))]

    def section(key, title, codes, *, same_period=False):
        available = [code for code in codes if code in entries]
        if not available:
            return
        for code in available:
            if code not in cache:
                cache[code] = {pt["period"]: pt["value"] for pt in read_points(entries[code])
                               if pt["value"] is not None}
        common = None
        if same_period:
            common = max(set.intersection(*(set(cache[c]) for c in available)), default=None)
        cards = []
        for code in available:
            m, samples = entries[code], cache[code]
            period = common if same_period else max(samples, default=None)
            value = samples.get(period)
            history = [v for p, v in samples.items() if period and p <= period]
            rank = 100 * sum(v <= value for v in history) / len(history) if history else None
            cards.append(dict(code=code, name=m["name"], unit=m["unit"], period=period,
                              value=value, latestPercentile=rank))
        sections.append(dict(key=key, title=title, cards=cards))
        if len(cards) > 1:
            mixed = len({entries[c]["frequency"] for c in available[:8]}) > 1
            recommended.append(dict(label=title, codes=available[:8],
                                    align="monthly_eom" if mixed else "exact"))

    cycle = None
    if topic == "rates_credit":
        section("cn_curve", "中债国债收益率曲线", [f"cn_gov_{t}y" for t in (1, 2, 3, 5, 7, 10, 20, 30)],
                same_period=True)
        section("us_curve", "美国国债收益率曲线",
                [f"us_ust_{t}" for t in ("3m", "1y", "2y", "3y", "5y", "7y", "10y", "20y", "30y")],
                same_period=True)
        section("credit", "三年期票据与国债", ["cn_gov_3y", "cn_mtn_aaa_3y", "cn_mtn_aa_3y"], same_period=True)
        section("credit_spreads", "三年期信用与等级利差",
                ["cn_aaa_3y_gov_bp", "cn_aa_3y_gov_bp", "cn_aa_aaa_bp"], same_period=True)
        section("term_spreads", "期限与跨市场利差",
                ["cn_10y_1y_bp", "cn_10y_2y_bp", "cn_gov_30y_10y_bp",
                 "us_10y_2y_bp", "us_10y_3m_bp", "cn_minus_us_10y_bp"])
    elif topic == "equity_valuation":
        for key, (name, pattern) in INDICES.items():
            section(key, name, [c for c in match(pattern) if entries[c]["recordType"] == "raw"], same_period=True)
        section("us_equity", "美国股指", match(US_EQUITY))
    elif topic == "equity_bond":
        section("equity_bond", "沪深 300 盈利收益率及股债利差",
                ["cn_hs300_ey_gov10_pp", "cn_hs300_ey_pct", "cn_gov_10y", "cn_hs300_pe_ttm"],
                same_period=True)
    elif topic == "commodities_risk":
        section("oil", "原油月现货及差价", ["gl_brent_spot_month", "gl_wti_spot_month", "gl_brent_wti_usd"],
                same_period=True)
        section("metals", "沪金与沪铜主力连续合约", match(FUTURES))
        section("risk", "波动率与信用风险", match(r"vix|ccc|波动率"))
    elif topic == "business_cycle":
        cycle = _cycle(entries, read_points)
        section("cycle", "增长、通胀与辅助指标", list(cycle["inputs"].values()))
    elif topic == "overview":
        for market, title in (("cn_", "中国月度观察"), ("us_", "美国月度观察"), ("gl_", "全球月度观察")):
            section(market[:2], title, [code for code in entries if code.startswith(market)])
        section("other", "其他月度观察", [c for c in entries if not c.startswith(("cn_", "us_", "gl_"))])
    else:
        groups = {
            "china_macro": ["cn_cpi_yoy", "cn_ppi_yoy", "cn_cpi_ppi_pp", "cn_orders_stock_pts"],
            "us_macro": ["us_payroll_change_k", "us_wage_yoy", "us_core_cpi_yoy", "us_cpi_yoy"],
            "money_credit": ["cn_m1_yoy", "cn_m2_yoy", "cn_m1_m2_pp", "cn_tsf_sum_12m"],
            "fiscal_property": ["cn_fiscal_exp_ytd_yoy", "cn_fiscal_rev_ytd_yoy", "cn_fiscal_growth_pp"],
            "comparison": ["cn_gov_10y", "us_ust_10y", "cn_minus_us_10y_bp"],
            "econometrics": ["cn_cpi_yoy", "cn_ppi_yoy"],
        }
        section("core", "重点指标", groups[topic])
        if topic == "fiscal_property":
            section("property", "销售、开工与到位资金", match(r"property|realestate|商品房|房屋|房地"))
    cards = [card for group in sections for card in group["cards"]]
    return dict(topic=topic, raw=[m for m in items if m["recordType"] == "raw"],
                derived=[m for m in items if m["recordType"] == "derived"], cards=cards,
                sections=sections, recommended=recommended, caveats=[RETROSPECTIVE, TOPICS[topic]],
                cycle=cycle, pointInTimeReady=False)
