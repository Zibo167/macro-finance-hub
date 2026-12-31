"""Only deterministic, in-process fixtures. No external service or private data."""
from contextlib import closing
import csv
import io
import json
import sqlite3
import unittest

from synthetic_snapshot import make_snapshot, sandbox
from repository import Repository, open_readonly
from research_topics import NAMES, TOPICS


class QueryTests(unittest.TestCase):
    def setUp(self):
        self.root = self.enterContext(sandbox())
        self.snapshot = make_snapshot(self.root / "synthetic")
        self.repo = self.enterContext(Repository(self.snapshot))

    def test_connection_is_immutable_and_never_creates_a_file(self):
        db = self.repo.db
        for name, expected in (("query_only", 1), ("trusted_schema", 0), ("temp_store", 2)):
            self.assertEqual(db.execute("PRAGMA " + name).fetchone()[0], expected)
        db.execute("PRAGMA query_only=OFF")
        with self.assertRaises(sqlite3.OperationalError):
            db.execute("CREATE TABLE denied(x)")
        with self.assertRaises(sqlite3.OperationalError):
            open_readonly(self.root / "missing")
        with self.assertRaises(ValueError):
            open_readonly(self.root / "site")
        self.assertFalse((self.root / "missing").exists())
        (self.snapshot / "choice.sqlite3-shm").touch()
        with self.assertRaises(sqlite3.OperationalError):
            open_readonly(self.snapshot)

    def test_latest_and_calendar_predecessor_are_distinct(self):
        view = self.repo.get_overview()
        self.assertEqual(len(view["items"]), 16)
        self.assertEqual([i["position"] for i in view["items"]], list(range(1, 17)))
        self.assertEqual(view["availableMonths"][:2], ["2001-04", "2001-03"])
        m1, m2 = view["items"][:2]
        self.assertEqual((m1["period"], m1["value"], m1["previousPeriod"], m1["previousCalendarMonth"]),
                         ("2001-04", 0, "2001-03", None))
        self.assertEqual(m2["period"], "2001-03")
        month = self.repo.get_overview("2001-04")["items"]
        self.assertIsNone(month[1]["value"])
        self.assertEqual(month[1]["previousCalendarMonth"], m2["value"])
        self.assertTrue(all(m["period"] == "2001-04" and not m["pointInTimeReady"] for m in month))
        self.assertEqual(self.repo.get_overview("2001-01")["items"][0]["previousPeriod"], "2000-12")
        self.assertTrue(all(m["value"] is None for m in self.repo.get_overview("1990-01")["items"]))
        for invalid in ("2001-00", "2000-13", "2001-1", "2001-01-01", "2001-01'"):
            self.assertRaises(ValueError, self.repo.get_overview, invalid)

    def test_catalog_and_filters(self):
        raw = self.repo.list_catalog(kind="raw")["items"]
        derived = self.repo.list_catalog(kind="derived")["items"]
        self.assertEqual((len(raw), len(derived)), (94, 24))
        self.assertEqual({e["code"]: e["name"] for e in derived}, NAMES)
        self.assertTrue(all(e["topics"] and e["sourceKind"] == "private" and
                            not e["pointInTimeReady"] and e["caveats"] for e in raw + derived))
        self.assertEqual(self.repo.list_catalog(q="工业增加值")["items"][0]["code"], "cn_industrial_yoy")
        self.assertEqual(len(self.repo.list_catalog(q="Us_CcC", frequency="D")["items"]), 1)
        self.assertEqual(self.repo.list_catalog(q="' OR 1=1")["items"], [])
        self.assertEqual(len(self.repo.list_catalog(batch="4")["items"]), 29)
        self.assertEqual(self.repo.list_catalog(kind="derived", batch=4)["items"], [])
        for code, token in (("cn_m1_yoy", "2025"), ("cn_hs300_close", "非总回报"),
                            ("cn_gold_close", "展期"), ("cn_fiscal_exp_ytd_yoy", "累计同比")):
            self.assertIn(token, "".join(next(e for e in raw if e["code"] == code)["caveats"]))
        for filters in ({"kind": "other"}, {"topic": "other"}, {"frequency": "Y"}, {"batch": "3.1"}):
            self.assertRaises(ValueError, self.repo.list_catalog, **filters)

    def test_series_detail_and_calendar_gaps(self):
        r = self.repo.get_series_detail("cn_m1_yoy")
        self.assertEqual(r["gaps"], {"gapSlots": 1, "missingPeriods": ["2001-03"]})
        self.assertEqual(r["stats"]["latest"], 0)
        self.assertAlmostEqual(r["stats"]["latestPercentile"], 100 / 15)
        self.assertEqual(r["observations"][0]["flags"], "missing")
        self.assertIsNone(r["observations"][0]["publishDate"])
        directory = make_snapshot(self.root / "quarter-end")
        with closing(sqlite3.connect(directory / "choice.sqlite3")) as db:
            db.execute("UPDATE observations SET obs_date='2000-12-31' WHERE series_id='cn_gdp_yoy' AND period='2000-Q4'")
            db.commit()
        with Repository(directory) as repo:
            args = dict(code="cn_gdp_yoy", start="2000-02", end="2000-11")
            strict = repo.get_series_detail(**args, cutoffMode="strict_obs_date")
            self.assertEqual([p["period"] for p in strict["observations"]], ["2000-Q1", "2000-Q2"])
            self.assertEqual(strict["cutoffMeta"]["excludedByCutoffCount"], 1)
            q = repo.get_series_detail(**args, cutoffMode="calendar_period_overlap")
        self.assertEqual(q["gaps"]["missingPeriods"], ["2000-Q3"])
        self.assertEqual([p["period"] for p in q["observations"]], ["2000-Q1", "2000-Q2", "2000-Q4"])
        d = self.repo.get_series_detail("cn_aa_aaa_bp", end="2000-03", limit=2)
        self.assertEqual([p["obsDate"] for p in d["observations"]], ["2000-03-10", "2000-03-14"])
        self.assertTrue(all(p["publishDate"] is None for p in d["observations"]))
        empty = self.repo.get_series_detail("cn_m1_yoy", start="2005")["stats"]
        self.assertEqual(empty["validCount"], 0)
        self.assertIsNone(empty["mean"])
        self.assertIsNone(empty["latestPercentile"])

    def test_sample_stats_and_month_end_ignore_explicit_nulls(self):
        directory = make_snapshot(self.root / "nulls")
        with closing(sqlite3.connect(directory / "choice.sqlite3")) as db:
            db.executemany("UPDATE observations SET value=? WHERE series_id='cn_gov_5y' AND period=?",
                           [(0, "2000-01-03"), (None, "2000-01-20"), (2, "2000-03-10"), (4, "2000-03-14")])
            db.commit()
        with Repository(directory) as repo:
            stats = repo.get_series_detail("cn_gov_5y", end="2000")["stats"]
            self.assertEqual(stats, dict(count=4, validCount=3, latest=4, prev=2, min=0, max=4,
                                         mean=2, stdDev=2, p25=1, median=2, p75=3, latestPercentile=100))
            zero = repo.compare_series(["cn_gov_5y"], end="2000", align="monthly_eom", normalize=True)
            self.assertEqual(zero["columnMeta"]["cn_gov_5y"]["status"], "zero_base")
            self.assertEqual([r["values"]["cn_gov_5y"] for r in zero["rows"]], [None, None])
            monthly = repo.compare_series(["cn_gov_5y"], end="2000", align="monthly_eom", normalize=True,
                                          baseMode="custom", basePeriod="2000-03")
            self.assertEqual([r["values"]["cn_gov_5y"] for r in monthly["rows"]], [0, 100])
            self.assertEqual(monthly["series"][0]["observations"][0]["obsDate"], "2000-01-03")
            native = repo.compare_series(["cn_gov_5y"], end="2000", normalize=True,
                                         baseMode="custom", basePeriod="2000-03-10")
            self.assertEqual([r["values"]["cn_gov_5y"] for r in native["rows"]], [0, None, 100, 200])

    def test_alignment_never_carries_over_an_observation(self):
        codes = ["cn_gov_10y", "us_claims", "cn_m1_yoy", "cn_gdp_yoy"]
        exact = self.repo.compare_series(codes)
        self.assertTrue(any("混频" in w for w in exact["warnings"]))
        self.assertTrue(all(sum(v is not None for v in r["values"].values()) <= 2 for r in exact["rows"]))
        monthly = self.repo.compare_series(codes, align="monthly_eom")
        by_month = {row["period"]: row["values"] for row in monthly["rows"]}
        self.assertIsNone(by_month["2000-02"]["cn_gov_10y"])
        self.assertIsNone(by_month["2000-04"]["us_claims"])
        self.assertIsNone(by_month["2000-09"]["cn_gdp_yoy"])
        self.assertEqual([m for m, values in by_month.items() if values["cn_gdp_yoy"] is not None],
                         ["2000-03", "2000-06", "2000-12", "2001-03"])
        self.assertEqual([s["observations"][0]["obsDate"] for s in monthly["series"][:2]],
                         ["2000-01-20", "2000-01-14"])
        cropped = self.repo.compare_series(codes, end="2000-02", align="monthly_eom",
                                           cutoffMode="calendar_period_overlap")
        self.assertEqual(cropped["series"][3]["observations"], [])
        raw = self.repo.compare_series(codes, align="raw_overlay")
        self.assertEqual(raw["rows"], [])
        self.assertEqual([len(s["observations"]) for s in raw["series"]], [6, 4, 15, 4])

    def test_reject_unlisted_or_invalid_parameters(self):
        for codes in ([], ["a"] * 9, ["us_claims"] * 2, ["not' SQL"], [None], "us_claims"):
            self.assertRaises(ValueError, self.repo.compare_series, codes)
        self.assertRaises(KeyError, self.repo.get_series_detail, "no_such_code")
        for kwargs in ({"start": "2020-02-31"}, {"start": "2001", "end": "2000"},
                       {"limit": 0}, {"limit": 10001}, {"limit": True}):
            self.assertRaises(ValueError, self.repo.get_series_detail, "us_claims", **kwargs)
        self.assertRaises(ValueError, self.repo.compare_series, ["us_claims"], align="interpolate")
        self.assertRaises(ValueError, self.repo.compare_series, ["us_claims"], normalize="false")

    def test_bundle_sections_and_cycle(self):
        self.assertEqual(len(TOPICS), 12)
        bundles = {k: self.repo.get_topic_bundle(k) for k in TOPICS}
        for key, bundle in bundles.items():
            self.assertTrue(bundle["cards"] and bundle["recommended"] and bundle["caveats"], key)
            self.assertFalse(bundle["pointInTimeReady"])
            self.assertTrue(all(1 <= len(p["codes"]) <= 8 for p in bundle["recommended"]))
            self.assertTrue(all(key in m["topics"] for m in bundle["raw"] + bundle["derived"]))
        rates = bundles["rates_credit"]["sections"]
        self.assertEqual([len(s["cards"]) for s in rates if s["key"].startswith("credit")], [3, 3])
        self.assertEqual(len({c["period"] for c in rates[0]["cards"]}), 1)
        equity = bundles["equity_valuation"]["sections"]
        self.assertEqual([len(g["cards"]) for g in equity], [3, 3, 3, 3, 3, 2])
        spread = bundles["equity_bond"]["cards"][0]
        detail = self.repo.get_series_detail("cn_hs300_ey_gov10_pp")
        self.assertEqual(spread["latestPercentile"], detail["stats"]["latestPercentile"])
        self.assertEqual(spread["value"], detail["stats"]["latest"])
        self.assertEqual([s["key"] for s in bundles["commodities_risk"]["sections"]], ["oil", "metals", "risk"])
        cycle = bundles["business_cycle"]["cycle"]
        self.assertFalse(cycle["pointInTimeReady"])
        path = cycle["trajectory"]
        self.assertIsNone(path[0]["quadrant"])
        self.assertIsNone(path[1]["termSpread"])
        self.assertIsNotNone(path[1]["quadrant"])
        self.assertIsNotNone(path[2]["ordersSpread"])
        self.assertIsNone(path[10]["credit"])
        self.assertIsNotNone(path[11]["credit"])

    def test_warnings_and_annotated_csv(self):
        codes = ["gl_brent_spot_month", "cn_gold_close"]
        csv_text = self.repo.export_series_csv(codes, end="2000-03", align="monthly_eom")
        first, body = csv_text.split("\r\n", 1)
        header = json.loads(first.removeprefix("# macro-finance-private-v3 "))
        self.assertEqual((header["sourceKind"], header["point_in_time_ready"], header["align"]),
                         ("private", 0, "monthly_eom"))
        self.assertEqual([(c["frequency"], c["unit"]) for c in header["columns"]], [("M", "美元/桶"), ("D", "元/克")])
        for word in ("币种", "单位", "期货与现货", "混频"):
            self.assertIn(word, "".join(header["warnings"]))
        combined = self.repo.compare_series(["cn_property_sales_ytd_yoy", "cn_gdp_yoy"], align="monthly_eom")
        self.assertIn("累计同比", "".join(combined["warnings"]))
        rows = list(csv.reader(io.StringIO(body)))
        self.assertEqual(header["cutoffMode"], "strict_obs_date")
        self.assertEqual(header["transform"], "raw")
        self.assertRegex(header["snapshotDigest"], "^[a-f0-9]{64}$")
        self.assertEqual(rows[0], ["period", "as_of", "partial", "date_mismatch",
                                   "gl_brent_spot_month", "gl_brent_spot_month__obs_date",
                                   "gl_brent_spot_month__publish_date", "cn_gold_close",
                                   "cn_gold_close__obs_date", "cn_gold_close__publish_date"])
        self.assertEqual(rows[2][7:], ["", "", ""])
        raw = self.repo.export_series_csv(codes, align="raw_overlay")
        self.assertIn("code,period,obsDate,publishDate,value\r\n", raw)
