"""Print only V3 aggregate counts from a standalone, immutable local SQLite file."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys


class AggregateParser(argparse.ArgumentParser):
    def error(self, message):
        # argparse normally echoes unexpected arguments, which could contain a path.
        self.exit(2, "请使用 --db 指定单个本地 SQLite 快照。\n")


def reconcile(path: Path) -> dict:
    uri = path.resolve(strict=True).as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA temp_store=MEMORY")

        def by_frequency(source):
            counts = dict.fromkeys(("D", "W", "M", "Q", "other"), 0)
            counts.update(db.execute(f"""
                SELECT CASE WHEN frequency IN ('D','W','M','Q') THEN frequency ELSE 'other' END AS freq,
                       COUNT(DISTINCT series_id) FROM {source} GROUP BY freq
            """))
            return counts

        catalog_freq = by_frequency("series")
        observation_freq = by_frequency("observations LEFT JOIN series USING(series_id)")
        rows, series, obs, valid = db.execute("""
            SELECT COUNT(*), COUNT(DISTINCT series_id), COALESCE(SUM(obs_count),0),
                   COALESCE(SUM(valid_count),0) FROM series
        """).fetchone()
        total, observed, missing, orphan_rows = db.execute("""
            SELECT COUNT(*), COUNT(DISTINCT series_id),
                   COUNT(CASE WHEN obs_date IS NULL OR obs_date='' THEN 1 END),
                   COUNT(CASE WHEN NOT EXISTS (
                       SELECT 1 FROM series s WHERE s.series_id=o.series_id
                   ) THEN 1 END)
            FROM observations o
        """).fetchone()
        periods, dates, known_dates = db.execute("""
            SELECT (SELECT COUNT(*) FROM (SELECT 1 FROM observations GROUP BY series_id,period)),
                   (SELECT COUNT(*) FROM (SELECT 1 FROM observations GROUP BY series_id,obs_date)),
                   (SELECT COUNT(*) FROM (SELECT 1 FROM observations
                        WHERE obs_date IS NOT NULL AND obs_date<>'' GROUP BY series_id,obs_date))
        """).fetchone()
        # Only emit fixed categories, even for unexpected flags or frequencies.
        flags = dict.fromkeys(("0", "1", "null", "other"), 0)
        if "point_in_time_ready" in {r[1] for r in db.execute("PRAGMA table_info(series)")}:
            flags.update(db.execute("""
                SELECT CASE point_in_time_ready WHEN 0 THEN '0' WHEN 1 THEN '1'
                         ELSE CASE WHEN point_in_time_ready IS NULL THEN 'null' ELSE 'other' END END AS flag,
                       COUNT(*) FROM series GROUP BY flag
            """))
        else:
            flags = {"unavailable": rows}
        return {
            "series": {"rows": rows, "distinct_series_id": series, "by_frequency": catalog_freq,
                       "frequency_sum": sum(catalog_freq.values()),
                       "sum_obs_count": obs, "sum_valid_count": valid},
            "observations": {"rows": total, "distinct_series_id": observed, "by_frequency": observation_freq,
                             "frequency_sum": sum(observation_freq.values()),
                             "unique_series_period": periods, "unique_series_obs_date": dates,
                             "unique_known_series_obs_date": known_dates, "missing_obs_date_rows": missing},
            "discrepancies": {
                "catalog_frequency_sum_minus_distinct": sum(catalog_freq.values()) - series,
                "catalog_frequency_sum_minus_rows": sum(catalog_freq.values()) - rows,
                "catalog_frequency_sum_minus_observed_series": sum(catalog_freq.values()) - observed,
                "observation_frequency_sum_minus_distinct": sum(observation_freq.values()) - observed,
                "catalog_minus_observed_by_frequency": {k: n - observation_freq[k] for k, n in catalog_freq.items()},
                "orphan_observation_rows": orphan_rows,
                "rows_minus_unique_periods": total - periods, "rows_minus_unique_dates": total - dates,
                "rows_minus_sum_obs_count": total - obs, "rows_minus_sum_valid_count": total - valid,
            },
            "point_in_time_ready": flags,
        }


def main(argv=None):
    parser = AggregateParser(description=__doc__)
    parser.add_argument("--db", required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        result = reconcile(args.db)
    except (OSError, sqlite3.Error, ValueError, RuntimeError):
        print("无法读取独立的 V3 快照或统计所需字段。", file=sys.stderr)
        return 1
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
