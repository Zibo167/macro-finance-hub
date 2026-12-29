"""Disposable Vitest bridge or same-origin synthetic preview for UI development."""
import base64
import json
import secrets
import shutil
import subprocess
import sys
import threading

from synthetic_snapshot import make_snapshot, sandbox
from auth import init_auth, stage_activation
from manage_private import _enroll
from paths import PROJECT_ROOT
from server import PrivateServer, _export_root
from snapshot_manager import SnapshotManager


def _synthetic_argon2id(message: str) -> str:
    try:
        from argon2 import PasswordHasher
        return PasswordHasher().hash(message)
    except ImportError:
        pass
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Need argon2-cffi or Node >= 24")
    salt = secrets.token_bytes(16)
    script = (
        "const c=require('crypto'),fs=require('fs');"
        "const d=JSON.parse(fs.readFileSync(0,'utf8'));"
        "const salt=Buffer.from(d.s,'base64');"
        "const out=c.argon2Sync('argon2id',{message:Buffer.from(d.m,'utf8'),nonce:salt,"
        "parallelism:1,tagLength:32,memory:19456,passes:2});"
        "const b64=b=>b.toString('base64').replace(/=+$/,'');"
        "process.stdout.write(`$argon2id$v=19$m=19456,t=2,p=1$${b64(salt)}$${b64(out)}`);"
    )
    proc = subprocess.run(
        [node, "-e", script],
        input=json.dumps({"m": message, "s": base64.b64encode(salt).decode("ascii")}),
        capture_output=True, text=True, check=True, timeout=15,
    )
    return proc.stdout.strip()


def main():
    args = sys.argv[1:]
    if args not in ([], ["--with-site"], ["--activation-site"]):
        raise SystemExit("支持参数 --with-site 或 --activation-site。不要在命令行提供口令。")
    # Resolve the real public export before sandbox() substitutes the test site's
    # project boundary. Never read an environment-supplied config or snapshot.
    public = _export_root(PROJECT_ROOT / "out") if args else None
    with sandbox() as root:
        config = root / "config"
        SnapshotManager(config, strict=False).stage(make_snapshot(root / "snapshot"))
        if args == ["--activation-site"]:
            initial = "init-" + secrets.token_urlsafe(8)
            code = secrets.token_urlsafe(24)
            verifier = _synthetic_argon2id(initial + "\0" + code)
            with PrivateServer(config, strict=False) as server:
                server.static_dir = public
                vf = root / "synthetic-first-use.json"
                vf.write_text(json.dumps({"version": 1, "host": server.host, "verifier": verifier}), encoding="utf-8")
                stage_activation(config, vf, server.host)
                thread = threading.Thread(target=server.serve_forever, args=(.03,), daemon=True)
                thread.start()
                try:
                    print(json.dumps({
                        "origin": server.origin, "initialPassword": initial, "activationCode": code,
                    }), flush=True)
                    sys.stdin.read()
                finally:
                    server.shutdown()
                    thread.join()
            return

        if sys.stdin.isatty():
            print("仅使用合成数据。请设置一次性测试口令，勿使用真实凭据。")
            _enroll(config, False)
        else:
            init_auth(config, sys.stdin.readline(300).rstrip("\r\n"))
        with PrivateServer(config, strict=False) as server:
            server.static_dir = public
            if sys.stdin.isatty():
                print(server.origin, "按 Ctrl+C 停止并清理合成目录。", flush=True)
                try:
                    server.serve_forever()
                except KeyboardInterrupt:
                    pass
                return
            thread = threading.Thread(target=server.serve_forever, args=(.03,), daemon=True)
            thread.start()
            try:
                print(server.origin, flush=True)
                sys.stdin.read()
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    main()
