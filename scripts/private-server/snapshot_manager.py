"""Offline, read-only reconciliation and publication of closed V3 directories."""

import csv
import json
import math
import os
import sqlite3
import stat
from contextlib import closing, contextmanager
from functools import wraps
from pathlib import Path

from paths import atomic_json, private_dir, standalone
from repository import open_readonly
from snapshot_checks import FILES, V3, SnapshotError, digest, fingerprints, inspect_snapshot, require


def _safe(operation):
    @wraps(operation)
    def checked(*args, **kwargs):
        try:
            return operation(*args, **kwargs)
        except SnapshotError:
            raise
        except (OSError, ValueError, TypeError, LookupError, ArithmeticError, RuntimeError,
                sqlite3.Error, csv.Error):
            raise SnapshotError("快照校验或切换失败，请核对完整性后重新对账") from None
    return checked


@_safe
def verify(directory: Path, *, strict=True):
    root = private_dir(directory)
    hashes = fingerprints(root)
    report = inspect_snapshot(root, hashes, strict)
    require(hashes == fingerprints(root), "验证期间内容已变，请重新对账")
    return report


def _tree(root):
    """Inventory additional writes, including arbitrary nested notes, without following links."""
    if root is None:
        return None
    require(root.is_dir(), "写入目录不存在")
    result = {}
    for entry in root.iterdir():
        require(entry.suffix.lower() != ".zip", "请将压缩包与写入目录分开")
        info = entry.lstat()
        require(not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT,
                "写入目录包含链接")
        if stat.S_ISDIR(info.st_mode):
            result[entry.name] = _tree(entry)
        else:
            result[entry.name] = digest(entry)
    return result


# Compare definition and version fields common to both schemas. User-only rows
# may have no catalog information, so an absent field makes no positive claim.
_SCOPE = ("period", "frequency", "choice_id", "unit", "provider", "publisher", "definition",
          "version", "vintage", "revision", "publish_date", "flags")


def _collect(index, rows, catalog):
    for raw in rows:
        row = dict(raw)
        key = row["series_id"], row["obs_date"]
        require(all(isinstance(k, str) and k.strip() for k in key), "写入记录缺少主键")
        value = None if row["value"] in (None, "") else float(row["value"])
        require(value is None or math.isfinite(value), "写入值无效")
        metadata = catalog.get(key[0], {})
        scope = {k: row[k] if k in row else metadata[k] for k in _SCOPE if k in row or k in metadata}
        index.setdefault(key, []).append((value, scope))


def _read_db(index, directory, *, supplemental=False):
    with closing(open_readonly(directory)) as db:
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)] and
                db.execute("PRAGMA foreign_key_check").fetchone() is None, "对账库完整性校验失败")
        db.row_factory = sqlite3.Row
        catalog = {}
        if not supplemental or db.execute("SELECT 1 FROM sqlite_schema WHERE name='series'").fetchone():
            catalog = {row["series_id"]: dict(row) for row in db.execute("SELECT * FROM series")}
        _collect(index, db.execute("SELECT * FROM observations"), catalog)


@_safe
def reconcile(old_dir: Path | None, candidate: Path, user_dir: Path | None = None):
    """One count per observation key, never a sum of snapshots.

    Conflicts overlap changed: a different value, scope/version or disagreeing
    supplemental write needs review. No observation or identifying key is returned.
    """
    old, new = {}, {}
    if old_dir is not None:
        _read_db(old, private_dir(old_dir))
    if user_dir is not None:
        root = private_dir(user_dir)
        if (root / "choice.sqlite3").exists():
            _read_db(old, root, supplemental=True)
        csv_path = root / "observations.csv"
        if csv_path.exists():
            require(standalone(csv_path), "写入记录文件无效")
            with csv_path.open(encoding="utf-8-sig", newline="") as stream:
                rows = csv.DictReader(stream, strict=True)
                require({"series_id", "obs_date", "value"} <= set(rows.fieldnames or []),
                        "写入记录缺少必要字段")
                _collect(old, rows, {})
    _read_db(new, private_dir(candidate))
    result = dict(added=0, unchanged=0, changed=0, old_only=0, conflicts=0)
    for key in old.keys() | new.keys():
        before, after = old.get(key, ()), new.get(key, ())
        records = [*before, *after]
        changed = len({value for value, _ in records}) > 1
        definitions = {}
        conflict = changed
        for _, scope in records:
            for field, value in scope.items():
                if definitions.setdefault(field, value) != value:
                    conflict = True
        result["conflicts"] += int(conflict)
        if not before:
            result["added"] += 1
        elif not after:
            result["old_only"] += 1
        else:
            result["changed" if conflict else "unchanged"] += 1
    return result


@contextmanager
def _writer(directory):
    """A non-blocking OS lock prevents two managers from winning the same CAS."""
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    lock = directory / "switch.lock"
    require(not os.path.lexists(lock) or standalone(lock), "锁文件无效")
    with lock.open("a+b") as stream:
        try:
            if os.name == "nt":
                import msvcrt
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise SnapshotError("其他切换正在进行，请稍后重新对账") from None
        yield  # closing the descriptor releases the lock, even after process failure


class SnapshotManager:
    def __init__(self, config_dir: Path, *, strict=True):
        self.config_dir = private_dir(config_dir)
        self.pointer = self.config_dir / "state.json"
        self.strict = strict

    def _state(self):
        if not os.path.lexists(self.pointer):
            return {}, None
        require(standalone(self.pointer), "状态文件无效")
        raw = self.pointer.read_bytes()
        state = json.loads(raw)
        require(isinstance(state, dict) and state.get("active_dir") and
                isinstance(state.get("active_hashes"), dict), "状态文件无效")
        require(not self.strict or state.get("counts") == V3, "未通过 V3 计数核验")
        return state, raw

    @_safe
    def active_dir(self) -> Path | None:
        state, _ = self._state()
        if not state:
            return None
        root = private_dir(state["active_dir"])
        require(fingerprints(root) == state["active_hashes"], "已激活快照内容已变，暂停读取")
        return root

    def ready(self) -> bool:
        """Unauthenticated health probe. Never open an observation file here."""
        try:
            state, _ = self._state()
            if not state:
                return False
            root = private_dir(state["active_dir"])
            return (not any(os.path.lexists(root / ("choice.sqlite3" + suffix))
                            for suffix in ("-wal", "-shm", "-journal")) and
                    all(standalone(root / name) and name in state["active_hashes"] and
                        (root / name).stat().st_size == state["sizes"][name]
                        for name in (*FILES, "manifest.json")))
        except (OSError, ValueError, TypeError, LookupError, RuntimeError):
            return False

    @_safe
    def stage(self, candidate: Path, *, old_dir: Path | None = None, user_dir: Path | None = None):
        with _writer(self.config_dir):
            state, raw = self._state()
            require(not (state and old_dir is not None), "已有激活快照，不能另指定旧库")
            old = self.active_dir() if state else (private_dir(old_dir) if old_dir is not None else None)
            return self._switch(state, raw, old, private_dir(candidate), user_dir, rollback=False)

    @_safe
    def rollback(self):
        with _writer(self.config_dir):
            state, raw = self._state()
            require(state.get("previous_dir"), "无已验证的回退版本")
            # Never read a damaged active database just to perform recovery.
            try:
                old = self.active_dir()
            except SnapshotError:
                old = None
            target = private_dir(state["previous_dir"])
            return self._switch(state, raw, old, target, None, rollback=True)

    def _switch(self, state, raw, old, target, user_dir, *, rollback):
        if user_dir is None:
            user_dir = state.get("user_dir")
        notes = private_dir(user_dir) if user_dir is not None else None
        roots = [p for p in (old, target, notes) if p is not None]
        require(all(not self.config_dir.is_relative_to(p) for p in roots) and
                all(not a.is_relative_to(b) for i, a in enumerate(roots)
                    for j, b in enumerate(roots) if i != j), "配置、快照与写入目录需分开")
        extra = _tree(notes)
        original = _tree(old)
        hashes = fingerprints(target)
        if rollback:
            require(hashes == state.get("previous_hashes"), "回退版本与留存摘要不符")
        counts = inspect_snapshot(target, hashes, self.strict)
        previous_hashes = state.get("active_hashes") if old else None
        if old and state:
            require(previous_hashes == fingerprints(old), "旧库内容已变，请重新对账")
        elif old:
            # An independent pre-V3 database can serve as a comparison source
            # without becoming an unverified, incompatible rollback target.
            if all((old / f).is_file() for f in (*FILES, "manifest.json")):
                old_hashes = fingerprints(old)
                info = json.loads((old / "manifest.json").read_text(encoding="utf-8-sig"))
                if not self.strict or info.get("series_count") == V3["series_count"]:
                    inspect_snapshot(old, old_hashes, self.strict)
                    previous_hashes = old_hashes
        report = reconcile(old, target, notes) if old or not rollback else None
        updated = dict(active_dir=str(target), active_hashes=hashes, counts=counts,
                       sizes={name: (target / name).stat().st_size for name in hashes},
                       previous_dir=str(old) if previous_hashes else None, previous_hashes=previous_hashes,
                       user_dir=str(notes) if notes else None, reconcile=report)

        def recheck():
            try:
                valid = (_tree(notes) == extra and _tree(old) == original and
                         fingerprints(target) == hashes and self._state()[1] == raw)
            except (OSError, ValueError, SnapshotError):
                valid = False
            require(valid, "检测到并发写入，请重新对账")

        atomic_json(self.pointer, updated, before_replace=recheck)
        return dict(counts, reconcile=report, rollback_ready=previous_hashes is not None)
