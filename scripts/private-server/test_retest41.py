"""4.1 compare regressions. Every connection is a fresh, synthetic in-memory DB."""
from contextlib import closing
from decimal import Decimal
from http.client import HTTPConnection
import json
import sqlite3
from threading import Thread
import unittest
from unittest.mock import Mock, patch, sentinel

from repository import Repository
from server import PrivateServer


def memory_db(directory):
    assert directory is sentinel.synthetic
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE watchlist(code);
        CREATE TABLE additions(series_id, batch);
        CREATE TABLE series(series_id, name, provider, publisher, frequency, unit,
                            first_period, last_period, valid_count, gap_slots, notes);
        CREATE TABLE observations(series_id, period, obs_date, value REAL, publish_date, flags);
        CREATE TABLE signals(metric, period, value REAL, unit);
    """)

    def add(code, frequency, unit, points):
        db.execute("INSERT INTO series VALUES (?, ?, 'test', 'test', ?, ?, ?, ?, ?, 0, '')",
                   (code, code, frequency, unit, points[0][0], points[-1][0],
                    sum(v is not None for _, v in points)))
        db.executemany("INSERT INTO observations VALUES (?, ?, ?, ?, NULL, '')",
                       [(code, p, p if frequency == "D" else None, v) for p, v in points])

    months = ["2025-01", "2025-02", "2025-03"]
    add("negative", "M", "百分点", list(zip(months, [-4, -2, -3])))
    add("zero", "M", "%", list(zip(months, [0, 2, 4])))
    add("late", "M", "", list(zip(months, [None, 5, 8])))
    add("PMI", "M", "%", [("2025-01", 51)])
    add("cn", "D", "%", [("2025-01-29", 3.2), ("2025-01-30", 3.0)])
    add("us", "D", "%", [("2025-01-29", 2.9), ("2025-01-30", 2.8), ("2025-01-31", 3.1)])
    db.executemany("INSERT INTO signals VALUES ('spread', ?, ?, 'bp')",
                   [("2025-01-29", 30), ("2025-01-30", 20)])
    add("mid", "D", "", [("2025-02-28", 3), ("2025-03-14", 7), ("2025-03-31", 9)])
    add("quarter", "Q", "", [("2025-Q1", 11)])
    db.execute("UPDATE observations SET obs_date='2025-03-31' WHERE series_id='quarter'")
    db.execute("PRAGMA query_only=ON")
    return db


class Retest41(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("repository.open_readonly", side_effect=memory_db))
        self.repo = self.enterContext(Repository(sentinel.synthetic))

    def assert_column(self, result, code, expected):
        self.assertEqual([r["values"][code] for r in result["rows"]], expected)
        series = next(s for s in result["series"] if s["meta"]["code"] == code)
        by_period = dict(zip((r["period"] for r in result["rows"]), expected))
        self.assertEqual([p["value"] for p in series["observations"]],
                         [by_period[p["period"]] for p in series["observations"]])

    def test_negative_base(self):
        delta = self.repo.compare_series(["negative"], transform="delta")
        self.assert_column(delta, "negative", [0, 2, 1])
        self.assertFalse(delta["columnMeta"]["negative"]["directionFlipped"])
        index = self.repo.compare_series(["negative"], transform="index100")
        self.assert_column(index, "negative", [100, 50, 75])
        meta = index["columnMeta"]["negative"]
        self.assertEqual(meta["status"], "negative_base")
        self.assertIs(meta["directionFlipped"], True)
        self.assertIn("翻转", "".join(index["warnings"]))

    def test_zero_base_requires_explicit_rebase(self):
        index = self.repo.compare_series(["zero"], transform="index100")
        meta = index["columnMeta"]["zero"]
        self.assertEqual(meta["status"], "zero_base")
        self.assertIsNone(meta["basePeriod"])
        self.assertEqual(meta["requestedBasePeriod"], "2025-01")
        self.assertEqual(meta["suggestedBasePeriod"], "2025-02")
        self.assert_column(index, "zero", [None] * 3)
        custom = self.repo.compare_series(["zero"], transform="index100",
                                          baseMode="custom", basePeriod="2025-02")
        self.assertEqual(custom["columnMeta"]["zero"]["status"], "ok")
        self.assertEqual(custom["columnMeta"]["zero"]["basePeriod"], "2025-02")
        self.assert_column(custom, "zero", [0, 100, 200])

    def test_common_first(self):
        result = self.repo.compare_series(["zero", "late"], transform="delta", baseMode="common_first")
        for code in ("zero", "late"):
            self.assertEqual(result["columnMeta"][code]["basePeriod"], "2025-02")
        self.assert_column(result, "zero", [-2, 0, 2])
        self.assert_column(result, "late", [None, 0, 3])
        empty = self.repo.compare_series(["late", "PMI"], transform="index100", baseMode="common_first")
        for code in ("late", "PMI"):
            self.assertEqual(empty["columnMeta"][code]["status"], "missing_base")
            self.assert_column(empty, code, [None] * 3)

    def test_common_date(self):
        codes = ["cn", "us", "spread"]
        independent, = self.repo.compare_series(codes, align="monthly_eom", eomMode="independent_eom")["rows"]
        self.assertEqual(independent["values"], {"cn": 3.0, "us": 3.1, "spread": 20})
        self.assertEqual(independent["obsDates"], {"cn": "2025-01-30", "us": "2025-01-31",
                                                   "spread": "2025-01-30"})
        self.assertIs(independent["dateMismatch"], True)
        self.assertEqual(independent["publishDates"], dict.fromkeys(codes))
        common, = self.repo.compare_series(codes, align="monthly_eom", eomMode="last_common_date")["rows"]
        self.assertEqual(common["obsDates"], dict.fromkeys(codes, "2025-01-30"))
        self.assertIs(common["dateMismatch"], False)
        values = common["values"]
        self.assertEqual(values, {"cn": 3.0, "us": 2.8, "spread": 20})
        self.assertEqual((Decimal(str(values["cn"])) - Decimal(str(values["us"]))) * 100, values["spread"])

    def test_mid_month(self):
        options = dict(align="monthly_eom", end="2025-03-14")
        feb, mar = self.repo.compare_series(["mid"], **options)["rows"]
        self.assertFalse(feb["partial"])
        self.assertEqual(mar["values"]["mid"], 7)
        self.assertEqual(mar["asOf"], "2025-03-14")
        self.assertIs(mar["partial"], True)
        full = self.repo.compare_series(["mid"], excludeIncompleteMonth=True, **options)
        self.assertEqual(full["rows"], [feb])
        self.assert_column(full, "mid", [3])
        self.assertEqual([p["period"] for p in full["series"][0]["observations"]], ["2025-02"])

    def test_catalog_units(self):
        catalog = {m["code"]: m for m in self.repo.list_catalog()["items"]}
        self.assertEqual(catalog["late"]["unit"], "")
        self.assertIn("留空", "".join(catalog["late"]["caveats"]))
        self.assertEqual(catalog["PMI"]["unit"], "%")
        self.assertIn("扩散指数", "".join(catalog["PMI"]["caveats"]))

    def test_mid_month_cannot_include_future_quarter_end(self):
        options = dict(codes=["mid", "quarter"], align="monthly_eom", start="2025-03")
        partial, = self.repo.compare_series(**options, end="2025-03-14")["rows"]
        self.assertEqual(partial["values"], {"mid": 7, "quarter": None})
        self.assertEqual(partial["asOf"], "2025-03-14")
        full, = self.repo.compare_series(**options, end="2025-03-31")["rows"]
        self.assertEqual(full["values"], {"mid": 9, "quarter": 11})
        self.assertFalse(full["partial"])
        overlap = self.repo.compare_series(**options, end="2025-03-14", cutoffMode="calendar_period_overlap")
        self.assertEqual(overlap["rows"][0]["values"], {"mid": 7, "quarter": 11})
        self.assertIn("日历期间重叠浏览", "".join(overlap["warnings"]))

    def test_compare_http_validation(self):
        # Exercise the real loopback handler with no configuration, login or cookies.
        server = self.enterContext(PrivateServer(None))
        server.auth = Mock(spec=["require", "clear"])
        server.snapshots = Mock(spec=["active_dir"])
        server.snapshots.active_dir.return_value = sentinel.synthetic
        thread = Thread(target=server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

        def post(**options):
            with closing(HTTPConnection(*server.server_address, timeout=5)) as client:
                client.request("POST", "/api/private/compare", json.dumps(dict(codes=["zero"], **options)),
                               {"Content-Type": "application/json", "Origin": server.origin})
                response = client.getresponse()
                return response.status, json.load(response)

        status, result = post(start="2025-01", end="2025-03")
        self.assertEqual(status, 200)
        self.assert_column(result, "zero", [0, 2, 4])
        for options in (dict(start="2025-12", end="2025-01"), dict(end="2025-02-29"),
                        dict(normalize=None), dict(excludeIncompleteMonth=None), dict(cutoffMode=None),
                        dict(cutoffMode="other"), dict(cutoffMode=True),
                        dict(transform="delta", baseMode="custom"),
                        dict(transform="index100", baseMode="custom", basePeriod="2025-02-29")):
            with self.subTest(options=options):
                self.assertEqual(post(**options)[0], 400)


if __name__ == "__main__":
    unittest.main()
