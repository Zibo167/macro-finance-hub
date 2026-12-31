"""One-time / incremental uploader: verified local Choice V3 SQLite -> private Cloudflare D1.

Runs strictly locally on the owner's machine using the authenticated `cf` CLI.
Never logs or persists plaintext passwords/activation codes to disk.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path
import secrets
import shutil
import sqlite3
import string
import subprocess
import sys
import time

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts" / "private-server"))

from repository import Repository, canonical, compact_point, content_digest, sha256  # noqa: E402

PBKDF2_ITERATIONS = 100_000
ACTIVATION_WINDOW_SEC = 24 * 60 * 60
SCHEMA_PATH = SCRIPT_DIR / "d1-schema.sql"


COUNTS = ("series_count", "raw_count", "derived_count", "chunk_count",
          "unique_obs_count", "overview_month_count")
MANIFEST = ("snapshot_id", *COUNTS, "content_digest", "created_at")
TABLES = {
    "catalog": ("private_catalog_v2", "code,record_type,meta_json,obs_count,series_digest", "code"),
    "overview_months": ("private_overview_month_v2", "month,items_json", "month"),
    "chunks": ("private_series_chunks_v2", "code,chunk_idx,point_count,chunk_digest,points_json", "code,chunk_idx"),
    "meta": ("private_snapshot_meta_v2", "key,value", "key"),
}


def _chunks(points, max_bytes):
    buf, size = [], 2
    for point in points:
        encoded = canonical(point)
        n = len(encoded.encode("utf-8"))
        if buf and size + n + 1 > max_bytes:
            yield len(buf), "[" + ",".join(buf) + "]"
            buf, size = [], 2
        size += n + bool(buf)
        buf.append(encoded)
    # An empty series still has one verifiable chunk.
    yield len(buf), "[" + ",".join(buf) + "]"


def chunk_points(points: list[dict], max_chunk_bytes: int) -> list[str]:
    return [text for _, text in _chunks(map(compact_point, points), max_chunk_bytes)]


def _snapshot_meta(manifest):
    return canonical({**{k: manifest[k] for k in MANIFEST}, "point_in_time_ready": 0})


def build_snapshot_rows(snapshot_dir: Path, max_chunk_bytes: int, snapshot_id=None) -> dict:
    chunks = []

    def pack(code, points):
        for idx, (count, text) in enumerate(_chunks(points, max_chunk_bytes)):
            chunks.append((code, idx, count, sha256(text), text))

    with Repository(snapshot_dir) as repo:
        rows = repo.snapshot_content(pack)
    catalog = rows["catalog"]
    if len({r[0] for r in catalog}) != len(catalog):
        raise RuntimeError("duplicate catalog code")
    created_at = int(time.time())
    if snapshot_id is None:
        snapshot_id = f"snap-{created_at}-{rows['content_digest'][:12]}-{secrets.token_hex(3)}"
    if not isinstance(snapshot_id, str) or not snapshot_id.strip():
        raise ValueError("invalid snapshot_id")
    rows.update(snapshot_id=snapshot_id, created_at=created_at,
                series_count=len(catalog), raw_count=sum(r[1] == "raw" for r in catalog),
                derived_count=sum(r[1] == "derived" for r in catalog),
                unique_obs_count=sum(r[3] for r in catalog), chunk_count=len(chunks),
                overview_month_count=len(rows["overview_months"]), chunks=chunks)
    rows["meta"].append(("snapshot_meta", _snapshot_meta(rows)))
    return rows


def resolve_cf_command() -> tuple[list[str], int]:
    """Return (cmd_prefix, safe_body_limit_bytes).

    Prefer invoking Node directly on `cf/bin/cf` on Windows to bypass cmd.exe's 8 KB arg limit
    (CreateProcessW allows 32 KB), falling back to standard `cf` with 5 KB batches.
    """
    node_bin = shutil.which("node")
    cf_bin = shutil.which("cf")
    if node_bin and cf_bin:
        cf_parent = Path(cf_bin).resolve().parent
        direct_script = cf_parent / "node_modules" / "cf" / "bin" / "cf"
        if direct_script.is_file():
            return [node_bin, str(direct_script)], 22_000
    if cf_bin:
        return [cf_bin], 5_000
    raise RuntimeError("未找到 Cloudflare `cf` CLI，请确认 `cf` 已安装并在 PATH 中。")


class D1Client:
    def __init__(self, database_id: str, sqlite_out: Path | None = None):
        self.database_id = database_id
        self.sqlite_out = sqlite_out
        if sqlite_out is not None:
            self.cmd_prefix = []
            self.max_body_bytes = 22_000
            self._conn = sqlite3.connect(str(sqlite_out), isolation_level=None)
        else:
            self.cmd_prefix, self.max_body_bytes = resolve_cf_command()
            self._conn = None

    def close(self):
        if self._conn is not None:
            self._conn.close()

    def execute_batch(self, statements: list[dict], retries: int = 3) -> list[dict]:
        if self._conn is not None:
            results = []
            with self._conn:
                self._conn.execute("BEGIN")
                for stmt in statements:
                    cur = self._conn.execute(stmt["sql"], stmt.get("params", []))
                    rows = []
                    if cur.description:
                        cols = [c[0] for c in cur.description]
                        rows = [dict(zip(cols, r)) for r in cur]
                    results.append({"results": rows, "success": True})
            return results

        payload = (
            json.dumps(statements[0], ensure_ascii=False, separators=(",", ":"))
            if len(statements) == 1
            else json.dumps({"batch": statements}, ensure_ascii=False, separators=(",", ":"))
        )
        cmd = [*self.cmd_prefix, "d1", "query", self.database_id, "--body", payload]
        last_err = ""
        for attempt in range(1, retries + 1):
            proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=45)
            if proc.returncode == 0:
                try:
                    data = json.loads(proc.stdout)
                    if (isinstance(data, list) and len(data) == len(statements)
                            and all(item.get("success") is True for item in data)):
                        return data
                    last_err = "incomplete or unsuccessful batch response"
                except json.JSONDecodeError as exc:
                    last_err = f"JSON decode error: {exc}"
            else:
                last_err = (proc.stderr or proc.stdout or f"exit {proc.returncode}")[:300]
            if attempt < retries:
                time.sleep(0.8 * attempt)
        raise RuntimeError(f"Cloudflare D1 写入失败：{last_err}")

    def query_one(self, sql: str, params: list | None = None) -> dict | None:
        res = self.execute_batch([{"sql": sql, "params": params or []}])
        rows = res[0].get("results", []) if res else []
        return rows[0] if rows else None


def pack_batches(statements: list[dict], max_body_bytes: int, max_stmts: int = 25) -> list[list[dict]]:
    batches: list[list[dict]] = []
    cur: list[dict] = []
    cur_bytes = 16
    for stmt in statements:
        s_bytes = len(json.dumps(stmt, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) + 2
        if cur and (cur_bytes + s_bytes > max_body_bytes or len(cur) >= max_stmts):
            batches.append(cur)
            cur = [stmt]
            cur_bytes = 16 + s_bytes
        else:
            cur.append(stmt)
            cur_bytes += s_bytes
    if cur:
        batches.append(cur)
    return batches


def apply_schema(client: D1Client) -> None:
    lines = [
        line
        for line in SCHEMA_PATH.read_text(encoding="utf-8").splitlines()
        if not line.lstrip().startswith("--")
    ]
    raw_sql = " ".join(lines)
    stmts = [{"sql": s.strip()} for s in raw_sql.split(";") if s.strip()]
    for batch in pack_batches(stmts, client.max_body_bytes, max_stmts=8):
        client.execute_batch(batch)


def generate_one_time_credentials() -> tuple[str, str]:
    alphabet_pw = string.ascii_letters + string.digits
    raw_pw = "".join(secrets.choice(alphabet_pw) for _ in range(20))
    initial_pw = f"{raw_pw[:5]}-{raw_pw[5:10]}-{raw_pw[10:15]}-{raw_pw[15:]}"
    code_alphabet = string.ascii_letters + string.digits + "_-"
    activation_code = "".join(secrets.choice(code_alphabet) for _ in range(32))
    return initial_pw, activation_code


def arm_cloud_activation(client: D1Client, host: str) -> tuple[bool, tuple[str, str] | None]:
    row = client.query_one("SELECT COUNT(*) AS c FROM private_auth WHERE id = 1")
    if row and int(row.get("c", 0)) > 0:
        return False, None
    initial_pw, activation_code = generate_one_time_credentials()
    salt = secrets.token_bytes(16)
    derived = hashlib.pbkdf2_hmac(
        "sha256",
        f"{initial_pw}\0{activation_code}".encode("utf-8"),
        salt,
        PBKDF2_ITERATIONS,
        dklen=32,
    )
    now_sec = int(time.time())
    client.execute_batch(
        [
            {
                "sql": (
                    "INSERT OR REPLACE INTO private_activation "
                    "(id, host, started, expires, consumed, kdf, iterations, salt_hex, hash_hex) "
                    "VALUES (1, ?, ?, ?, NULL, 'pbkdf2-sha256', ?, ?, ?)"
                ),
                "params": [
                    host,
                    now_sec,
                    now_sec + ACTIVATION_WINDOW_SEC,
                    PBKDF2_ITERATIONS,
                    salt.hex(),
                    derived.hex(),
                ],
            }
        ]
    )
    return True, (initial_pw, activation_code)


def _require(ok, diagnostic):
    if not ok:
        raise RuntimeError(f"snapshot verification failed: {diagnostic}")


def _read_rows(client, snapshot_id, name):
    table, fields, order = TABLES[name]
    columns = fields.split(",")
    # Bound the size of every read-back response, including large daily series.
    sql = (f"SELECT {fields} FROM {table} WHERE snapshot_id = ? "
           f"ORDER BY {order} LIMIT 64 OFFSET ?")
    offset = 0
    while True:
        result, = client.execute_batch([{"sql": sql, "params": [snapshot_id, offset]}])
        rows = result["results"]
        for row in rows:
            yield tuple(row[k] for k in columns)
        if len(rows) < 64:
            return
        offset += len(rows)


def _verify_contents(client, snapshot_id, expected):
    catalog = list(_read_rows(client, snapshot_id, "catalog"))
    codes = {row[0] for row in catalog}
    _require(len(codes) == len(catalog) == expected["series_count"], "catalog code count")
    for kind in ("raw", "derived"):
        _require(sum(r[1] == kind for r in catalog) == expected[kind + "_count"], kind + " count")
    _require(expected["raw_count"] + expected["derived_count"] == len(codes), "record types")
    if "catalog" in expected:
        _require(catalog == sorted(expected["catalog"]), "catalog codes, record types, metadata or digests")

    expected_chunks = {(c, i): (n, digest) for c, i, n, digest, _ in expected.get("chunks", [])}
    points = {code: [] for code in codes}
    next_index = dict.fromkeys(codes, 0)
    count = 0
    for code, idx, n, digest, text in _read_rows(client, snapshot_id, "chunks"):
        _require(code in codes and idx == next_index[code], f"unexpected chunk index {code}/{idx}")
        _require(sha256(text) == digest, f"chunk digest {code}/{idx}")
        if "chunks" in expected:
            _require(expected_chunks.get((code, idx)) == (n, digest), f"chunk mismatch {code}/{idx}")
        chunk = json.loads(text)
        _require(isinstance(chunk, list) and len(chunk) == n, f"chunk point count {code}/{idx}")
        _require(all(isinstance(p, list) and 3 <= len(p) <= 5 and isinstance(p[0], str)
                     for p in chunk), f"invalid point {code}/{idx}")
        points[code].extend(chunk)
        next_index[code] += 1
        count += 1
    _require(count == expected["chunk_count"], "chunk count")

    unique = 0
    for code, kind, text, n, digest in catalog:
        meta = json.loads(text)
        _require(meta["code"] == code and meta["recordType"] == kind and canonical(meta) == text,
                 f"catalog metadata {code}")
        pts = points.pop(code)
        _require(next_index[code] > 0, f"missing chunks {code}")
        _require(len({p[0] for p in pts}) == len(pts) == n, f"unique observation count {code}")
        _require(sha256(canonical(pts)) == digest, f"series digest {code}")
        unique += n
    _require(unique == expected["unique_obs_count"], "total unique observation count")

    monthly = list(_read_rows(client, snapshot_id, "overview_months"))
    month_digests = {month: sha256(items) for month, items in monthly}
    _require(len(month_digests) == len(monthly) == expected["overview_month_count"], "overview count")
    if "overview_months" in expected:
        _require(monthly == sorted(expected["overview_months"]), "overview month set or items")
    rows = list(_read_rows(client, snapshot_id, "meta"))
    meta = dict(rows)
    _require(len(rows) == 3 and set(meta) == {"overview_latest", "overview_months", "snapshot_meta"},
             "snapshot metadata keys")
    _require(meta["snapshot_meta"] == _snapshot_meta(expected), "snapshot metadata")
    _require(json.loads(meta["overview_months"]) == sorted(month_digests, reverse=True), "overview months")
    if "meta" in expected:
        _require(meta == dict(expected["meta"]), "overview or snapshot metadata content")
    digest = content_digest(catalog, month_digests, sha256(meta["overview_latest"]), sha256(meta["overview_months"]))
    _require(digest == expected["content_digest"], "overall content digest")
    return digest


def verify_staged_snapshot(client, snapshot_id, expected):
    """Check against the original upload or the retained manifest during rollback."""
    try:
        header = client.query_one("SELECT * FROM private_snapshots WHERE snapshot_id = ?", [snapshot_id])
        _require(header and all(header[k] == expected[k] for k in MANIFEST), "snapshot manifest")
        if "catalog" in expected:
            _require(header["status"] == "staging" and header["verified_at"] is None, "not staging")
        else:
            _require(header["status"] == "verified", "unverified rollback target")
        return _verify_contents(client, snapshot_id, expected)
    except RuntimeError:
        raise
    except Exception as exc:
        raise RuntimeError(f"snapshot verification failed: {exc}") from exc


def _stage_batches(packed, max_bytes):
    statements = []
    for key, (table, fields, _) in TABLES.items():
        params = ",".join(["?"] * (fields.count(",") + 2))
        sql = f"INSERT INTO {table} (snapshot_id,{fields}) VALUES ({params})"
        for row in packed[key]:
            statements.append({"sql": sql, "params": [packed["snapshot_id"], *row]})
    return pack_batches(statements, max_bytes, max_stmts=20)


def _activate(client, snapshot_id, digest, *, staging):
    statements = []
    if staging:
        statements.append({
            "sql": "UPDATE private_snapshots SET status='verified', verified_at=? "
                   "WHERE snapshot_id=? AND status='staging' AND content_digest=?",
            "params": [int(time.time()), snapshot_id, digest],
        })
    # Read the previous ID *inside* the switch, avoiding a stale pointer between concurrent writers.
    statements.extend([
        {"sql": "INSERT OR REPLACE INTO private_meta (key,value) SELECT 'previous_snapshot_id',value "
                "FROM private_meta WHERE key='active_snapshot_id' AND value<>?", "params": [snapshot_id]},
        # A missing or changed target yields NULL, aborting this entire batch via value NOT NULL.
        {"sql": "INSERT OR REPLACE INTO private_meta (key,value) VALUES ('active_snapshot_id',"
                "(SELECT snapshot_id FROM private_snapshots WHERE snapshot_id=? "
                "AND status='verified' AND content_digest=?))",
         "params": [snapshot_id, digest]},
        {"sql": "INSERT OR REPLACE INTO private_meta (key,value) VALUES ('active_snapshot_digest',?)",
         "params": [digest]},
        {"sql": "INSERT OR REPLACE INTO private_meta (key,value) VALUES ('snapshot_ready','1')"},
    ])
    client.execute_batch(statements, retries=1)


def rollback_snapshot(database_id, target_snapshot_id=None, sqlite_out=None):
    client = D1Client(database_id, sqlite_out=sqlite_out)
    try:
        if target_snapshot_id is None:
            prev = client.query_one("SELECT value FROM private_meta WHERE key='previous_snapshot_id'")
            _require(prev, "no previous snapshot")
            target_snapshot_id = prev["value"]
        header = client.query_one("SELECT * FROM private_snapshots WHERE snapshot_id=?", [target_snapshot_id])
        _require(header and header["status"] == "verified", "missing or unverified rollback target")
        digest = verify_staged_snapshot(client, target_snapshot_id, header)
        _activate(client, target_snapshot_id, digest, staging=False)
        return {"snapshot_id": target_snapshot_id, "content_digest": digest}
    except Exception as exc:
        raise RuntimeError(f"rollback failed: {exc}") from exc
    finally:
        client.close()


def upload_snapshot(
    snapshot_dir: Path,
    database_id: str,
    *,
    host: str = "macro.zibo-zhou.top",
    arm_activation: bool = False,
    sqlite_out: Path | None = None,
    workers: int = 4,
    snapshot_id: str | None = None,
) -> dict:
    client = D1Client(database_id, sqlite_out=sqlite_out)
    staged = False
    try:
        # Reserve space for the SQL, parameters and JSON escaping of points_json.
        packed = build_snapshot_rows(snapshot_dir, max_chunk_bytes=(client.max_body_bytes - 800) // 2,
                                     snapshot_id=snapshot_id)
        snapshot_id = packed["snapshot_id"]
        apply_schema(client)
        # The PK reserves this ID. Never mark a pre-existing version failed.
        fields = ",".join(MANIFEST)
        placeholders = ",".join("?" for _ in MANIFEST)
        client.execute_batch([{
            "sql": f"INSERT INTO private_snapshots ({fields},status,verified_at) "
                   f"VALUES ({placeholders},'staging',NULL)",
            "params": [packed[k] for k in MANIFEST],
        }], retries=1)
        staged = True
        batches = _stage_batches(packed, client.max_body_bytes)
        print(f"暂存 {packed['series_count']} 项指标，{packed['chunk_count']} 个分块，共 {len(batches)} 批。", flush=True)
        if sqlite_out is not None or workers <= 1:
            for batch in batches:
                client.execute_batch(batch)
        else:
            with ThreadPoolExecutor(max_workers=workers) as pool:
                futures = [pool.submit(client.execute_batch, b) for b in batches]
                for future in as_completed(futures):
                    future.result()

        digest = verify_staged_snapshot(client, snapshot_id, packed)
        armed, creds = arm_cloud_activation(client, host) if arm_activation else (False, None)
        _activate(client, snapshot_id, digest, staging=True)
        return {
            "snapshot_id": snapshot_id, "content_digest": digest,
            "catalog": packed["series_count"], "chunks": packed["chunk_count"],
            "overviewMonths": packed["overview_month_count"],
            "activationArmed": armed, "credentials": creds,
        }
    except (Exception, KeyboardInterrupt) as exc:
        if staged:
            try:
                client.execute_batch([{
                    "sql": "UPDATE private_snapshots SET status='failed' WHERE snapshot_id=? AND status='staging'",
                    "params": [snapshot_id],
                }])
            except Exception:
                pass  # Preserve the original failure even when the service is unavailable.
        raise RuntimeError(f"snapshot upload failed ({snapshot_id}): {exc}") from exc
    finally:
        client.close()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot_dir", nargs="?", type=Path, help="已通过校验的本地 Choice V3 快照目录")
    parser.add_argument("--snapshot-id", help="指定新快照 ID 或回滚目标 ID")
    parser.add_argument("--rollback", action="store_true", help="重新校验并切回指定版本，默认上一版本")
    parser.add_argument("--database-id", required=True, help="私人 Cloudflare D1 数据库 UUID")
    parser.add_argument("--host", default="macro.zibo-zhou.top", help="绑定的网站主机名")
    parser.add_argument("--arm-activation", action="store_true", help="若云端尚无正式账号，自动开启一次性 24 小时网页激活")
    parser.add_argument("--sqlite-out", type=Path, help="仅用于本地自动化测试：写入本地 SQLite 代替远程 D1")
    parser.add_argument("--workers", type=int, default=4, help="并发上传批次数（默认 4）")
    args = parser.parse_args(argv)

    if args.rollback:
        if args.snapshot_dir is not None or args.arm_activation:
            parser.error("回滚不接收快照目录或激活参数")
        result = rollback_snapshot(args.database_id, args.snapshot_id, args.sqlite_out)
        print(f"回滚校验通过，已切换至 {result['snapshot_id']}。")
        return 0
    if args.snapshot_dir is None:
        parser.error("上传需要指定快照目录")
    result = upload_snapshot(
        args.snapshot_dir,
        args.database_id,
        host=args.host,
        arm_activation=args.arm_activation,
        sqlite_out=args.sqlite_out,
        workers=args.workers,
        snapshot_id=args.snapshot_id,
    )
    print(f"核验通过，已切换至 {result['snapshot_id']}，摘要 {result['content_digest']}。")
    if args.arm_activation:
        if result["activationArmed"] and result["credentials"]:
            init_pw, act_code = result["credentials"]
            print("\n==================================================================")
            print("  云端私人数据库已全部上线！请打开网页完成首次设置密码（24 小时内有效）")
            print("  网站地址：https://macro.zibo-zhou.top/private/")
            print("------------------------------------------------------------------")
            print(f"  一次性初始口令：{init_pw}")
            print(f"  一次性专属激活码：{act_code}")
            print("------------------------------------------------------------------")
            print("  提示：在网页填入以上两项 + 您想设置的正式密码（15-128 位）即可激活。")
            print("  激活成功后本窗口即可永久关闭，以后电脑关机也能在手机和电脑随时登录！")
            print("==================================================================\n")
        else:
            print("\n检测到云端已存在正式本人账号，已严格保留原密码不变。")
            print("直接访问 https://macro.zibo-zhou.top/private/ 用原密码登录即可！\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
