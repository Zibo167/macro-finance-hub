"""V3 file/SQLite checks adapted from macro-private-v3/verify_private.py.

The offline tools are not a runtime dependency. Only the two row counts and the
raw series count can vary for reduced fixtures. All 24 formulas and 16 overview
entries must still pass.
"""

import csv
import hashlib
import hmac
import json
import math
import os
from contextlib import closing
from decimal import Decimal, InvalidOperation

from metrics_check import verify_metrics
from paths import standalone
from repository import open_readonly

FILES = ("choice.sqlite3", "catalog.csv", "observations.csv", "signals.csv", "overview.csv")
V3 = dict(series_count=94, row_count=57179, metric_count=24, signal_count=14125, overview_count=16)


class SnapshotError(RuntimeError):
    """Safe to present to the local operator. Never include SQL, filenames or cell values."""


def require(condition, message):
    if not condition:
        raise SnapshotError(message)


def digest(path):
    require(standalone(path), "缺少文件或文件类型不安全")
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def fingerprints(root):
    for suffix in ("-wal", "-shm", "-journal"):
        require(not os.path.lexists(root / ("choice.sqlite3" + suffix)), "请先关闭写入并移除侧车依赖")
    return {name: digest(root / name) for name in (*FILES, "manifest.json")}


def _matches(field, value):
    if value is None:
        return field == ""
    if isinstance(value, str):
        return field == value
    if isinstance(value, int):
        try:
            number = Decimal(field)
            return number.is_finite() and number == value
        except InvalidOperation:
            return False
    if isinstance(value, float):
        return math.isfinite(value) and float(field) == value
    return False


def _compare_csv(db, path, sql, required, expected_rows):
    cursor = db.execute(sql)
    columns = [item[0] for item in cursor.description]
    require(set(required.split()).issubset(columns) and len(columns) == len(set(columns)), "快照字段不完整")
    with path.open("r", newline="", encoding="utf-8-sig") as source:
        reader = csv.reader(source, strict=True)
        require(next(reader, None) == columns, "CSV 表头不匹配")
        count = 0
        for count, record in enumerate(cursor, 1):
            fields = next(reader, None)
            require(fields is not None and len(fields) == len(columns) and
                    all(_matches(f, v) for f, v in zip(fields, record)), "CSV 与只读库不一致")
        require(next(reader, None) is None and count == expected_rows, "CSV 行数不匹配")


def _coverage(db, rows):
    for query in (
        """SELECT 1 FROM series GROUP BY series_id
           HAVING series_id IS NULL OR trim(series_id)='' OR count(*)>1 LIMIT 1""",
        """SELECT 1 FROM observations GROUP BY series_id, obs_date
           HAVING obs_date IS NULL OR trim(obs_date)='' OR count(*)>1 LIMIT 1""",
        "SELECT 1 FROM series JOIN signals ON series_id=metric LIMIT 1",
        "SELECT 1 FROM additions GROUP BY series_id HAVING count(*)>1 LIMIT 1",
    ):
        require(db.execute(query).fetchone() is None, "无效或重复的快照键")
    total = 0
    for declared, valid, actual, present in db.execute("""
        SELECT s.obs_count, s.valid_count, count(o.obs_date), count(o.value)
        FROM series s LEFT JOIN observations o ON o.series_id = s.series_id
        GROUP BY s.series_id
    """):
        require(actual == declared and present == valid and 0 < present <= actual, "序列覆盖或有效行数不符")
        total += actual
    require(total == rows, "观测未映射到指标")
    # Prove that the additional read paths used by the service exist.
    db.execute("SELECT a.batch FROM additions a JOIN series s USING(series_id) LIMIT 1").fetchall()
    require(db.execute("SELECT count(DISTINCT code),count(DISTINCT position) FROM watch_latest")
            .fetchone() == (16, 16), "概览键重复")
    require(db.execute("""
        SELECT count(*),count(DISTINCT w.code),count(t.period)
        FROM watchlist w LEFT JOIN watch_latest l USING(code)
        LEFT JOIN watch_history t ON t.code=w.code AND t.period=l.period AND t.value IS l.value
    """).fetchone() == (16, 16, 16), "概览与历史不一致")


def inspect_snapshot(root, hashes, strict):
    info = json.loads((root / "manifest.json").read_text(encoding="utf-8-sig"))
    require(isinstance(info, dict) and isinstance(info.get("files"), dict), "清单结构不正确")
    for name in FILES:
        expected = info["files"].get(name)
        require(isinstance(expected, str) and expected.isascii() and
                hmac.compare_digest(hashes[name], expected), "文件摘要不匹配")
    for key in ("series_count", "row_count"):
        require(type(info.get(key)) is int and info[key] > 0, "清单计数无效")

    with closing(open_readonly(root)) as db:
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "SQLite 完整性校验失败")
        require(db.execute("PRAGMA foreign_key_check").fetchone() is None, "外键校验失败")
        _compare_csv(db, root / "catalog.csv", "SELECT * FROM series ORDER BY series_id",
                     "series_id choice_id name frequency unit obs_count valid_count first_period last_period "
                     "publisher provider notes gap_slots", info["series_count"])
        _compare_csv(db, root / "observations.csv", "SELECT * FROM observations ORDER BY series_id,obs_date",
                     "series_id obs_date period value publish_date flags", info["row_count"])
        _coverage(db, info["row_count"])
        metrics, signals = verify_metrics(db)
        _compare_csv(db, root / "signals.csv", "SELECT * FROM signals ORDER BY metric,period",
                     "metric period value unit", signals)
        _compare_csv(db, root / "overview.csv", "SELECT * FROM watch_latest ORDER BY position",
                     "position market label code period value previous_calendar_month display_unit", 16)
        counts = dict(series_count=info["series_count"], row_count=info["row_count"],
                      metric_count=metrics, signal_count=signals, overview_count=16)
        require(not strict or counts == V3, "不符合当前 V3 全量计数")
        return counts
