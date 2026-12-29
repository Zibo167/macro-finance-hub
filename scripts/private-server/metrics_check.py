"""V3 formulas from macro-private-v3/verify_metrics.py, independent of the offline package."""

import math
from datetime import date


# (left, right, multiplier, calendar). Comparison is by exact day or month.
PAIRS = {
    "cn_aaa_3y_gov_bp": ("cn_mtn_aaa_3y", "cn_gov_3y", 100, "D"),
    "cn_aa_3y_gov_bp": ("cn_mtn_aa_3y", "cn_gov_3y", 100, "D"),
    "cn_aa_aaa_bp": ("cn_mtn_aa_3y", "cn_mtn_aaa_3y", 100, "D"),
    "cn_gov_30y_10y_bp": ("cn_gov_30y", "cn_gov_10y", 100, "D"),
    "gl_brent_wti_usd": ("gl_brent_spot_month", "gl_wti_spot_month", 1, "M"),
    "us_10y_2y_bp": ("us_ust_10y", "us_ust_2y", 100, "D"),
    "cn_10y_1y_bp": ("cn_gov_10y", "cn_gov_1y", 100, "D"),
    "cn_10y_2y_bp": ("cn_gov_10y", "cn_gov_2y", 100, "D"),
    "cn_minus_us_10y_bp": ("cn_gov_10y", "us_ust_10y", 100, "D"),
    "cn_m1_m2_pp": ("cn_m1_yoy", "cn_m2_yoy", 1, "M"),
    "cn_cpi_ppi_pp": ("cn_cpi_yoy", "cn_ppi_yoy", 1, "M"),
    "cn_orders_stock_pts": ("cn_pmi_new_orders", "cn_pmi_inventory", 1, "M"),
    "cn_fiscal_growth_pp": ("cn_fiscal_exp_ytd_yoy", "cn_fiscal_rev_ytd_yoy", 1, "M"),
    "us_10y_3m_bp": ("us_ust_10y", "us_ust_3m", 100, "D"),
    "us_breakeven_10y_pp": ("us_ust_10y", "us_tips_10y", 1, "D"),
    "us_cpi_core_pp": ("us_cpi_yoy", "us_core_cpi_yoy", 1, "M"),
    "cn_lpr_5y_1y_bp": ("cn_lpr_5y", "cn_lpr_1y", 100, "M"),
}
SINGLE = {
    "us_payroll_change_k": "us_nonfarm_sa",
    "us_m2_yoy": "us_m2_sa",
    "cn_tsf_sum_12m": "cn_tsf_flow",
    "cn_core_cpi_yoy": "cn_core_cpi_index",
}


def _calendar_key(period, freq):
    text = period if freq == "D" else period + "-01"
    parsed = date.fromisoformat(text)
    if parsed.isoformat() != text:
        raise ValueError("非标准观察期")
    return parsed.toordinal() if freq == "D" else parsed.year * 12 + parsed.month - 1


def _expected(db):
    frequencies = {code: "M" for code in SINGLE.values()}
    for left, right, _, freq in PAIRS.values():
        frequencies[left] = frequencies[right] = freq
    frequencies.update(cn_hs300_pe_ttm="D", us_wage_sa="M")
    values = {}
    seen = set()
    for name, period, value in db.execute("SELECT series_id, period, value FROM observations"):
        if (name, period) in seen or (value is not None and not math.isfinite(value)):
            raise ValueError("重复观察期或无效输入")
        seen.add((name, period))
        if name in frequencies:
            key = _calendar_key(period, frequencies[name])
            if value is not None:
                values.setdefault(name, {})[key] = value

    expected = {}
    for metric, (left, right, multiplier, freq) in PAIRS.items():
        a, b = values[left], values[right]
        expected[metric] = freq, {
            k: (a[k] - b[k]) * multiplier for k in a.keys() & b.keys()
        }
    for metric, name in SINGLE.items():
        x = values[name]
        out = {}
        for k, value in x.items():
            if metric == "us_payroll_change_k":
                if k - 1 in x:
                    out[k] = value - x[k - 1]
            elif metric == "us_m2_yoy":
                if x.get(k - 12, 0) != 0:
                    out[k] = value / x[k - 12] * 100 - 100
            elif metric == "cn_tsf_sum_12m":
                months = range(k - 11, k + 1)
                if all(m in x for m in months):
                    out[k] = math.fsum(x[m] for m in months)
            elif metric == "cn_core_cpi_yoy":
                out[k] = value - 100
        expected[metric] = "M", out

    pe, ref, wage = values["cn_hs300_pe_ttm"], values["cn_gov_10y"], values["us_wage_sa"]
    ey = {k: 100 / v for k, v in pe.items() if v > 0}
    expected["cn_hs300_ey_pct"] = "D", ey
    expected["cn_hs300_ey_gov10_pp"] = "D", {k: ey[k] - ref[k] for k in ey.keys() & ref.keys()}
    expected["us_wage_yoy"] = "M", {
        k: (v - wage[k - 12]) * 100 / wage[k - 12] for k, v in wage.items() if wage.get(k - 12, 0) > 0
    }
    return expected


def verify_metrics(db):
    expected = _expected(db)
    checked = set()
    rows = 0
    for metric, period, value, _ in db.execute("SELECT metric, period, value, unit FROM signals"):
        freq, pending = expected[metric]
        target = pending.pop(_calendar_key(period, freq))  # unexpected and repeated rows fail
        if not math.isfinite(value) or not math.isfinite(target) or abs(value - target) > 1e-7:
            raise ValueError("派生值复算失败")
        checked.add(metric)
        rows += 1
    if len(checked) != 24 or any(pending for _, pending in expected.values()):
        raise ValueError("缺少派生序列或观测")
    return len(checked), rows
