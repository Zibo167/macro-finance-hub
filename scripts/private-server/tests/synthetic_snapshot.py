"""Deterministic, artificial V3 tables. Only tests write inside their disposable sandbox."""

import csv
import hashlib
import json
import sqlite3
import sys
from contextlib import closing, contextmanager
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

SERVER = Path(__file__).resolve().parents[1]
if str(SERVER) not in sys.path:
    sys.path.insert(0, str(SERVER))

import paths
from metrics_check import PAIRS, SINGLE


@contextmanager
def sandbox():
    scratch = SERVER.parents[1] / ".handoff"
    scratch.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="v3-test-", dir=scratch) as directory:
        root = Path(directory).resolve()
        (root / "site").mkdir()
        with patch.object(paths, "PROJECT_ROOT", root / "site"):
            yield root


SCHEMA = """
PRAGMA foreign_keys=ON;
PRAGMA temp_store=MEMORY;
CREATE TABLE series(
  series_id TEXT PRIMARY KEY, choice_id TEXT, name TEXT, unit TEXT, frequency TEXT,
  first_period TEXT, last_period TEXT, obs_count INTEGER, valid_count INTEGER,
  gap_slots INTEGER, publisher TEXT, provider TEXT, notes TEXT, point_in_time_ready INTEGER,
  source_start TEXT, source_end TEXT
);
CREATE TABLE observations(
  series_id TEXT REFERENCES series, obs_date TEXT, period TEXT, value REAL, publish_date TEXT,
  flags TEXT, source_date TEXT, source_value TEXT, source_publish_date TEXT,
  PRIMARY KEY(series_id,obs_date), UNIQUE(series_id,period)
);
CREATE VIEW series_data AS SELECT * FROM series JOIN observations USING(series_id);
CREATE TABLE additions(series_id TEXT PRIMARY KEY REFERENCES series, batch INTEGER);
CREATE TABLE calculations(metric TEXT, period TEXT, value REAL, unit TEXT, PRIMARY KEY(metric,period));
CREATE VIEW signals AS SELECT * FROM calculations;
CREATE TABLE watchlist(
  position INTEGER PRIMARY KEY, market TEXT, label TEXT, code TEXT UNIQUE, display_unit TEXT
);
CREATE VIEW watch_history AS
  SELECT w.code,o.period,o.value FROM watchlist w JOIN observations o ON w.code=o.series_id
  UNION ALL
  SELECT w.code,s.period,s.value FROM watchlist w JOIN signals s ON w.code=s.metric;
CREATE VIEW watch_latest AS
  WITH latest AS (SELECT code, max(period) period FROM watch_history GROUP BY code)
  SELECT w.*, a.period, a.value, b.value AS previous_calendar_month
  FROM watchlist w JOIN latest l USING(code) JOIN watch_history a USING(code,period)
  LEFT JOIN watch_history b ON b.code=w.code AND
      b.period=strftime('%Y-%m',a.period||'-01','-1 month');
"""
WATCH = (
    "cn_m1_yoy", "cn_m2_yoy", "cn_m1_m2_pp", "cn_industrial_yoy",
    "cn_cpi_yoy", "cn_ppi_yoy", "cn_pmi_mfg", "cn_retail_yoy",
    "cn_tsf_yoy", "cn_property_sales_ytd_yoy", "us_payroll_change_k", "us_unemployment",
    "us_core_pce_yoy", "us_industrial_yoy", "us_retail_mom", "gl_brent_spot_month",
)
QUERIES = {
    "catalog.csv": "SELECT * FROM series ORDER BY series_id",
    "observations.csv": "SELECT * FROM observations ORDER BY series_id,obs_date",
    "signals.csv": "SELECT * FROM signals ORDER BY metric,period",
    "overview.csv": "SELECT * FROM watch_latest ORDER BY position",
}


def _catalog():
    types = {code: "M" for code in SINGLE.values()}
    for left, right, _, freq in PAIRS.values():
        types[left] = types[right] = freq
    types.update({code: "M" for code in WATCH if code not in PAIRS and code not in SINGLE})
    types.update(us_wage_sa="M", cn_gdp_yoy="Q", us_gdp_yoy="Q",
                 us_claims="W", us_fed_assets="W", us_mortgage_30y="W")
    for index in ("sz50", "hs300", "zz500", "zz1000", "cyb"):
        for measure in ("close", "pe_ttm", "pb_mrq"):
            types[f"cn_{index}_{measure}"] = "D"
    for code in ("us_sp500_close", "us_vix", "us_ccc_oas", "cn_gold_close", "cn_copper_close",
                 "cn_gov_5y", "cn_gov_7y", "us_ust_1y"):
        types[code] = "D"
    for code in ("cn_loans_new", "cn_reverse_repo_7d", "cn_land_sales_ytd_yoy",
                 "cn_property_start_ytd_yoy", "cn_property_funding_ytd_yoy", "cn_infra_ytd_yoy",
                 "cn_manufacturing_ytd_yoy", "cn_profit_ytd_yoy", "cn_pmi_export",
                 "cn_reer", "cn_usdcny_fix", "us_pmi", "us_nasdaq_close", "us_participation",
                 "us_housing_starts", "us_existing_home_sales", "us_sentiment", "us_durable",
                 "us_fed_funds", "us_pce_yoy", "us_exports", "cn_property_invest_ytd_yoy"):
        types[code] = "M"
    while len(types) < 94:
        types[f"test_other_{len(types)}"] = "M"
    assert len(types) == 94
    return types


def _label(code):
    special = {
        "cn_m1_yoy": "M1 同比", "cn_m2_yoy": "M2 同比", "cn_industrial_yoy": "工业增加值同比",
        "cn_gold_close": "沪金主力连续期货", "cn_copper_close": "沪铜主力连续期货",
        "gl_brent_spot_month": "布伦特现货", "gl_wti_spot_month": "WTI 现货",
        "us_vix": "VIX 波动率指数", "us_ccc_oas": "美国 CCC OAS",
    }
    for key, name in (("sz50", "上证 50"), ("hs300", "沪深 300"), ("zz500", "中证 500"),
                      ("zz1000", "中证 1000"), ("cyb", "创业板指")):
        if code.startswith("cn_" + key + "_"):
            special[code] = name + (" 价格指数收盘" if code.endswith("_close")
                                    else " 市盈率 PE" if code.endswith("_ttm") else " 市净率 PB")
    return "合成 " + special.get(code, code + (" 累计同比" if "_ytd_yoy" in code else ""))


def _unit(code):
    if code in ("cn_gold_close", "cn_copper_close"):
        return "元/克" if "gold" in code else "元/吨"
    if code.startswith("gl_"):
        return "美元/桶"
    if code.endswith(("_bp", "_pp")):
        return code.split("_")[-1]
    if code.endswith(("_ttm", "_mrq")):
        return "倍"
    if code.startswith("cn_tsf_") and not code.endswith("_yoy"):
        return "亿元"
    if code.endswith(("_close", "_pts")) or "pmi" in code:
        return "点"
    return {"us_vix": "", "us_payroll_change_k": "千人", "us_wage_sa": "美元"}.get(code, "%")


def _calendars(full):
    if not full:
        return {
            "D": ["2000-01-03", "2000-01-20", "2000-03-10", "2000-03-14", "2001-01-05", "2001-04-02"],
            "W": ["2000-01-07", "2000-01-14", "2000-02-04", "2000-03-10"],
            "M": [f"{2000+i//12}-{1+i%12:02}" for i in range(16)],
            "Q": ["2000-Q1", "2000-Q2", "2000-Q4", "2001-Q1"],
        }
    return {
        "D": [(date(2000, 1, 1) + timedelta(days=i)).isoformat() for i in range(720)],
        "W": [(date(1970, 1, 2) + timedelta(weeks=i)).isoformat() for i in range(5000)],
        "M": [f"{1970+i//12}-{1+i%12:02}" for i in range(460)],
        "Q": [f"{1970+i//4}-Q{1+i%4}" for i in range(200)],
    }


def _observations(db, full):
    types, calendars = _catalog(), _calendars(full)
    # Full fixtures have all five V3 cardinalities, but dates and values are artificial.
    nonweekly = sum(len(calendars[freq]) for freq in types.values() if freq != "W")
    weeks = 57179 - nonweekly - 1  # payroll has three extra months; M1 & M2 each omit one
    for i, (code, freq) in enumerate(types.items()):
        periods = calendars[freq]
        gaps = int(freq == "Q" and not full)
        if code == "cn_m1_yoy":
            periods = periods[:-2] + periods[-1:]
            gaps = 1
        elif code == "cn_m2_yoy":
            periods = periods[:-1]
        elif full and code == "us_nonfarm_sa":
            periods = periods + ["2008-05", "2008-06", "2008-07"]
        elif full and freq == "W":
            periods = periods[:weeks - 4800 if code == "us_claims" else 2400]

        db.execute("INSERT INTO series VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (code, f"fixture-{i}", _label(code), _unit(code), freq, periods[0], periods[-1],
                    len(periods), len(periods), gaps, "合成发布方", "合成渠道", "仅作测试", 0, None, None))
        if i >= 40:
            db.execute("INSERT INTO additions VALUES (?,?)", (code, 2 if i < 65 else 4))
        rows = []
        for j, period in enumerate(periods):
            day = period
            if freq == "M":
                day += "-01"
            elif freq == "Q":
                day = f"{period[:4]}-{int(period[-1])*3:02}-01"
            value = (10 + i + (i % 7 + 1) * (j % 13)) / 4
            if code == "cn_m1_yoy" and period == periods[-1]:
                value = 0
            publish = None if j % 2 == 0 or freq == "D" else day
            rows.append((code, day, period, value, publish, "missing" if publish is None else "",
                         day, str(value), publish))
        db.executemany("INSERT INTO observations VALUES (?,?,?,?,?,?,?,?,?)", rows)


def _signals(db):
    # Produce the fixture independently of the Python recomputation, using calendar joins in SQL.
    for metric, (left, right, multiplier, _) in PAIRS.items():
        db.execute("""INSERT INTO calculations
            SELECT ?,a.period,(a.value-b.value)*?,? FROM observations a
            JOIN observations b USING(period) WHERE a.series_id=? AND b.series_id=?""",
                   (metric, multiplier, _unit(metric), left, right))
    db.executescript("""
        INSERT INTO calculations
          SELECT 'us_payroll_change_k',a.period,a.value-b.value,'千人'
          FROM observations a JOIN observations b USING(series_id)
          WHERE a.series_id='us_nonfarm_sa' AND b.period=strftime('%Y-%m',a.obs_date,'-1 month');
        INSERT INTO calculations
          SELECT CASE a.series_id WHEN 'us_m2_sa' THEN 'us_m2_yoy' ELSE 'us_wage_yoy' END,
                 a.period, (a.value-b.value)*100/b.value, '%'
          FROM observations a JOIN observations b USING(series_id)
          WHERE a.series_id IN ('us_m2_sa','us_wage_sa') AND b.period=strftime('%Y-%m',a.obs_date,'-1 year')
            AND b.value>0;
        INSERT INTO calculations
          SELECT 'cn_tsf_sum_12m',a.period,sum(b.value),'亿元' FROM observations a
          JOIN observations b USING(series_id) WHERE a.series_id='cn_tsf_flow'
            AND b.obs_date BETWEEN date(a.obs_date,'-11 months') AND a.obs_date
          GROUP BY a.period HAVING count(*)=12;
        INSERT INTO calculations
          SELECT 'cn_core_cpi_yoy',period,value-100,'%' FROM observations WHERE series_id='cn_core_cpi_index';
        INSERT INTO calculations
          SELECT 'cn_hs300_ey_pct',period,100/value,'%' FROM observations
          WHERE series_id='cn_hs300_pe_ttm' AND value>0;
        INSERT INTO calculations
          SELECT 'cn_hs300_ey_gov10_pp',a.period,a.value-b.value,'pp' FROM calculations a
          JOIN observations b USING(period) WHERE a.metric='cn_hs300_ey_pct' AND b.series_id='cn_gov_10y';
    """)


def write_manifest(directory, db):
    info = {"series_count": db.execute("SELECT count(*) FROM series").fetchone()[0],
            "row_count": db.execute("SELECT count(*) FROM observations").fetchone()[0],
            "files": {}}
    for filename in ("choice.sqlite3", *QUERIES):
        info["files"][filename] = hashlib.sha256((directory / filename).read_bytes()).hexdigest()
    (directory / "manifest.json").write_text(json.dumps(info), encoding="utf-8")


def export_files(directory, db):
    db.commit()
    for filename, query in QUERIES.items():
        with (directory / filename).open("w", encoding="utf-8-sig", newline="") as output:
            rows = db.execute(query)
            writer = csv.writer(output)
            writer.writerow([col[0] for col in rows.description])
            writer.writerows(rows)
    write_manifest(directory, db)


def make_snapshot(directory: Path, *, full=False):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(directory / "choice.sqlite3")) as db:
        db.executescript(SCHEMA)
        _observations(db, full)
        _signals(db)
        db.executemany("INSERT INTO watchlist VALUES(?,?,?,?,?)", [
            (i, code.split("_")[0], _label(code), code, _unit(code)) for i, code in enumerate(WATCH, 1)
        ])
        export_files(directory, db)
    return directory
