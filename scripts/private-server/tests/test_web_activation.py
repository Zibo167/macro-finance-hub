"""Comprehensive V4.1 B01-B08, multi-device revocation, and activation-window tests."""
import base64
from contextlib import redirect_stderr, redirect_stdout
from http.client import HTTPConnection
import io
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import threading
import time
import unittest
from unittest.mock import patch

from synthetic_snapshot import make_snapshot, sandbox
from auth import ACTIVATION_WINDOW, init_auth, stage_activation, totp_code
from manage_private import main
from paths import PROJECT_ROOT
from server import PREFIX, PrivateServer
from snapshot_manager import SnapshotManager


def make_synthetic_argon2id(message: str) -> str:
    """Create a disposable RFC 9106 Argon2id PHC verifier for synthetic tests only."""
    try:
        from argon2 import PasswordHasher
        return PasswordHasher().hash(message)
    except ImportError:
        pass
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Need argon2-cffi or Node >= 24 for synthetic Argon2id test hashing")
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


class SessionAgent:
    """Independent browser/device HTTP client with isolated cookies and CSRF token."""
    def __init__(self, server: PrivateServer):
        self.server = server
        self.cookies: dict[str, str] = {}
        self.token = ""

    def call(self, path: str, body=None, *, headers=None, method=None):
        conn = HTTPConnection(*self.server.server_address, timeout=15)
        try:
            req_headers = {"Host": self.server.host, "Origin": self.server.origin}
            if self.cookies:
                req_headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
            if body is not None:
                req_headers["Content-Type"] = "application/json"
                if self.token:
                    req_headers["X-Private-CSRF"] = self.token
            req_headers.update(headers or {})
            conn.request(
                method or ("POST" if body is not None else "GET"),
                PREFIX + path,
                body=None if body is None else json.dumps(body),
                headers=req_headers,
            )
            res = conn.getresponse()
            raw = res.read().decode("utf-8")
            for header in res.headers.get_all("Set-Cookie") or []:
                pair = header.split(";")[0]
                k, _, v = pair.partition("=")
                if "Max-Age=0" in header or not v:
                    self.cookies.pop(k, None)
                else:
                    self.cookies[k] = v
            data = json.loads(raw) if raw and "application/json" in (res.getheader("Content-Type") or "") else raw
            return res, data
        finally:
            conn.close()

    def get_session(self):
        res, data = self.call("/auth/session")
        if res.status == 200 and isinstance(data, dict) and data.get("csrfToken"):
            self.token = data["csrfToken"]
        return res, data

    def login(self, password: str, totp: str = ""):
        res, _ = self.get_session()
        assert res.status == 200
        payload = {"password": password}
        if totp:
            payload["totp"] = totp
        res, data = self.call("/auth/login", payload)
        if res.status == 200 and isinstance(data, dict) and data.get("csrfToken"):
            self.token = data["csrfToken"]
        return res, data


class WebActivationAndPasswordTests(unittest.TestCase):
    def setUp(self):
        self.root = self.enterContext(sandbox())
        self.config = self.root / "config"
        self.snapshot = make_snapshot(self.root / "snapshot")
        SnapshotManager(self.config, strict=False).stage(self.snapshot)
        self.initial = "init-" + secrets.token_urlsafe(8)
        self.code = secrets.token_urlsafe(24)  # 32 chars [a-zA-Z0-9_-]
        self.assertEqual(len(self.code), 32)
        self.new_pwd = "OwnerPass-" + secrets.token_urlsafe(18)
        self.next_pwd = "RotatedPass-" + secrets.token_urlsafe(18)
        self.verifier = make_synthetic_argon2id(self.initial + "\0" + self.code)
        self.server = self._start_server()
        self.verifier_file = self.root / "synthetic-first-use.json"
        self.verifier_file.write_text(json.dumps({
            "version": 1, "host": self.server.host, "verifier": self.verifier,
        }), encoding="utf-8")

    def _start_server(self, *, origin=None, trust_proxy=False, port=0):
        srv = self.enterContext(PrivateServer(
            self.config, port=port, strict=False, origin=origin, trust_proxy=trust_proxy,
        ))
        thread = threading.Thread(target=srv.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(srv.shutdown)
        return srv

    def _arm(self, *, renew_expired=False):
        return stage_activation(self.config, self.verifier_file, self.server.host, renew_expired=renew_expired)

    def _activate_payload(self, **overrides):
        base = {
            "initialPassword": self.initial,
            "activationCode": self.code,
            "newPassword": self.new_pwd,
            "confirmPassword": self.new_pwd,
        }
        base.update(overrides)
        return base

    def test_b01_unarmed_vs_armed_and_initial_password_cannot_login_or_read_db(self):
        agent = SessionAgent(self.server)
        with patch.object(self.server.snapshots, "active_dir") as open_db:
            res, health = agent.call("/health")
            self.assertEqual(res.status, 200)
            self.assertFalse(health["authConfigured"])
            self.assertNotIn("activationRequired", health)
            res, _ = agent.get_session()
            self.assertEqual(res.status, 503)

            # Host mismatch rejected before touching state.
            with self.assertRaises(ValueError):
                stage_activation(self.config, self.verifier_file, "wrong-host.invalid")
            self.assertFalse((self.config / "activation.json").exists())

            # Arm window and verify GET /health + GET /auth/session.
            self._arm()
            res, health = agent.call("/health")
            self.assertEqual(res.status, 200)
            self.assertTrue(health.get("activationRequired"))
            res, sess = agent.get_session()
            self.assertEqual(res.status, 200)
            self.assertEqual((sess["authenticated"], sess.get("activationRequired")), (False, True))

            # Initial password alone cannot log in or read DB.
            res, _ = agent.call("/auth/login", {"password": self.initial})
            self.assertEqual(res.status, 401)
            res, _ = agent.call("/overview")
            self.assertEqual(res.status, 401)
            open_db.assert_not_called()

    def test_b02_window_24h_boundary_no_extend_and_renew_expired(self):
        info = self._arm()
        expires = info["expires"]
        # Re-running stage_activation while active MUST NOT extend window.
        with self.assertRaises(ValueError):
            self._arm()
        with self.assertRaises(ValueError):
            self._arm(renew_expired=True)
        stored = json.loads((self.config / "activation.json").read_text(encoding="utf-8"))
        self.assertEqual(stored["expires"], expires)

        # At exact expiry (24h00m00s), activation is rejected and no account created.
        agent = SessionAgent(self.server)
        agent.get_session()
        with patch("auth.time.time", return_value=expires):
            res, _ = agent.call("/auth/activate", self._activate_payload())
            self.assertEqual(res.status, 409)
            self.assertFalse((self.config / "auth.json").exists())

        # Renew expired unconsumed window succeeds once when explicitly requested.
        with patch("auth.time.time", return_value=expires + 10):
            renewed = self._arm(renew_expired=True)
            self.assertEqual(renewed["expires"], expires + 10 + ACTIVATION_WINDOW)
            # At 23h59m59s (1 second before expiry), activation succeeds!
            with patch("auth.time.time", return_value=renewed["expires"] - 1):
                agent2 = SessionAgent(self.server)
                res, sess = agent2.get_session()
                self.assertEqual(res.status, 200)
                self.assertTrue(sess.get("activationRequired"))
                res, body = agent2.call("/auth/activate", self._activate_payload())
                self.assertEqual((res.status, body), (204, ""))

    def test_b03_b04_activation_validation_bounds_15_and_128_and_relogin(self):
        self._arm()
        agent = SessionAgent(self.server)
        agent.get_session()
        with patch.object(self.server.snapshots, "active_dir") as open_db:
            # Missing / wrong / bad-length inputs fail cleanly without creating owner.
            res, _ = agent.call("/auth/activate", {"initialPassword": self.initial})
            self.assertEqual(res.status, 400)
            res, _ = agent.call("/auth/activate", self._activate_payload(initialPassword="wrong-pass"))
            self.assertEqual(res.status, 401)
            res, _ = agent.call("/auth/activate", self._activate_payload(activationCode=secrets.token_urlsafe(24)))
            self.assertEqual(res.status, 401)
            res, _ = agent.call("/auth/activate", self._activate_payload(), headers={"X-Private-CSRF": ""})
            self.assertEqual(res.status, 403)
            for bad in (self.initial, self.code, "a" * 14, "x" * 129, "1" * 20, " " * 20, "a" * 20):
                res, _ = agent.call("/auth/activate", self._activate_payload(newPassword=bad, confirmPassword=bad))
                self.assertEqual(res.status, 400, f"Expected 400 for {bad!r}")
            res, _ = agent.call("/auth/activate", self._activate_payload(confirmPassword=self.next_pwd))
            self.assertEqual(res.status, 400)
            self.assertFalse((self.config / "auth.json").exists())
            open_db.assert_not_called()

        # Boundary 15-char password succeeds on activate (204), does NOT auto-login!
        pwd15 = "Ab3!_" + "k9ZmQ7pLx2"
        self.assertEqual(len(pwd15), 15)
        res, body = agent.call("/auth/activate", self._activate_payload(newPassword=pwd15, confirmPassword=pwd15))
        self.assertEqual((res.status, body), (204, ""))
        self.assertIn("no-store", res.getheader("Cache-Control"))
        res, sess = agent.get_session()
        self.assertEqual(res.status, 200)
        self.assertFalse(sess["authenticated"])
        self.assertNotIn("activationRequired", sess)

        # Must log in with new password to read overview, then change to 128-char password.
        res, _ = agent.login(pwd15)
        self.assertEqual(res.status, 200)
        res, ov = agent.call("/overview")
        self.assertEqual(res.status, 200)
        self.assertEqual(len(ov["items"]), 16)

        pwd128 = ("Xy9@_" + secrets.token_urlsafe(96))[:128]
        self.assertEqual(len(pwd128), 128)
        res, body = agent.call("/auth/change-password", {
            "currentPassword": pwd15, "newPassword": pwd128, "confirmPassword": pwd128,
        })
        self.assertEqual((res.status, body), (204, ""))
        res, _ = agent.login(pwd128)
        self.assertEqual(res.status, 200)

    def test_b05_single_use_race_and_existing_owner_preservation(self):
        self._arm()
        tab1, tab2 = SessionAgent(self.server), SessionAgent(self.server)
        tab1.get_session()
        tab2.get_session()
        results = []

        def run_activate(agent):
            res, _ = agent.call("/auth/activate", self._activate_payload())
            results.append(res.status)

        t1 = threading.Thread(target=run_activate, args=(tab1,))
        t2 = threading.Thread(target=run_activate, args=(tab2,))
        t1.start(); t2.start(); t1.join(); t2.join()
        self.assertEqual(sorted(results), [204, 409])

        # Verifier cleared and sealed; re-running activation or stage_activation blocked.
        record = json.loads((self.config / "activation.json").read_text(encoding="utf-8"))
        self.assertEqual(record["verifier"], "")
        self.assertIsInstance(record["consumed"], int)
        with self.assertRaises(ValueError):
            self._arm()
        with self.assertRaises(ValueError):
            self._arm(renew_expired=True)
        tab3 = SessionAgent(self.server)
        tab3.get_session()
        res, _ = tab3.call("/auth/activate", self._activate_payload())
        self.assertEqual(res.status, 409)

        # Existing owner with TOTP is preserved and never overwritten by stage-activation or change-password!
        root2 = self.enterContext(sandbox())
        cfg2 = root2 / "config"
        totp_key = init_auth(cfg2, self.new_pwd, totp=True)
        vf2 = root2 / "vf.json"
        srv2 = self.enterContext(PrivateServer(cfg2, strict=False))
        t = threading.Thread(target=srv2.serve_forever, args=(0.02,), daemon=True)
        t.start()
        self.addCleanup(t.join, 2)
        self.addCleanup(srv2.shutdown)
        vf2.write_text(json.dumps({"version": 1, "host": srv2.host, "verifier": self.verifier}), encoding="utf-8")
        with self.assertRaises(ValueError):
            stage_activation(cfg2, vf2, srv2.host)
        with patch("auth.time.time", return_value=1700000000):
            dev = SessionAgent(srv2)
            otp1 = totp_code(totp_key, 1700000000 // 30)
            res, _ = dev.login(self.new_pwd, otp1)
            self.assertEqual(res.status, 200)
            res, _ = dev.call("/auth/change-password", {
                "currentPassword": self.new_pwd, "newPassword": self.next_pwd, "confirmPassword": self.next_pwd,
            })
            self.assertEqual(res.status, 204)
        # TOTP key MUST still be preserved after password change!
        with patch("auth.time.time", return_value=1700000060):
            dev2 = SessionAgent(srv2)
            res, _ = dev2.login(self.next_pwd)  # missing TOTP rejected!
            self.assertEqual(res.status, 401)
            otp2 = totp_code(totp_key, 1700000060 // 30)
            res, _ = dev2.login(self.next_pwd, otp2)
            self.assertEqual(res.status, 200)

    def test_b06_b07_multi_device_revocation_and_rejection_preserves_account(self):
        self._arm()
        dev1 = SessionAgent(self.server)
        dev1.get_session()
        self.assertEqual(dev1.call("/auth/activate", self._activate_payload())[0].status, 204)

        # Two separate devices log in concurrently.
        dev2 = SessionAgent(self.server)
        self.assertEqual(dev1.login(self.new_pwd)[0].status, 200)
        self.assertEqual(dev2.login(self.new_pwd)[0].status, 200)
        self.assertEqual(dev1.call("/overview")[0].status, 200)
        self.assertEqual(dev2.call("/overview")[0].status, 200)

        # B07: invalid change-password attempts rejected and original password preserved.
        anon = SessionAgent(self.server)
        self.assertEqual(anon.call("/auth/change-password", {
            "currentPassword": self.new_pwd, "newPassword": self.next_pwd, "confirmPassword": self.next_pwd,
        })[0].status, 401)
        self.assertEqual(dev1.call("/auth/change-password", {
            "currentPassword": "wrong-current-pass", "newPassword": self.next_pwd, "confirmPassword": self.next_pwd,
        })[0].status, 401)
        self.assertEqual(dev1.call("/auth/change-password", {
            "currentPassword": self.new_pwd, "newPassword": self.next_pwd, "confirmPassword": self.new_pwd,
        })[0].status, 400)
        self.assertEqual(dev1.call("/auth/change-password", {
            "currentPassword": self.new_pwd, "newPassword": self.new_pwd, "confirmPassword": self.new_pwd,
        })[0].status, 400)
        self.assertEqual(dev1.call("/auth/change-password", {
            "currentPassword": self.new_pwd, "newPassword": self.next_pwd, "confirmPassword": self.next_pwd,
        }, headers={"X-Private-CSRF": ""})[0].status, 403)
        self.assertEqual(dev1.call("/auth/change-password", {
            "currentPassword": self.new_pwd, "newPassword": self.next_pwd, "confirmPassword": self.next_pwd,
        }, headers={"Origin": "https://evil.invalid"})[0].status, 403)

        # B06: valid password change returns 204, does NOT read DB, and revokes BOTH devices!
        with patch.object(self.server.snapshots, "active_dir") as open_db:
            res, body = dev1.call("/auth/change-password", {
                "currentPassword": self.new_pwd, "newPassword": self.next_pwd, "confirmPassword": self.next_pwd,
            })
            self.assertEqual((res.status, body), (204, ""))
            open_db.assert_not_called()

        for dev in (dev1, dev2):
            self.assertEqual(dev.call("/overview")[0].status, 401)
            res, sess = dev.get_session()
            self.assertEqual(res.status, 200)
            self.assertFalse(sess["authenticated"])
            self.assertEqual(dev.login(self.new_pwd)[0].status, 401)

        # Only new password works now.
        self.assertEqual(dev1.login(self.next_pwd)[0].status, 200)
        self.assertEqual(dev1.call("/overview")[0].status, 200)

    def test_cli_stage_activation_and_production_verifier_schema_check(self):
        # Verify CLI stage-activation with disposable synthetic file.
        out = io.StringIO()
        err = io.StringIO()
        with patch.dict(os.environ, MACRO_PRIVATE_CONFIG_DIR=str(self.config)), \
                redirect_stdout(out), redirect_stderr(err):
            code = main(["stage-activation", str(self.verifier_file), "--host", self.server.host])
        self.assertEqual(code, 0, err.getvalue())
        self.assertNotIn(self.verifier, out.getvalue())
        summary = json.loads(out.getvalue().strip())
        self.assertTrue(summary["windowOpened"])
        self.assertEqual(summary["host"], self.server.host)

        # Verify real V4.1 deploy/first-use.json parses cleanly against macro.zibo-zhou.top in an isolated temp dir,
        # without ever logging or exposing its verifier hash.
        real_cfg_file = PROJECT_ROOT / "macro-v4.1" / "deploy" / "first-use.json"
        if real_cfg_file.exists():
            iso = self.enterContext(sandbox()) / "prod-schema-test"
            info = stage_activation(iso, real_cfg_file, "macro.zibo-zhou.top")
            self.assertEqual(info["host"], "macro.zibo-zhou.top")
            self.assertEqual(info["expires"] - info["started"], ACTIVATION_WINDOW)
            self.assertNotIn("verifier", info)

    def test_trust_proxy_requires_https_forwarded_proto(self):
        secret_file = self.root / "proxy.secret"
        secret_val = secrets.token_urlsafe(48)
        secret_file.write_text(secret_val, encoding="utf-8")
        srv = self.enterContext(PrivateServer(
            self.config, strict=False, origin="https://macro.zibo-zhou.top",
            trust_proxy=True, proxy_secret_file=secret_file,
        ))
        thread = threading.Thread(target=srv.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(srv.shutdown)
        agent = SessionAgent(srv)
        # Missing or wrong proxy secret rejected with 403 (prevents bypassing Worker gateway).
        self.assertEqual(agent.call("/health", headers={"X-Forwarded-Proto": "https"})[0].status, 403)
        self.assertEqual(agent.call("/health", headers={"X-Forwarded-Proto": "https", "X-Macro-Tunnel-Secret": "wrong"})[0].status, 403)
        # Missing HTTPS forwarded proto rejected with 400.
        self.assertEqual(agent.call("/health", headers={"X-Macro-Tunnel-Secret": secret_val})[0].status, 400)
        # Valid proxy secret + HTTPS proto succeeds.
        res, data = agent.call("/health", headers={"X-Forwarded-Proto": "https", "X-Macro-Tunnel-Secret": secret_val})
        self.assertEqual(res.status, 200)
        self.assertEqual(data["service"], "macro-private-v3")
