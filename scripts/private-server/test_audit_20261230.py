"""Stage 1 contract checks. Only generated SQLite files, loopback and local Node are used."""
from contextlib import closing, redirect_stdout
import csv
from decimal import Decimal
import hashlib
from http.client import HTTPConnection
import io
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from threading import Thread
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlencode

SERVER = Path(__file__).resolve().parent
CLOUD = SERVER.parent / "cloudflare"
sys.path.insert(0, str(SERVER / "tests"))
sys.path.insert(0, str(CLOUD))

from synthetic_snapshot import SCHEMA, make_snapshot, sandbox
from repository import Repository
from metrics_check import PAIRS
from server import PrivateServer
import upload_choice_to_d1 as upload

STRICT = "strict_obs_date"
OVERLAP = "calendar_period_overlap"
PREFIX = "# macro-finance-private-v3 "
STAMP = r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$"
CODES = ["q_known", "q_unknown", "m_known", "d_mid"]
TRIO = ["cn", "us", "spread"]


def fixture(root, version=1):
    directory = root / f"source-{version}"
    directory.mkdir()
    with closing(sqlite3.connect(directory / "choice.sqlite3")) as db:
        db.executescript(SCHEMA)

        def add(code, freq, points):
            db.execute("""INSERT INTO series
                (series_id,name,frequency,unit,first_period,last_period,obs_count,valid_count,point_in_time_ready)
                VALUES(?,?,?,'%',?,?,?,?,0)""",
                       (code, code + str(version), freq, points[0][0], points[-1][0], len(points), len(points)))
            db.executemany("""INSERT INTO observations
                (series_id,period,obs_date,value,publish_date,flags) VALUES(?,?,?,?,?,'')""",
                           [(code, p, d, v, pub) for p, d, v, pub in points])

        add("q_known", "Q", [("2025-Q1", "2025-03-31", 11, None)])
        add("q_unknown", "Q", [("2025-Q1", None, 11, None)])
        add("q_empty", "Q", [("2025-Q1", "", 11, None)])
        add("m_known", "M", [("2025-03", "2025-03-31", 11 + version, None)])
        add("m_limit", "M", [("2025-01", None, 1, None), ("2025-02", None, 2, None),
                             ("2025-03", "2025-03-31", 3, None)])
        add("d_mid", "D", [(d, d, v, None) for d, v in (
            ("2025-02-28", 3), ("2025-03-14", 7), ("2025-03-31", 9))])
        for code in ("cn", "cn_gov_10y"):
            add(code, "D", [("2025-01-30", "2025-01-30", 3.0, "2025-02-01")])
        for code in ("us", "us_ust_10y"):
            add(code, "D", [("2025-01-30", "2025-01-30", 2.8, "2025-01-31"),
                            ("2025-01-31", "2025-01-31", 3.1, "2025-02-03")])
        for code in ("spread", "cn_minus_us_10y_bp"):
            db.execute("INSERT INTO calculations VALUES (?,'2025-01-30',20,'bp')", (code,))
        db.execute("INSERT INTO watchlist VALUES (1,'test','fixture','m_known','%')")
        db.commit()
    return directory


# Run both public Worker routes and direct repository reads against node:sqlite.
# The only stubbed service is authentication, as in the loopback tests.
NODE = r"""
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { D1Repository } from "./private-repo.mjs";
import { handlePrivateRequest } from "./worker.mjs";
import { D1Auth } from "./private-auth.mjs";
const { path, requests, switchTo } = JSON.parse(readFileSync(0, "utf8"));
const db = new DatabaseSync(path, { readOnly: true });
const shim = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() { return stmt.get(...args) ?? null; },
      async all() { return { results: stmt.all(...args) }; },
    };
  },
};
D1Auth.prototype.require = async () => {};
async function request([route, params]) {
  const post = route === "compare" || route === "export";
  const url = "https://fixture.invalid/api/private/" + route + (post ? "" : "?" + new URLSearchParams(params));
  const req = new Request(url, {
    method: post ? "POST" : "GET",
    headers: { Origin: "https://fixture.invalid", "Content-Type": "application/json" },
    body: post ? JSON.stringify(params) : undefined,
  });
  const res = await handlePrivateRequest(req, { PRIVATE_DB: shim, PRIVATE_HOST: "fixture.invalid" });
  return [res.status, route === "export" && res.ok ? await res.text() : await res.json()];
}
async function inspect(repo, target) {
  const ready = await repo.snapshotReady();
  try {
    const catalog = await repo.listCatalog();
    if (target) {
      const writer = new DatabaseSync(path);
      writer.exec("BEGIN");
      writer.prepare("UPDATE private_meta SET value=? WHERE key='active_snapshot_id'").run(target);
      writer.prepare("UPDATE private_meta SET value=(SELECT content_digest FROM private_snapshots WHERE snapshot_id=?) WHERE key='active_snapshot_digest'").run(target);
      writer.exec("COMMIT");
      writer.close();
    }
    const detail = await repo.getSeriesDetail({ code: "m_known" });
    delete detail.snapshot.extractedAt;
    return { ready, catalog, detail, overview: await repo.getOverview(), month: await repo.getOverview("2025-03") };
  } catch (error) {
    return { ready, status: error.status, message: error.message };
  }
}
const result = [];
if (requests) {
  for (const pair of requests) result.push(await request(pair));
} else {
  result.push(await inspect(new D1Repository(shim), switchTo));
  if (switchTo) result.push(await inspect(new D1Repository(shim)));
}
db.close();
process.stdout.write(JSON.stringify(result));
"""


def node(db, requests=None, switch_to=None):
    proc = subprocess.run(
        ["node", "--no-warnings", "--input-type=module", "-e", NODE], cwd=CLOUD,
        input=json.dumps(dict(path=str(db), requests=requests, switchTo=switch_to)),
        text=True, encoding="utf-8", capture_output=True, timeout=60,
    )
    if proc.returncode:
        raise AssertionError(proc.stderr)
    return json.loads(proc.stdout)


def put(source, db, name):
    with redirect_stdout(io.StringIO()):
        return upload.upload_snapshot(source, "local-only", sqlite_out=db, snapshot_id=name)


def parse_csv(text):
    line, body = text.split("\r\n", 1)
    if not line.startswith(PREFIX):
        raise AssertionError("missing provenance header")
    reader = csv.DictReader(io.StringIO(body))
    return json.loads(line[len(PREFIX):]), reader.fieldnames, list(reader)


def numeric(rows, codes):
    return [{k: Decimal(v) if v and k in codes else v for k, v in row.items()} for row in rows]


class ContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = cls.enterClassContext(sandbox())
        source = fixture(root)
        cls.db = root / "d1.sqlite"
        with Repository(source) as repo:
            cls.identity = repo.get_series_detail("q_known")["snapshot"]
        # Use the same ID for direct equality of the complete response except wall time.
        put(source, cls.db, cls.identity["snapshotId"])
        cls.server = cls.enterClassContext(PrivateServer(None))
        cls.server.auth = Mock(spec=["require", "clear"])
        cls.server.snapshots = Mock(spec=["active_dir"])
        cls.server.snapshots.active_dir.return_value = source
        thread = Thread(target=cls.server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(cls.server.shutdown)

    def local(self, route, params):
        with closing(HTTPConnection(*self.server.server_address, timeout=10)) as conn:
            post = route in ("compare", "export")
            conn.request("POST" if post else "GET",
                         "/api/private/" + route + ("" if post else "?" + urlencode(params)),
                         json.dumps(params) if post else None,
                         {"Content-Type": "application/json", "Origin": self.server.origin})
            response = conn.getresponse()
            raw = response.read().decode()
            return response.status, raw if route == "export" and response.status == 200 else json.loads(raw)

    def provenance(self, obj, digest_key):
        self.assertEqual(obj["snapshotId"], self.identity["snapshotId"])
        self.assertRegex(obj[digest_key], "^[a-f0-9]{64}$")
        self.assertEqual(obj[digest_key], self.identity["contentDigest"])
        self.assertRegex(obj.pop("extractedAt"), STAMP)

    def parity(self, requests, status=200):
        remote = node(self.db, requests)
        self.assertEqual(len(remote), len(requests))
        results = []
        for (route, params), (js_status, js) in zip(requests, remote):
            py_status, py = self.local(route, params)
            context = (route, params)
            self.assertEqual((py_status, js_status), (status, status), context)
            if status != 200:
                continue
            if route == "export":
                a, fields, rows = parse_csv(py)
                b, js_fields, js_rows = parse_csv(js)
                for header in (a, b):
                    self.provenance(header, "snapshotDigest")
                    self.assertEqual(header["point_in_time_ready"], 0)
                    self.assertEqual(header["sourceKind"], "private")
                self.assertEqual(a, b, context)
                self.assertEqual(fields, js_fields, context)
                keys = ["value"] if a["align"] == "raw_overlay" else params["codes"]
                self.assertEqual(numeric(rows, keys), numeric(js_rows, keys), context)
                results.append((a, fields, rows))
            else:
                for obj in (py, js):
                    self.provenance(obj["snapshot"], "contentDigest")
                    self.assertIs(obj["cutoffMeta"]["pointInTimeReady"], False)
                    self.assertEqual(obj["cutoffMeta"]["unknownObsDatePolicy"], "conservative_period_bounds")
                    self.assertEqual(obj["cutoffMeta"]["mode"], obj["cutoffMode"])
                    for entry in obj.get("series", [obj]):
                        self.assertIs(entry["meta"]["pointInTimeReady"], False)
                self.assertEqual(py, js, context)
                results.append(py)
        return results

    def test_cutoff_matrix(self):
        for mode in (STRICT, OVERLAP):
            for key, boundary in (("end", "2025-03-14"), ("end", "2025-03-31"),
                                  ("start", "2025-03-15"), ("end", "2025-03")):
                with self.subTest(mode=mode, key=key, boundary=boundary):
                    options = {key: boundary, "cutoffMode": mode}
                    requests = [("series", dict(code=c, **options)) for c in CODES]
                    for align in ("exact", "raw_overlay", "monthly_eom"):
                        requests.extend((route, dict(codes=CODES, align=align, **options))
                                        for route in ("compare", "export"))
                    results = self.parity(requests)
                    mid = boundary == "2025-03-14"
                    known = not (mid and mode == STRICT)
                    unknown = known and not (key == "start" and mode == STRICT)
                    daily = [9] if key == "start" else [3, 7] if mid else [3, 7, 9]
                    expected = [[11] if known else [], [11] if unknown else [], [12] if known else [], daily]
                    for detail, values in zip(results[:4], expected):
                        self.assertEqual([p["value"] for p in detail["observations"]], values)
                        self.assertEqual(detail["cutoffMode"], mode)
                        self.assertEqual(detail["cutoffMeta"]["excludedByCutoffCount"], int(not values))
                        self.assertEqual(detail["cutoffMeta"]["excludedUnknownObsDateCount"],
                                         int(not values and detail["meta"]["code"] == "q_unknown"))
                        if mode == OVERLAP:
                            self.assertIn("日历期间重叠浏览", "".join(detail["warnings"]))
                    for idx in range(4, len(results), 2):
                        result, (header, fields, rows) = results[idx:idx+2]
                        align = result["align"]
                        self.assertEqual(header["cutoffMode"], mode)
                        self.assertEqual(header[key], boundary)
                        self.assertEqual(header["warnings"], result["warnings"])
                        self.assertEqual(result["cutoffMeta"]["excludedByCutoffCount"],
                                         sum(not values for values in expected))
                        self.assertEqual(result["cutoffMeta"]["excludedUnknownObsDateCount"], int(not unknown))
                        if mode == OVERLAP:
                            self.assertIn("日历期间重叠浏览", "".join(result["warnings"]))
                        if not unknown:
                            self.assertIn("排除 1 条", "".join(result["warnings"]))
                            self.assertIn("point_in_time_ready = 0", "".join(results[1]["warnings"]))
                        if align == "monthly_eom":
                            expected[-1] = [3, daily[-1]] if len(daily) > 1 else daily
                            last = result["rows"][-1]
                            self.assertEqual(last["period"], "2025-03")
                            self.assertEqual(last["partial"], mid or key == "start")
                            self.assertEqual(rows[-1]["partial"], str(last["partial"]).lower())
                            self.assertEqual(last["values"]["d_mid"], daily[-1])
                            if mid and mode == STRICT:
                                self.assertEqual(last["asOf"], "2025-03-14")
                        for entry, values in zip(result["series"], expected):
                            code = entry["meta"]["code"]
                            self.assertEqual([pt["value"] for pt in entry["observations"]], values)
                            if align == "raw_overlay":
                                self.assertEqual(fields, ["code", "period", "obsDate", "publishDate", "value"])
                                exported = [float(r["value"]) for r in rows if r["code"] == code]
                            else:
                                exported = [float(r[code]) for r in rows if r[code]]
                                self.assertEqual([r["values"][code] for r in result["rows"]
                                                  if r["values"][code] is not None], values)
                            self.assertEqual(exported, values)

    def test_defaults_limit_and_quarter_bucket(self):
        limited, unknown, overlap, bucket, default, csv_result = self.parity([
            ("series", dict(code="m_limit", end="2025-03-14", limit=1)),
            ("series", dict(code="q_empty", end="2025-03-14")),
            ("series", dict(code="q_known", end="2025-02", cutoffMode=OVERLAP)),
            ("compare", dict(codes=["q_known"], end="2025-02", cutoffMode=OVERLAP, align="monthly_eom")),
            ("compare", dict(codes=CODES, end="2025-03-14")),
            ("export", dict(codes=CODES, end="2025-03-14")),
        ])
        self.assertEqual(limited["observations"][0]["period"], "2025-02")
        self.assertEqual(limited["cutoffMeta"]["excludedByCutoffCount"], 1)
        self.assertEqual(unknown["cutoffMeta"]["excludedUnknownObsDateCount"], 1)
        self.assertEqual(len(overlap["observations"]), 1)
        self.assertEqual(bucket["rows"], [])
        for obj in (limited, unknown, default, csv_result[0]):
            self.assertEqual(obj["cutoffMode"], STRICT)
        self.assertEqual(default["cutoffMeta"]["excludedByCutoffCount"], 3)

    def test_http_invalid_parameters(self):
        requests = [("series", {"code": "m_known", "cutoffMode": mode}) for mode in ("", "strict", "0")]
        for route in ("compare", "export"):
            cases = [dict(cutoffMode=x) for x in ("", "invalid", 1, False, None, [], {})]
            cases += [dict(normalize=1), dict(transform="log"), dict(transform=None), dict(baseMode="none"),
                      dict(transform="delta", baseMode="custom"), dict(basePeriod=1),
                      dict(start="2025-04", end="2025-03"), dict(end="2025-02-29")]
            requests.extend((route, dict(codes=TRIO, **case)) for case in cases)
        self.parity(requests, 400)

    def test_missing_daily_dates_are_not_invented(self):
        source = fixture(self.db.parent, 3)
        with closing(sqlite3.connect(source / "choice.sqlite3")) as db:
            db.execute("UPDATE observations SET obs_date=NULL WHERE series_id='cn'")
            db.commit()
        with Repository(source) as repo:
            self.identity = repo.get_series_detail("cn")["snapshot"]
        self.db = self.db.parent / "unknown-day.sqlite"
        put(source, self.db, self.identity["snapshotId"])
        with patch.object(self.server.snapshots, "active_dir", return_value=source):
            params = dict(codes=TRIO, align="monthly_eom", end="2025-01-31")
            independent, csv_result, common = self.parity([
                ("compare", params), ("export", params),
                ("compare", dict(params, eomMode="last_common_date")),
            ])
        self.assertIsNone(independent["rows"][0]["obsDates"]["cn"])
        self.assertEqual(independent["rows"][0]["values"]["cn"], 3)
        self.assertEqual(csv_result[2][0]["cn__obs_date"], "")
        self.assertEqual(common["rows"], [])

    def test_cross_market_offline_audit(self):
        for mode in ("independent_eom", "last_common_date"):
            params = dict(codes=TRIO, align="monthly_eom", eomMode=mode)
            result, (header, fields, rows) = self.parity([("compare", params), ("export", params)])
            common = mode == "last_common_date"
            self.assertEqual(header["transform"], "raw")
            self.assertNotIn("columnMeta", header)
            self.assertEqual(header["eomMode"], mode)
            self.assertEqual(header["cutoffMode"], STRICT)
            self.assertEqual(fields, ["period", "as_of", "partial", "date_mismatch",
                                      *(f for c in TRIO for f in (c, c+"__obs_date", c+"__publish_date"))])
            row, = rows
            api, = result["rows"]
            day = "2025-01-30" if common else "2025-01-31"
            self.assertEqual((row["period"], row["as_of"], row["partial"]), ("2025-01", day, "false"))
            self.assertEqual(row["date_mismatch"], "false" if common else "true")
            self.assertEqual([row[c+"__obs_date"] for c in TRIO], ["2025-01-30", day, "2025-01-30"])
            self.assertEqual([row[c+"__publish_date"] for c in TRIO],
                             ["2025-02-01", "2025-01-31" if common else "2025-02-03", ""])
            self.assertEqual([float(row[c]) for c in TRIO], [3, 2.8 if common else 3.1, 20])
            for c in TRIO:
                self.assertEqual(api["publishDates"][c], row[c+"__publish_date"] or None)
                self.assertEqual(api["obsDates"][c], row[c+"__obs_date"])
            mismatch = row["cn__obs_date"] != row["us__obs_date"]
            self.assertEqual(mismatch, row["date_mismatch"] == "true")
            reconstructed = (Decimal(row["cn"]) - Decimal(row["us"])) * 100
            self.assertEqual(reconstructed == Decimal(row["spread"]), common)
        real_codes = ["cn_gov_10y", "us_ust_10y", "cn_minus_us_10y_bp"]
        (header, _, _), = self.parity([("export", dict(codes=real_codes))])
        self.assertEqual(header["columns"][2]["formulaInputs"],
                         dict(legs=real_codes[:2], pairing="same_obs_date", multiplier=100))

    def test_transformed_exports(self):
        cases = [({}, [3, 7, 9]), (dict(transform="delta", baseMode="common_first"), [0, 4, 6]),
                 (dict(transform="index100", baseMode="custom", basePeriod="2025-03-14"),
                  [3/7*100, 100, 9/7*100]), (dict(normalize=True), [100, 7/3*100, 300])]
        for opts, expected in cases:
            params = dict(codes=["d_mid"], **opts)
            result, (header, _, rows) = self.parity([("compare", params), ("export", params)])
            self.assertEqual([float(r["d_mid"]) for r in rows], expected)
            self.assertEqual(header["baseMode"], opts.get("baseMode", "first_valid"))
            self.assertEqual(header["basePeriod"], opts.get("basePeriod"))
            self.assertEqual(header["transform"], result["transform"])
            if opts:
                self.assertEqual(header["columnMeta"], result["columnMeta"])
                self.assertEqual(header["columns"][0]["displayUnit"], result["columnMeta"]["d_mid"]["displayUnit"])
        (_, _, rows), = self.parity([("export", dict(codes=["us"], align="raw_overlay", transform="delta"))])
        self.assertEqual(rows[-1]["publishDate"], "2025-02-03")
        self.assertAlmostEqual(float(rows[-1]["value"]), 0.3)


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.root = self.enterContext(sandbox())
        self.source = fixture(self.root)
        self.second = fixture(self.root, 2)
        self.db = self.root / "versions.sqlite"
        self.v1 = put(self.source, self.db, "v1")
        self.conn = self.enterContext(closing(sqlite3.connect(self.db, isolation_level=None)))
        self.pointers = self.meta()
        self.original, = node(self.db)
        self.check_read(self.original, self.source, self.v1)

    def meta(self):
        return dict(self.conn.execute("SELECT key,value FROM private_meta"))

    def check_read(self, result, source, manifest):
        self.assertTrue(result["ready"])
        with Repository(source) as repo:
            self.assertEqual(result["catalog"], repo.list_catalog())
            self.assertEqual(result["month"], repo.get_overview("2025-03"))
            self.assertEqual(result["overview"], repo.get_overview())
            detail = repo.get_series_detail("m_known")
            detail["snapshot"].pop("extractedAt")
            detail["snapshot"]["snapshotId"] = manifest["snapshot_id"]
            self.assertEqual(detail["snapshot"]["contentDigest"], manifest["content_digest"])
            self.assertEqual(result["detail"], detail)

    def assert_failed(self, name):
        self.assertEqual(self.pointers, self.meta())
        self.assertEqual(self.conn.execute(
            "SELECT status,verified_at FROM private_snapshots WHERE snapshot_id=?", (name,)
        ).fetchone(), ("failed", None))
        self.assertEqual(node(self.db), [self.original])

    def test_interrupted_partial_upload(self):
        execute = upload.D1Client.execute_batch

        def interrupt(client, batch, **kwargs):
            if batch[0]["sql"].startswith("INSERT INTO private_catalog_v2"):
                execute(client, batch[:2])
                raise RuntimeError("simulated interruption")
            return execute(client, batch, **kwargs)

        with patch.object(upload.D1Client, "execute_batch", interrupt):
            with self.assertRaisesRegex(RuntimeError, "simulated interruption"):
                put(self.second, self.db, "v2")
        self.assertEqual(self.conn.execute(
            "SELECT COUNT(*) FROM private_catalog_v2 WHERE snapshot_id='v2'").fetchone()[0], 2)
        self.assert_failed("v2")

    def test_duplicate_source_period_rejected_before_staging(self):
        with closing(sqlite3.connect(self.second / "choice.sqlite3")) as db:
            db.executescript("""
                ALTER TABLE observations RENAME TO original;
                CREATE TABLE observations AS SELECT * FROM original;
                INSERT INTO observations SELECT * FROM original WHERE series_id='m_known';
            """)
        with self.assertRaisesRegex(RuntimeError, "重复观察期"):
            put(self.second, self.db, "duplicate")
        self.assertEqual(self.conn.execute("SELECT snapshot_id FROM private_snapshots").fetchall(), [("v1",)])
        self.assertEqual(self.pointers, self.meta())
        self.assertEqual(node(self.db), [self.original])

    def test_local_cli_explicit_and_default_rollback(self):
        opts = ["--database-id", "local-only", "--sqlite-out", str(self.db)]
        with redirect_stdout(io.StringIO()):
            self.assertEqual(upload.main([str(self.second), *opts, "--snapshot-id", "v2"]), 0)
            self.assertEqual(upload.main([*opts, "--rollback", "--snapshot-id", "v1"]), 0)
            self.assertEqual(self.meta()["active_snapshot_id"], "v1")
            self.assertEqual(upload.main([*opts, "--rollback"]), 0)
        self.assertEqual(self.meta()["active_snapshot_id"], "v2")
        self.assertEqual(self.meta()["previous_snapshot_id"], "v1")

    def test_readback_rejects_corruption(self):
        verify = upload.verify_staged_snapshot
        faults = {
            "missing": "DELETE FROM private_series_chunks_v2 WHERE snapshot_id=? AND code='q_known'",
            "extra": """INSERT INTO private_series_chunks_v2
                SELECT snapshot_id,code,1,point_count,chunk_digest,points_json FROM private_series_chunks_v2
                WHERE snapshot_id=? AND code='q_known'""",
            "gap": "UPDATE private_series_chunks_v2 SET chunk_idx=1 WHERE snapshot_id=? AND code='q_known'",
            "tamper": """UPDATE private_series_chunks_v2 SET points_json=replace(points_json,'11.0','99.0')
                         WHERE snapshot_id=? AND code='q_known'""",
            "size": "UPDATE private_series_chunks_v2 SET point_count=0 WHERE snapshot_id=? AND code='q_known'",
            "catalog": "UPDATE private_catalog_v2 SET meta_json='{}' WHERE snapshot_id=? AND code='q_known'",
            "type": "UPDATE private_catalog_v2 SET record_type='derived' WHERE snapshot_id=? AND code='q_known'",
            "series": "UPDATE private_catalog_v2 SET series_digest='wrong' WHERE snapshot_id=? AND code='m_known'",
            "overview": "UPDATE private_overview_month_v2 SET items_json='{}' WHERE snapshot_id=?",
            "manifest": "UPDATE private_snapshots SET unique_obs_count=1 WHERE snapshot_id=?",
        }
        for key in ("snapshot_meta", "overview_months", "overview_latest"):
            faults[key] = f"UPDATE private_snapshot_meta_v2 SET value='[]' WHERE snapshot_id=? AND key='{key}'"
        for fault, sql in faults.items():
            with self.subTest(fault=fault):
                def corrupt(client, snapshot_id, expected):
                    self.assertEqual(self.conn.execute(sql, (snapshot_id,)).rowcount, 1)
                    return verify(client, snapshot_id, expected)

                with patch.object(upload, "verify_staged_snapshot", corrupt):
                    diagnostic = "chunk digest" if fault == "tamper" else "verification failed"
                    with self.assertRaisesRegex(RuntimeError, diagnostic):
                        put(self.second, self.db, fault)
                self.assert_failed(fault)

    def test_atomic_switch_failure_and_duplicate_id(self):
        with self.assertRaisesRegex(RuntimeError, "UNIQUE"):
            put(self.second, self.db, "v1")
        self.assertEqual(self.pointers, self.meta())
        self.conn.executescript("""
            CREATE TRIGGER fail_switch BEFORE INSERT ON private_meta
            WHEN NEW.key='active_snapshot_digest' BEGIN SELECT RAISE(ABORT,'activation failure'); END;
        """)
        with self.assertRaisesRegex(RuntimeError, "activation failure"):
            put(self.second, self.db, "v2")
        self.assert_failed("v2")

    def test_changed_target_during_switch_aborts_batch(self):
        verify = upload.verify_staged_snapshot

        def change_after_readback(client, snapshot_id, expected):
            digest = verify(client, snapshot_id, expected)
            self.conn.execute("UPDATE private_snapshots SET content_digest='changed' WHERE snapshot_id=?",
                              (snapshot_id,))
            return digest

        with patch.object(upload, "verify_staged_snapshot", change_after_readback):
            with self.assertRaisesRegex(RuntimeError, "NOT NULL"):
                put(self.second, self.db, "changed")
        self.assert_failed("changed")

    def test_switch_rollback_and_request_pinning(self):
        v2 = put(self.second, self.db, "v2")
        self.assertNotEqual(self.v1["content_digest"], v2["content_digest"])
        self.assertEqual(self.meta(), dict(active_snapshot_id="v2", previous_snapshot_id="v1",
                                           active_snapshot_digest=v2["content_digest"], snapshot_ready="1"))
        self.assertEqual(self.conn.execute(
            "SELECT COUNT(*) FROM private_snapshots WHERE status='verified' AND verified_at IS NOT NULL"
        ).fetchone()[0], 2)
        current, = node(self.db)
        self.check_read(current, self.second, v2)
        upload.rollback_snapshot("local-only", sqlite_out=self.db)
        self.assertEqual(self.meta(), {**self.pointers, "previous_snapshot_id": "v2"})
        self.assertEqual(node(self.db), [self.original])
        pinned, fresh = node(self.db, switch_to="v2")
        self.assertEqual(pinned, self.original)
        self.assertEqual(fresh, current)

    def test_rollback_rechecks_content_even_with_updated_chunk_hash(self):
        put(self.second, self.db, "v2")
        active = self.meta()
        text = self.conn.execute("""SELECT points_json FROM private_series_chunks_v2
                                 WHERE snapshot_id='v1' AND code='m_known'""").fetchone()[0]
        altered = text.replace("12.0", "44.0")
        self.assertNotEqual(text, altered)
        self.conn.execute("""UPDATE private_series_chunks_v2 SET points_json=?,chunk_digest=?
                          WHERE snapshot_id='v1' AND code='m_known'""",
                          (altered, hashlib.sha256(altered.encode()).hexdigest()))
        with self.assertRaisesRegex(RuntimeError, "series digest"):
            upload.rollback_snapshot("local-only", "v1", self.db)
        self.conn.execute("""UPDATE private_catalog_v2 SET series_digest=?
                          WHERE snapshot_id='v1' AND code='m_known'""",
                          (hashlib.sha256(altered.encode()).hexdigest(),))
        with self.assertRaisesRegex(RuntimeError, "overall content digest"):
            upload.rollback_snapshot("local-only", "v1", self.db)
        self.assertEqual(self.meta(), active)

    def test_unready_or_broken_pointer_never_falls_back(self):
        for status in ("failed", "staging", "missing", "empty"):
            with self.subTest(status=status):
                if status == "empty":
                    self.conn.execute("DELETE FROM private_meta")
                elif status == "missing":
                    self.conn.execute("UPDATE private_meta SET value='absent' WHERE key='active_snapshot_id'")
                else:
                    self.conn.execute("UPDATE private_snapshots SET status=?", (status,))
                result, = node(self.db)
                self.assertFalse(result["ready"])
                self.assertEqual(result["status"], 503)
                with self.assertRaises(RuntimeError):
                    upload.rollback_snapshot("local-only", "v1", self.db)

    def test_legacy_database_before_and_after_first_upload(self):
        legacy = self.root / "legacy.sqlite"
        with closing(sqlite3.connect(legacy, isolation_level=None)) as db:
            db.execute("ATTACH DATABASE ? AS source", (str(self.db),))
            for table, cols in (("catalog", "code,record_type,meta_json"),
                                ("series_chunks", "code,chunk_idx,points_json"),
                                ("overview_month", "month,items_json")):
                db.execute(f"""CREATE TABLE private_{table} AS SELECT {cols} FROM source.private_{table}_v2
                            WHERE snapshot_id='v1'""")
            db.execute("CREATE TABLE private_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)")
            db.execute("INSERT INTO private_meta SELECT key,value FROM source.private_snapshot_meta_v2")
            db.execute("INSERT INTO private_meta VALUES('snapshot_ready','1')")
            db.execute("DETACH DATABASE source")
            self.assertEqual(len(list(db.execute("SELECT name FROM sqlite_master WHERE type='table'"))), 4)
            legacy_result, = node(legacy)
            self.assertEqual(legacy_result["detail"]["snapshot"], dict(snapshotId="legacy-v3", contentDigest=None))
            legacy_result["detail"]["snapshot"] = self.original["detail"]["snapshot"]
            self.assertEqual(legacy_result, self.original)
            tables = ["private_catalog", "private_series_chunks", "private_overview_month"]
            before = [list(db.execute("SELECT * FROM " + table)) for table in tables]
            with patch.object(upload, "verify_staged_snapshot", side_effect=RuntimeError("failed")):
                with self.assertRaises(RuntimeError):
                    put(self.second, legacy, "bad")
            self.assertEqual(node(legacy)[0]["detail"]["snapshot"]["snapshotId"], "legacy-v3")
            v2 = put(self.second, legacy, "new")
            self.check_read(node(legacy)[0], self.second, v2)
            self.assertEqual(before, [list(db.execute("SELECT * FROM " + table)) for table in tables])

    def test_chunk_boundaries_and_pagination(self):
        source = make_snapshot(self.root / "many-codes", full=True)
        small = upload.build_snapshot_rows(source, max_chunk_bytes=2500)
        normal = upload.build_snapshot_rows(source, max_chunk_bytes=19400)
        self.assertEqual(small["content_digest"], normal["content_digest"])
        self.assertNotEqual(small["snapshot_id"], normal["snapshot_id"])
        self.assertGreater(small["chunk_count"], normal["chunk_count"])
        self.assertEqual((normal["series_count"], normal["raw_count"], normal["derived_count"]), (118, 94, 24))
        self.assertEqual(normal["unique_obs_count"], 57179 + 14125)
        full = put(source, self.db, None)
        self.assertEqual(full["content_digest"], normal["content_digest"])
        upload.rollback_snapshot("local-only", full["snapshot_id"], self.db)
        requests = [("export", {"codes": [name]}) for name in
                    [*PAIRS, "cn_hs300_ey_gov10_pp"]]
        with Repository(source) as repo:
            for (_, options), (status, csv_text) in zip(requests, node(self.db, requests)):
                self.assertEqual(status, 200)
                local = parse_csv(repo.export_series_csv(**options))[0]
                remote = parse_csv(csv_text)[0]
                self.assertEqual(local["columns"], remote["columns"])
                self.assertEqual(local["columns"][0]["formulaInputs"]["pairing"], "same_obs_date")
                self.assertEqual(local["snapshotDigest"], remote["snapshotDigest"])


class ReconciliationTests(unittest.TestCase):
    def test_aggregate_only_immutable_cli(self):
        root = self.enterContext(sandbox())
        source = fixture(root) / "choice.sqlite3"
        with closing(sqlite3.connect(source)) as db:
            db.execute("UPDATE series SET obs_count=5,valid_count=2 WHERE series_id='m_known'")
            db.execute("""INSERT INTO series(series_id,frequency,obs_count,valid_count,point_in_time_ready)
                        VALUES('SENSITIVE_CODE','SECRET_FREQ',0,0,0)""")
            db.execute("UPDATE observations SET value=87654321 WHERE series_id='d_mid'")
            db.commit()
        before = hashlib.sha256(source.read_bytes()).digest()
        command = [sys.executable, "-B", str(SERVER / "reconcile_catalog_counts.py"), "--db"]
        proc = subprocess.run([*command, str(source)], text=True, capture_output=True, check=True, timeout=20)
        self.assertEqual(proc.stderr, "")
        result = json.loads(proc.stdout)
        self.assertEqual(hashlib.sha256(source.read_bytes()).digest(), before)
        self.assertEqual(list(source.parent.iterdir()), [source])
        for token in ("2025-", "d_mid", "SENSITIVE_CODE", "SECRET_FREQ", "87654321", str(root), "choice.sqlite3"):
            self.assertNotIn(token, proc.stdout)
        self.assertEqual(result["series"]["by_frequency"], {"D": 5, "M": 2, "Q": 3, "W": 0, "other": 1})
        self.assertEqual(result["observations"]["by_frequency"]["other"], 0)
        self.assertEqual(result["series"]["rows"], 11)
        self.assertEqual(result["series"]["distinct_series_id"], 11)
        self.assertEqual(result["observations"]["rows"], 16)
        self.assertEqual(result["observations"]["unique_series_period"], 16)
        self.assertEqual(result["observations"]["unique_series_obs_date"], 15)
        self.assertEqual(result["observations"]["unique_known_series_obs_date"], 12)
        self.assertEqual(result["point_in_time_ready"], {"0": 11, "1": 0, "null": 0, "other": 0})
        self.assertEqual(result["discrepancies"]["catalog_frequency_sum_minus_observed_series"], 1)
        self.assertEqual(result["discrepancies"]["rows_minus_sum_obs_count"], -4)
        self.assertEqual(result["discrepancies"]["rows_minus_sum_valid_count"], -1)
        missing = root / "SENSITIVE_NAME.sqlite"
        failed = subprocess.run([*command, str(missing)], text=True, encoding="utf-8", capture_output=True, timeout=20)
        self.assertNotEqual(failed.returncode, 0)
        self.assertNotIn("SENSITIVE_NAME", failed.stdout + failed.stderr)
        self.assertFalse(missing.exists())


if __name__ == "__main__":
    unittest.main()
