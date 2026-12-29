"""Fault-injection tests over disposable artificial snapshots only."""

import json
import os
import sqlite3
import unittest
from contextlib import closing
from unittest.mock import patch

from synthetic_snapshot import export_files, make_snapshot, sandbox, write_manifest
import snapshot_manager as snapshots
from snapshot_manager import SnapshotError, SnapshotManager, reconcile, verify
from snapshot_checks import FILES, V3


def edit(directory, sql, *, export=True):
    with closing(sqlite3.connect(directory / "choice.sqlite3")) as db:
        db.executescript(sql)
        if export:
            export_files(directory, db)
        else:
            write_manifest(directory, db)


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.root = self.enterContext(sandbox())
        self.config = self.root / "config"
        self.manager = SnapshotManager(self.config, strict=False)
        self.old = make_snapshot(self.root / "first")
        self.new = make_snapshot(self.root / "second")

    def test_full_counts_and_reduced_mode_are_separate(self):
        with self.assertRaises(SnapshotError):
            verify(self.old)
        self.assertEqual(verify(self.old, strict=False)["metric_count"], 24)
        self.manager.stage(self.old)
        with self.assertRaises(SnapshotError):
            SnapshotManager(self.config).active_dir()
        full = make_snapshot(self.root / "full", full=True)
        self.assertEqual(verify(full), V3)

    def test_health_never_opens_snapshot_files(self):
        self.assertFalse(self.manager.ready())
        self.manager.stage(self.old)
        with patch("snapshot_checks.digest", side_effect=AssertionError), \
                patch("snapshot_manager.open_readonly", side_effect=AssertionError):
            self.assertTrue(self.manager.ready())
            self.assertFalse(SnapshotManager(self.config).ready())
            sidecar = self.old / "choice.sqlite3-wal"
            sidecar.touch()
            self.assertFalse(self.manager.ready())
            sidecar.unlink()
            (self.old / "signals.csv").write_bytes(b"")
            self.assertFalse(self.manager.ready())

    def test_all_five_digests_and_sidecars(self):
        for filename in FILES:
            with self.subTest(filename=filename):
                path = self.old / filename
                data = path.read_bytes()
                path.write_bytes(data + b"x")
                with self.assertRaisesRegex(SnapshotError, "摘要"):
                    verify(self.old, strict=False)
                path.write_bytes(data)
        for suffix in ("-wal", "-shm", "-journal"):
            with self.subTest(suffix=suffix):
                sidecar = self.old / ("choice.sqlite3" + suffix)
                sidecar.touch()
                with self.assertRaisesRegex(SnapshotError, "侧车"):
                    verify(self.old, strict=False)
                sidecar.unlink()

    def test_csv_records_compared_after_manifest_rewritten(self):
        for filename in FILES[1:]:
            with self.subTest(filename=filename):
                path = self.old / filename
                data = path.read_bytes()
                path.write_bytes(data + b"tampered\r\n")
                edit(self.old, "", export=False)
                with self.assertRaisesRegex(SnapshotError, "CSV"):
                    verify(self.old, strict=False)
                path.write_bytes(data)

    def test_recomputed_metrics_with_consistent_csv_and_digests(self):
        for statement in ("UPDATE calculations SET value=value+1 WHERE metric='us_m2_yoy'",
                          "DELETE FROM calculations WHERE metric='cn_core_cpi_yoy'",
                          "UPDATE observations SET value=value+1 WHERE series_id='us_wage_sa'"):
            with self.subTest(sql=statement):
                candidate = make_snapshot(self.root / str(len(statement)))
                edit(candidate, statement)
                with self.assertRaises(SnapshotError):
                    verify(candidate, strict=False)

    def test_foreign_keys_and_catalog_coverage(self):
        edit(self.old, "INSERT INTO additions VALUES('missing',4)")
        with self.assertRaisesRegex(SnapshotError, "外键"):
            verify(self.old, strict=False)
        edit(self.new, "UPDATE series SET valid_count=0 WHERE series_id='us_claims'")
        with self.assertRaisesRegex(SnapshotError, "覆盖"):
            verify(self.new, strict=False)

    def test_disallow_project_and_hardlinks(self):
        with self.assertRaises(ValueError):
            SnapshotManager(self.root / "site" / "out")
        with self.assertRaises(SnapshotError):
            self.manager.stage(self.root / "site" / "public")
        os.link(self.old / "choice.sqlite3", self.root / "duplicate")
        with self.assertRaises(SnapshotError):
            self.manager.stage(self.old)
        self.assertIsNone(self.manager.active_dir())

    def test_reconcile_scopes_and_supplemental_records(self):
        edit(self.new, """
          UPDATE observations SET value=value+7 WHERE series_id='us_claims' AND obs_date='2000-01-14';
          UPDATE observations SET obs_date='2000-02-05',period='2000-02-05'
            WHERE series_id='us_claims' AND obs_date='2000-02-04';
          UPDATE series SET unit='different' WHERE series_id='cn_gdp_yoy';
        """)
        expected = dict(added=1, unchanged=1096, changed=5, old_only=1, conflicts=5)
        self.assertEqual(reconcile(self.old, self.new), expected)
        notes = self.root / "user"
        notes.mkdir()
        supplemental = notes / "observations.csv"
        content = ("series_id,obs_date,value\n"
                   "cn_m1_yoy,2001-04-01,997733\n"
                   "user_only,2001-05-01,997733\n")
        supplemental.write_text(content, encoding="utf-8")
        result = self.manager.stage(self.new, old_dir=self.old, user_dir=notes)
        self.assertEqual(result["reconcile"], dict(added=1, unchanged=1095, changed=6, old_only=2, conflicts=6))
        for marker in ("997733", "cn_m1", "user_only", str(self.old)):
            self.assertNotIn(marker, json.dumps(result))
        self.assertEqual(supplemental.read_text(encoding="utf-8"), content)
        self.assertTrue(result["rollback_ready"])
        self.manager.rollback()
        self.assertEqual(self.manager.active_dir(), self.old)

    def test_independent_legacy_database_never_activated(self):
        legacy = self.root / "legacy"
        legacy.mkdir()
        with closing(sqlite3.connect(legacy / "choice.sqlite3")) as db:
            db.executescript("""
                CREATE TABLE series(series_id);
                CREATE TABLE observations(series_id,obs_date,value);
                INSERT INTO series VALUES ('old');
                INSERT INTO observations VALUES('old','2000-03-20',33);
            """)
        result = self.manager.stage(self.new, old_dir=legacy)
        self.assertEqual(result["reconcile"]["old_only"], 1)
        self.assertFalse(result["rollback_ready"])
        with self.assertRaises(SnapshotError):
            self.manager.rollback()
        self.assertEqual(self.manager.active_dir(), self.new)
        self.assertTrue((legacy / "choice.sqlite3").exists())

    def test_additional_sqlite_observations_cannot_overwrite_the_snapshot(self):
        user = self.root / "writes"
        user.mkdir()
        with closing(sqlite3.connect(user / "choice.sqlite3")) as db:
            db.executescript("""
                CREATE TABLE observations(series_id, obs_date, value);
                INSERT INTO observations VALUES('cn_m1_yoy', '2001-04-01', 5);
                INSERT INTO observations VALUES('user_only', '2001-04-01', 10);
            """)
        before = (user / "choice.sqlite3").read_bytes()
        result = self.manager.stage(self.new, user_dir=user)
        self.assertEqual(result["reconcile"], dict(added=1101, unchanged=0, changed=1, old_only=1, conflicts=1))
        self.assertEqual(before, (user / "choice.sqlite3").read_bytes())
        with closing(snapshots.open_readonly(self.manager.active_dir())) as db:
            self.assertEqual(db.execute("SELECT value FROM watch_latest WHERE code='cn_m1_yoy'").fetchone(), (0,))

    def test_concurrent_notes_candidate_and_original_mutation(self):
        notes = self.root / "notes"
        notes.mkdir()
        note = notes / "memo.txt"
        note.write_text("test", encoding="utf-8")
        self.manager.stage(self.old, user_dir=notes)
        before = self.manager.pointer.read_bytes()
        publish = snapshots.atomic_json
        for path in (note, self.old / "choice.sqlite3", self.new / "signals.csv"):
            with self.subTest(file=path.name):
                content = path.read_bytes()

                def mutate(*args, **kwargs):
                    path.write_bytes(content + b"changed")
                    publish(*args, **kwargs)

                with patch.object(snapshots, "atomic_json", mutate):
                    with self.assertRaisesRegex(SnapshotError, "重新对账"):
                        self.manager.stage(self.new)
                self.assertEqual(self.manager.pointer.read_bytes(), before)
                path.write_bytes(content)
                self.assertEqual(self.manager.active_dir(), self.old)

    def test_failed_replace_and_competing_writer_leave_pointer_intact(self):
        self.manager.stage(self.old)
        before = self.manager.pointer.read_bytes()
        with snapshots._writer(self.config):
            with self.assertRaises(SnapshotError):
                self.manager.stage(self.new)
        with patch("paths.os.replace", side_effect=OSError("sensitive detail")):
            with self.assertRaises(SnapshotError) as caught:
                self.manager.stage(self.new)
        self.assertNotIn("sensitive", str(caught.exception))
        self.assertEqual(self.manager.pointer.read_bytes(), before)
        self.assertEqual(self.manager.active_dir(), self.old)
        self.assertTrue((self.new / "choice.sqlite3").is_file())

    def test_rollback_rechecks_the_previous_digest_and_allows_damaged_current(self):
        self.manager.stage(self.old)
        self.manager.stage(self.new)
        before = self.manager.pointer.read_bytes()
        data = (self.old / "manifest.json").read_bytes()
        (self.old / "manifest.json").write_bytes(data + b" ")
        with self.assertRaises(SnapshotError):
            self.manager.rollback()
        self.assertEqual(self.manager.pointer.read_bytes(), before)
        (self.old / "manifest.json").write_bytes(data)
        (self.new / "choice.sqlite3").write_bytes(b"invalid")
        with self.assertRaises(SnapshotError):
            self.manager.active_dir()
        recovery = self.manager.rollback()
        self.assertFalse(recovery["rollback_ready"])
        self.assertIsNone(recovery["reconcile"])
        self.assertEqual(self.manager.active_dir(), self.old)

    def test_rollback_can_restore_either_verified_directory(self):
        self.manager.stage(self.old)
        self.manager.stage(self.new)
        self.manager.rollback()
        self.assertEqual(self.manager.active_dir(), self.old)
        self.manager.rollback()
        self.assertEqual(self.manager.active_dir(), self.new)
        self.assertEqual(verify(self.old, strict=False), verify(self.new, strict=False))
