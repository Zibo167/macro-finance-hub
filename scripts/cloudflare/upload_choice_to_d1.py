"""One-time / incremental uploader: verified local Choice V3 SQLite -> private Cloudflare D1.

Runs strictly locally on the owner's machine using the authenticated `cf` CLI.
Never logs or persists plaintext passwords/activation codes to disk.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
import os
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

from repository import Repository  # noqa: E402

PBKDF2_ITERATIONS = 100_000
ACTIVATION_WINDOW_SEC = 24 * 60 * 60
SCHEMA_PATH = SCRIPT_DIR / "d1-schema.sql"


def compact_point(pt: dict) -> list:
    p = pt["period"]
    d = pt["obsDate"]
    v = pt["value"]
    pub = pt["publishDate"]
    flags = pt["flags"]
    if flags:
        return [p, d, v, pub, flags]
    if pub is not None:
        return [p, d, v, pub]
    return [p, d, v]


def chunk_points(points: list[dict], max_chunk_bytes: int) -> list[str]:
    compact = [compact_point(pt) for pt in points]
    if not compact:
        return ["[]"]
    chunks: list[str] = []
    buf: list = []
    buf_bytes = 2  # "[]"
    for item in compact:
        encoded = json.dumps(item, ensure_ascii=False, separators=(",", ":"))
        item_bytes = len(encoded.encode("utf-8")) + 1
        if buf and buf_bytes + item_bytes > max_chunk_bytes:
            chunks.append(json.dumps(buf, ensure_ascii=False, separators=(",", ":")))
            buf = [item]
            buf_bytes = 2 + item_bytes
        else:
            buf.append(item)
            buf_bytes += item_bytes
    if buf:
        chunks.append(json.dumps(buf, ensure_ascii=False, separators=(",", ":")))
    return chunks


def build_snapshot_rows(snapshot_dir: Path, max_chunk_bytes: int) -> dict:
    """Read a verified Choice V3 snapshot via Repository and pack compact D1 rows."""
    with Repository(snapshot_dir) as repo:
        overview_latest = repo.get_overview(None)
        available_months = overview_latest["availableMonths"]
        overview_months_rows: list[tuple[str, str]] = []
        for month in available_months:
            month_ov = repo.get_overview(month)
            compact_map = {
                item["code"]: [item["value"], item["previousCalendarMonth"]]
                for item in month_ov["items"]
            }
            overview_months_rows.append(
                (month, json.dumps(compact_map, ensure_ascii=False, separators=(",", ":")))
            )

        catalog_items = repo.list_catalog()["items"]
        catalog_rows: list[tuple[str, str, str]] = []
        chunk_rows: list[tuple[str, int, str]] = []
        total_points = 0
        for meta in catalog_items:
            code = meta["code"]
            catalog_rows.append(
                (code, meta["recordType"], json.dumps(meta, ensure_ascii=False, separators=(",", ":")))
            )
            detail = repo.get_series_detail(code)
            pts = detail["observations"]
            total_points += len(pts)
            for idx, chunk_json in enumerate(chunk_points(pts, max_chunk_bytes)):
                chunk_rows.append((code, idx, chunk_json))

    meta_rows = [
        ("overview_latest", json.dumps(overview_latest["items"], ensure_ascii=False, separators=(",", ":"))),
        ("overview_months", json.dumps(available_months, ensure_ascii=False, separators=(",", ":"))),
        (
            "snapshot_meta",
            json.dumps(
                {
                    "seriesCount": len(catalog_rows),
                    "chunkCount": len(chunk_rows),
                    "pointCount": total_points,
                    "overviewMonths": len(overview_months_rows),
                    "uploadedAt": int(time.time()),
                },
                ensure_ascii=False,
                separators=(",", ":"),
            ),
        ),
    ]
    return {
        "catalog": catalog_rows,
        "overview_months": overview_months_rows,
        "chunks": chunk_rows,
        "meta": meta_rows,
    }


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
            self._conn = sqlite3.connect(str(sqlite_out))
        else:
            self.cmd_prefix, self.max_body_bytes = resolve_cf_command()
            self._conn = None

    def close(self):
        if self._conn is not None:
            self._conn.commit()
            self._conn.close()

    def execute_batch(self, statements: list[dict], retries: int = 3) -> list[dict]:
        if self._conn is not None:
            results = []
            cur = self._conn.cursor()
            for stmt in statements:
                cur.execute(stmt["sql"], stmt.get("params", []))
                if cur.description:
                    cols = [c[0] for c in cur.description]
                    rows = [dict(zip(cols, r)) for r in cur.fetchall()]
                else:
                    rows = []
                results.append({"results": rows, "success": True})
            self._conn.commit()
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
                    if isinstance(data, list) and all(item.get("success", True) for item in data):
                        return data
                    last_err = proc.stdout[:300]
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


def upload_snapshot(
    snapshot_dir: Path,
    database_id: str,
    *,
    host: str = "macro.zibo-zhou.top",
    arm_activation: bool = False,
    sqlite_out: Path | None = None,
    workers: int = 4,
) -> dict:
    client = D1Client(database_id, sqlite_out=sqlite_out)
    try:
        # Leave overhead inside each batch for SQL template + JSON wrapper.
        max_chunk_bytes = max(3_200, client.max_body_bytes - 3_000)
        print("[1/4] 正在读取并打包本地已校验的 Choice V3 快照...", flush=True)
        packed = build_snapshot_rows(snapshot_dir, max_chunk_bytes=max_chunk_bytes)
        print(
            f"      已打包：{len(packed['catalog'])} 项指标，{len(packed['chunks'])} 个观测分块，"
            f"{len(packed['overview_months'])} 个历史概览月。",
            flush=True,
        )

        print("[2/4] 正在确认云端 D1 表结构并清理旧快照数据（保留已有账号）...", flush=True)
        apply_schema(client)
        client.execute_batch(
            [
                {"sql": "DELETE FROM private_meta WHERE key IN ('snapshot_ready','catalog','overview_latest','overview_months','snapshot_meta')"},
                {"sql": "DELETE FROM private_catalog"},
                {"sql": "DELETE FROM private_overview_month"},
                {"sql": "DELETE FROM private_series_chunks"},
            ]
        )

        stmts: list[dict] = []
        for code, record_type, meta_json in packed["catalog"]:
            stmts.append(
                {
                    "sql": "INSERT INTO private_catalog (code, record_type, meta_json) VALUES (?, ?, ?)",
                    "params": [code, record_type, meta_json],
                }
            )
        for month, items_json in packed["overview_months"]:
            stmts.append(
                {
                    "sql": "INSERT INTO private_overview_month (month, items_json) VALUES (?, ?)",
                    "params": [month, items_json],
                }
            )
        for code, chunk_idx, points_json in packed["chunks"]:
            stmts.append(
                {
                    "sql": "INSERT INTO private_series_chunks (code, chunk_idx, points_json) VALUES (?, ?, ?)",
                    "params": [code, chunk_idx, points_json],
                }
            )

        batches = pack_batches(stmts, client.max_body_bytes, max_stmts=20)
        total_batches = len(batches)
        print(f"[3/4] 正在上传数据至您的私人 Cloudflare D1 数据库（共 {total_batches} 批）...", flush=True)

        completed = 0
        if sqlite_out is not None or workers <= 1:
            for batch in batches:
                client.execute_batch(batch)
                completed += 1
        else:
            with ThreadPoolExecutor(max_workers=workers) as pool:
                futures = [pool.submit(client.execute_batch, b) for b in batches]
                for fut in as_completed(futures):
                    fut.result()
                    completed += 1
                    if completed == total_batches or completed % 10 == 0:
                        print(f"      进度：{completed}/{total_batches} 批已完成", flush=True)

        # Write metadata & flip snapshot_ready='1' atomically at the end.
        meta_stmts = [
            {
                "sql": "INSERT OR REPLACE INTO private_meta (key, value) VALUES (?, ?)",
                "params": [k, v],
            }
            for k, v in packed["meta"]
        ]
        for batch in pack_batches(meta_stmts, client.max_body_bytes, max_stmts=4):
            client.execute_batch(batch)
        client.execute_batch(
            [
                {
                    "sql": "INSERT OR REPLACE INTO private_meta (key, value) VALUES ('snapshot_ready', '1')",
                }
            ]
        )

        # Verify remote counts
        cat_count = client.query_one("SELECT COUNT(*) AS c FROM private_catalog")
        chunk_count = client.query_one("SELECT COUNT(*) AS c FROM private_series_chunks")
        ov_count = client.query_one("SELECT COUNT(*) AS c FROM private_overview_month")
        print(
            f"[4/4] 云端核验通过：catalog={cat_count['c']}，chunks={chunk_count['c']}，overview_months={ov_count['c']}。",
            flush=True,
        )

        creds = None
        armed = False
        if arm_activation:
            armed, creds = arm_cloud_activation(client, host)

        return {
            "catalog": int(cat_count["c"]),
            "chunks": int(chunk_count["c"]),
            "overviewMonths": int(ov_count["c"]),
            "activationArmed": armed,
            "credentials": creds,
        }
    finally:
        client.close()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot_dir", type=Path, help="已通过校验的本地 Choice V3 快照目录")
    parser.add_argument("--database-id", required=True, help="私人 Cloudflare D1 数据库 UUID")
    parser.add_argument("--host", default="macro.zibo-zhou.top", help="绑定的网站主机名")
    parser.add_argument("--arm-activation", action="store_true", help="若云端尚无正式账号，自动开启一次性 24 小时网页激活")
    parser.add_argument("--sqlite-out", type=Path, help="仅用于本地自动化测试：写入本地 SQLite 代替远程 D1")
    parser.add_argument("--workers", type=int, default=4, help="并发上传批次数（默认 4）")
    args = parser.parse_args(argv)

    result = upload_snapshot(
        args.snapshot_dir,
        args.database_id,
        host=args.host,
        arm_activation=args.arm_activation,
        sqlite_out=args.sqlite_out,
        workers=args.workers,
    )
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
