"""Real HTTP requests against disposable synthetic fixtures. No production config lookup."""
from contextlib import redirect_stderr, redirect_stdout
from http.client import HTTPConnection
import io
import json
import os
import secrets
import threading
import unittest
from unittest.mock import patch

from synthetic_snapshot import make_snapshot, sandbox
from auth import Auth, AuthError, init_auth, totp_code
from manage_private import main
from paths import atomic_json, private_dir
from server import PREFIX, PROTECTED, PrivateServer, Repository
from snapshot_manager import SnapshotManager


class CredentialsTests(unittest.TestCase):
    def setUp(self):
        self.root = self.enterContext(sandbox())
        self.config = self.root / "config"
        self.password = secrets.token_urlsafe(32)

    def test_hashes_and_atomic_initialization(self):
        init_auth(self.config, self.password)
        path = self.config / "auth.json"
        raw = path.read_bytes()
        self.assertFalse(self.password.encode() in raw)
        profile = json.loads(raw)
        self.assertEqual(len(bytes.fromhex(profile["salt"])), 16)
        self.assertEqual(len(bytes.fromhex(profile["scrypt"])), 32)
        self.assertEqual(profile["role"], "owner")
        with self.assertRaises(FileExistsError):
            init_auth(self.config, secrets.token_urlsafe(32))
        self.assertTrue(path.read_bytes() == raw)
        if os.name != "nt":
            self.assertEqual(path.stat().st_mode & 0o077, 0)

    def test_rfc6238_and_replay_after_restart(self):
        # RFC 6238 Appendix B, public SHA-1 test vector, truncation to 6 digits.
        import base64
        key = base64.b32encode(bytes(48 + (n + 1) % 10 for n in range(20))).decode()
        self.assertEqual(totp_code(key, 59 // 30), "287082")
        key = init_auth(self.config, self.password, totp=True)
        with patch("auth.time.time", return_value=1234567890):
            service = Auth(self.config)
            challenge, pre = service.describe_or_challenge("", "")
            args = ("", pre, challenge["csrfToken"], self.password)
            with self.assertRaises(AuthError) as failure:
                service.login(*args)
            self.assertEqual(failure.exception.status, 401)
            otp = totp_code(key, 1234567890 // 30)
            session, _ = service.login(*args, otp)
            self.assertTrue(session["authenticated"])
            fresh = Auth(self.config)
            challenge, pre = fresh.describe_or_challenge("", "")
            with self.assertRaises(AuthError) as replay:
                fresh.login("", pre, challenge["csrfToken"], self.password, otp)
            self.assertEqual(replay.exception.status, 401)

    def test_private_path_policy(self):
        root = self.root / "site"
        for path in (root, root / "src", root / "out", root / "public" / "a", root.parent):
            with self.assertRaises(ValueError):
                private_dir(path)
        with self.assertRaises(ValueError):
            PrivateServer(self.config, static_dir=self.config)
        with self.assertRaises(ValueError):
            PrivateServer(self.config, origin="http://example.invalid")
        with self.assertRaises(ValueError):
            init_auth(root / "public", self.password)

    def test_command_status_and_hidden_console_enrollment(self):
        out = io.StringIO()
        with patch.dict(os.environ, MACRO_PRIVATE_CONFIG_DIR=str(self.config)), \
                redirect_stdout(out), patch("sys.stdin.isatty", return_value=True), \
                patch("sys.stdout.isatty", return_value=True), patch("sys.stderr.isatty", return_value=True), \
                patch("getpass.getpass", return_value=self.password) as get:
            self.assertEqual(main(["init-auth"]), 0)
            self.assertEqual(get.call_count, 2)
            self.assertEqual(main(["status"]), 0)
        self.assertFalse(self.password in out.getvalue())
        self.assertEqual(json.loads(out.getvalue().splitlines()[-1]),
                         {"authConfigured": True, "snapshotReady": False})


class GatewayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = cls.enterClassContext(sandbox())
        cls.config = cls.root / "config"
        cls.password = secrets.token_urlsafe()
        init_auth(cls.config, cls.password)
        cls.snapshot = make_snapshot(cls.root / "candidate")
        SnapshotManager(cls.config, strict=False).stage(cls.snapshot)
        cls.static = cls.root / "site" / "out"
        cls.static.mkdir()
        for page in ("", "workbench", "data", "sandbox", "knowledge"):
            folder = cls.static / page
            folder.mkdir(exist_ok=True)
            (folder / "index.html").write_text("public", encoding="ascii")
        (cls.static / "official").mkdir()
        (cls.static / "official" / "index.json").write_bytes(b'{"public":true}\n')

    def setUp(self):
        self.cookie = self.token = ""
        self.start()

    def start(self, *, configured=True, **options):
        self.server = self.enterContext(PrivateServer(
            self.config if configured else None, static_dir=self.static, strict=False, **options))
        thread = threading.Thread(target=self.server.serve_forever, args=(.02,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(self.server.shutdown)

    def call(self, path, expected=200, body=None, *, headers=None, static=False, method=None):
        client = HTTPConnection(*self.server.server_address, timeout=10)
        try:
            fields = {"Host": self.server.host, "Origin": self.server.origin}
            if self.cookie:
                fields["Cookie"] = self.cookie
            if body is not None:
                fields["Content-Type"] = "application/json"
                if self.token:
                    fields["X-Private-CSRF"] = self.token
            fields.update(headers or {})
            client.request(method or ("POST" if body is not None else "GET"),
                           path if static else PREFIX + path,
                           body=body if isinstance(body, bytes) or body is None else json.dumps(body),
                           headers=fields)
            res = client.getresponse()
            content = res.read().decode()
        finally:
            client.close()
        self.assertEqual(res.status, expected)
        if not static:
            for header, value in (("Cache-Control", "private, no-store, max-age=0"),
                                  ("Pragma", "no-cache"), ("X-Content-Type-Options", "nosniff"),
                                  ("Referrer-Policy", "no-referrer"), ("X-Frame-Options", "DENY"),
                                  ("Cross-Origin-Resource-Policy", "same-origin")):
                self.assertEqual(res.getheader(header), value)
            self.assertIsNone(res.getheader("Access-Control-Allow-Origin"))
            self.assertFalse(self.password in content or str(self.root) in content)
        if expected >= 400:
            self.assertEqual(list(json.loads(content)), ["error"])
            self.assertFalse(any(word in content for word in ("cn_m1", "Choice", "SQL", "Traceback")))
        return res, json.loads(content) if "application/json" in res.getheader("Content-Type") else content

    def challenge(self):
        res, data = self.call("/auth/session")
        self.assertFalse(data["authenticated"])
        self.cookie = res.getheader("Set-Cookie").split(";")[0]
        self.token = data["csrfToken"]

    def login(self):
        if not self.token:
            self.challenge()
        res, session = self.call("/auth/login", body={"password": self.password})
        self.assertEqual(session["role"], "owner")
        self.assertTrue(session["authenticated"])
        self.assertTrue(session["csrfToken"] != self.token)
        self.token = session["csrfToken"]
        cookie = res.getheader("Set-Cookie")
        self.cookie = cookie.split(";")[0]
        self.assertTrue(self.cookie.startswith("macro_private_sid="))
        self.assertEqual(len(self.cookie.split("=")[1]), 43)
        self.assertTrue("; HttpOnly; SameSite=Strict; Path=/api/private" in cookie)
        self.assertEqual("; Secure" in cookie, self.server.secure_cookie)
        return session

    def denied(self):
        requests = {"/compare": {"codes": ["cn_m1_yoy"]}, "/export": {"codes": ["cn_m1_yoy"]},
                    "/auth/logout": {}, "/auth/change-password": {"currentPassword": "a", "newPassword": "b", "confirmPassword": "b"},
                    "/catalog": None, "/series": None, "/overview": None, "/topic": None}
        self.assertEqual(set(requests), PROTECTED)
        with patch.object(self.server.snapshots, "active_dir") as open_db:
            for path, data in requests.items():
                self.call(path, 401, data)
            open_db.assert_not_called()

    def test_auth_gates_relogin_logout_and_every_route(self):
        self.denied()
        self.challenge()
        self.call("/auth/login", 403, {"password": self.password}, headers={"X-Private-CSRF": ""})
        session = self.login()
        restored = self.call("/auth/session")[1]
        self.assertLessEqual(restored.pop("absoluteRemaining"), session.pop("absoluteRemaining"))
        self.assertLessEqual(restored.pop("expiresIn"), session.pop("expiresIn"))
        self.assertTrue(restored == session)
        old = self.cookie, self.token
        self.login()
        current = self.cookie, self.token
        self.assertTrue(old[0] != current[0] and old[1] != current[1])
        self.cookie, self.token = old
        self.denied()
        self.cookie, self.token = current
        for path in ("/auth/logout", "/compare", "/export"):
            self.call(path, 403, {}, headers={"X-Private-CSRF": old[1]})
        reply, result = self.call("/auth/logout", body={})
        self.assertFalse(result["authenticated"])
        self.assertTrue("Max-Age=0" in reply.getheader("Set-Cookie"))
        self.denied()

    def test_late_result_cannot_pass_revocation(self):
        self.login()
        sid = self.cookie.split("=")[1]

        def revoke_during_read(*args, **kwargs):
            self.server.auth.logout(sid, self.token)
            return {"items": [{"code": "cn_m1_yoy"}]}

        with patch.object(Repository, "get_overview", revoke_during_read):
            self.call("/overview", 401)

    def test_owner_required_on_login_and_subsequent_reads(self):
        self.login()
        path = self.config / "auth.json"
        original = json.loads(path.read_bytes())
        self.addCleanup(atomic_json, path, original)
        atomic_json(path, dict(original, role="member"))
        self.call("/catalog", 403)
        self.cookie = self.token = ""
        self.challenge()
        self.call("/auth/login", 403, {"password": self.password})
        self.denied()

    def test_idle_and_absolute_expiration(self):
        # Patch the auth module clock only, leaving network timeouts untouched.
        with patch("auth.time") as clock:
            clock.monotonic.return_value = 0
            session = self.login()
            self.assertEqual((session["idleTimeout"], session["absoluteTimeout"]), (900, 28800))
            clock.monotonic.return_value = 900
            self.denied()
            self.token = self.cookie = ""
            self.login()
            self.server.auth.idle_timeout = 20000
            clock.monotonic.return_value = 900 + 19000
            self.assertEqual(self.call("/auth/session")[1]["absoluteRemaining"], 9800)
            # Background GET /auth/session MUST NOT extend idle timeout (A08).
            clock.monotonic.return_value = 900 + 19999
            self.assertTrue(self.call("/auth/session")[1]["authenticated"])
            clock.monotonic.return_value = 900 + 20000
            self.denied()
            # Re-login and verify absolute 8-hour ceiling even with continuous activity.
            self.token = self.cookie = ""
            clock.monotonic.return_value = 900
            self.login()
            clock.monotonic.return_value = 900 + 19000
            self.call("/overview")
            clock.monotonic.return_value = 900 + 28800
            self.denied()

    def test_sliding_limit_and_private_logs(self):
        log = io.StringIO()
        with redirect_stderr(log), redirect_stdout(log), patch("auth.time") as clock:
            clock.monotonic.return_value = 100
            self.challenge()
            for index in range(5):
                clock.monotonic.return_value = 100 + index
                self.call("/auth/login", 401, {"password": secrets.token_hex()})
            response, _ = self.call("/auth/login", 429, {"password": self.password})
            self.assertEqual(response.getheader("Retry-After"), "56")
            clock.monotonic.return_value = 160
            self.login()
            with patch.object(Repository, "list_catalog", side_effect=RuntimeError(self.password)):
                self.call("/catalog", 503)
        self.assertTrue(log.getvalue() == "")

    def test_headers_payloads_and_validation(self):
        self.challenge()
        data = {"password": self.password}
        self.call("/health", 403, headers={"Host": "localhost"})
        self.call("/auth/login", 403, data, headers={"Origin": "null"})
        self.call("/auth/login", 403, data, headers={"Sec-Fetch-Site": "cross-site"})
        self.call("/auth/login", 415, data, headers={"Content-Type": "text/plain"})
        self.call("/auth/login", 400, data, headers={"Transfer-Encoding": "chunked"})
        self.call("/auth/login", 413, b"x" * 8193)
        self.call("/auth/login", 400, b'{"a":1,"a":2}')
        self.call("/auth/login", 400, b"[]")
        self.call("/auth/login", 400, {"password": self.password, "role": "owner"})
        self.call("/auth/login", 405)
        self.call("/overview", 501, method="OPTIONS")
        self.login()
        for query in ("/catalog?sql=x", "/catalog?q=a&q=b", "/series?code=a&limit=0",
                      "/overview?month=2001-13", "/series?code=%27", "/topic?topic=no_topic"):
            self.call(query, 400)
        self.call("/series?code=does_not_exist", 404)
        for args in ({"codes": []}, {"codes": ["cn_m1_yoy"] * 9}, {"codes": "cn_m1_yoy"},
                     {"codes": ["cn_m1_yoy"], "normalize": 1}, {"codes": ["cn_m1_yoy"], "sql": ""}):
            self.call("/compare", 400, args)

    def test_https_fixed_origin_and_secure_cookie(self):
        self.start(origin="https://research.example.invalid")
        self.login()
        self.call("/catalog", 403, headers={"Origin": "https://example.invalid"})
        self.call("/health", 403, headers={"Host": "localhost", "X-Forwarded-Host": self.server.host})
        self.start(secure_cookie=True)
        self.cookie = self.token = ""
        self.login()

    def test_health_data_and_export(self):
        with patch("snapshot_checks.digest") as digest, patch("sqlite3.connect") as connect:
            self.assertEqual(self.call("/health")[1], {
                "service": "macro-private-v3", "configured": True, "authConfigured": True, "snapshotReady": True,
            })
            digest.assert_not_called()
            connect.assert_not_called()
        self.login()
        self.assertEqual(len(self.call("/overview")[1]["items"]), 16)
        self.assertEqual(len(self.call("/catalog?kind=raw")[1]["items"]), 94)
        self.assertEqual(len(self.call("/catalog?kind=derived")[1]["items"]), 24)
        self.assertEqual(self.call("/series?code=cn_m1_yoy&limit=1")[1]["stats"]["latest"], 0)
        self.call("/topic?topic=business_cycle")
        query = {"codes": ["cn_m1_yoy", "cn_m2_yoy"], "align": "monthly_eom"}
        self.call("/compare", body=query)
        res, data = self.call("/export", body=query)
        self.assertTrue(data.startswith("# macro-finance-private-v3 "))
        self.assertIn("attachment", res.getheader("Content-Disposition"))

    def test_disabled_service_still_serves_public_assets(self):
        self.start(configured=False)
        self.assertEqual(self.call("/health")[1], {
            "service": "macro-private-v3", "configured": False, "authConfigured": False, "snapshotReady": False,
        })
        self.call("/auth/session", 503)
        self.call("/catalog", 503)
        self.assertEqual(self.call("/official/index.json", static=True)[1], {"public": True})

    def test_static_rejects_links_even_with_an_allowed_name(self):
        # Both files are synthetic. A link with a valid extension is still disallowed.
        asset = self.static / "official" / "status.json"
        os.link(self.static / "official" / "index.json", asset)
        self.addCleanup(asset.unlink)
        self.call("/official/status.json", 404, static=True)
        folder = self.static / "datasets"
        folder.mkdir()
        self.addCleanup(folder.rmdir)
        sentinel = folder / "observations.csv"
        sentinel.touch()
        self.addCleanup(sentinel.unlink)
        self.call("/datasets/observations.csv", 404, static=True)

    def test_private_static_route_serves_only_the_two_shell_files(self):
        # Put files on disk so a missing file cannot accidentally satisfy a denial test.
        folder = self.static / "private"
        folder.mkdir()
        self.addCleanup(folder.rmdir)
        for name in ("index.html", "index.txt", "404.html", "404.txt", "data.csv", "data.zip",
                     "data.sqlite", "data.sqlite3", "data.db", "auth.json", "state.json",
                     "totp-step.json", "config.json", ".env"):
            path = folder / name
            path.write_bytes(b"shell")
            self.addCleanup(path.unlink)
            expected = 200 if name in ("index.html", "index.txt") else 404
            self.call("/private/" + name, expected, static=True)
        self.assertEqual(self.call("/private/", static=True)[1], "shell")
        for route in ("/private/%34%30%34.html", "/private/../index.html", "/private%5cindex.html"):
            self.call(route, 404, static=True)
        other = self.static / "datasets"
        other.mkdir()
        self.addCleanup(other.rmdir)
        stray = other / "extra.csv"
        stray.touch()
        self.addCleanup(stray.unlink)
        self.call("/datasets/extra.csv", 404, static=True)

    def test_public_site_zero_reads_and_missing_snapshot(self):
        self.login()
        moved = self.root / "unmounted"
        self.snapshot.rename(moved)
        self.addCleanup(moved.rename, self.snapshot)
        with patch.object(self.server.snapshots, "active_dir") as active, \
                patch.object(self.server.auth, "_profile") as profile, patch("sqlite3.connect") as connect:
            for path in ("/", "/workbench/", "/knowledge/", "/sandbox/", "/data/"):
                self.assertEqual(self.call(path, static=True)[1], "public")
            self.assertEqual(self.call("/official/index.json", static=True)[1], {"public": True})
            for path in ("/api/public/search", "/state.json", "/auth.json", "/choice.sqlite3",
                         "/catalog.csv", "/%2e%2e/config/auth.json", "/%5c..%5c", "/out/index.html",
                         "/_next/static/../auth.json", "/.env", "/index.html:secret", "/api/private%2Fcatalog"):
                self.call(path, 404, static=True)
            active.assert_not_called()
            profile.assert_not_called()
            connect.assert_not_called()
        self.assertFalse(self.call("/health")[1]["snapshotReady"])
        self.call("/overview", 503)
