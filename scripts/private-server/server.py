"""Single-process loopback gateway for the exported site and owner-only JSON/CSV."""
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
from pathlib import Path
import re
from threading import BoundedSemaphore
from urllib.parse import parse_qsl, unquote, urlsplit

from auth import Auth, AuthError
import paths
from repository import Repository
from snapshot_manager import SnapshotManager


PREFIX = "/api/private"
SID, PRE = "macro_private_sid", "macro_private_pre"
MAX_BODY = 8192
JSON = "application/json; charset=utf-8"
CSV = "text/csv; charset=utf-8"
PROTECTED = {
    "/overview", "/catalog", "/series", "/topic", "/compare", "/export",
    "/auth/logout", "/auth/change-password",
}
PUBLIC_DATASETS = frozenset(f"datasets/{name}.csv" for name in (
    "china_credit_macro_monthly", "fed_balance_sheet_liquidity_monthly",
    "fx_carry_volatility_monthly", "g3_policy_inflation_quarterly",
    "global_liquidity_em_monthly", "us_cn_rates_fx_monthly",
))
POST_ROUTES = {
    "/auth/login", "/auth/logout", "/auth/activate", "/auth/change-password",
    "/compare", "/export",
}
TYPES = {".html": "text/html; charset=utf-8", ".txt": "text/plain; charset=utf-8",
         ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
         ".csv": CSV, ".json": JSON}


def _export_root(directory: Path) -> Path:
    root = paths.PROJECT_ROOT.resolve() / "out"
    if directory.resolve() != root or not root.is_dir() or root.resolve() != root:
        raise ValueError("静态目录必须是本项目的 out")
    return root


def _static_file(root: Path | None, route: str) -> Path:
    if not root or not route.startswith("/") or "//" in route:
        raise AuthError(404)
    parts = route.strip("/").split("/") if route.strip("/") else []
    if any(not re.fullmatch(r"[a-zA-Z0-9_\[\]-][a-zA-Z0-9_.\[\]-]*", p) or
           p.endswith(".") or ".." in p for p in parts):
        raise AuthError(404)
    if not parts or "." not in parts[-1]:
        parts.append("index.html")
    path = root.joinpath(*parts)
    # Limit serving to the public Next export and known public data subtrees.
    rel = "/".join(parts)
    allowed = (
        rel in {"private/index.html", "private/index.txt"}
        or re.fullmatch(r"(?:(?:404|data|sandbox|workbench|knowledge(?:/[a-z0-9-]+)*)/)?"
                     r"(?:index|404)\.(?:html|txt)", rel)
        or rel == "workers/pyodide-worker.js"
        or (rel.startswith("_next/static/") and path.suffix in {".js", ".css", ".woff", ".woff2", ".ttf"})
        or rel in PUBLIC_DATASETS
        or re.fullmatch(r"official/(?:index|status)\.json", rel)
        or re.fullmatch(r"official/snapshots/[a-zA-Z0-9_-]+/(?:manifest\.json|quality\.json|"
                        r"cn_vintages\.csv|us/ust_(?:coverage|daily|monthly)\.csv)", rel)
    )
    if not allowed or path.resolve() != path or not paths.standalone(path):
        raise AuthError(404)
    return path


def _origin(value: str) -> str:
    parsed = urlsplit(value)
    if (not re.fullmatch(r"https://[a-z0-9.-]+(?::[0-9]+)?", value) or
            not parsed.hostname or parsed.port == 0):
        raise ValueError("反代来源须为确切的 HTTPS 源")
    return parsed.netloc


def _valid_credential_fields(params: dict, required: set[str]) -> bool:
    if set(params) != required:
        return False
    for val in params.values():
        if type(val) is not str or not 1 <= len(val) <= 128 or "\0" in val:
            return False
        try:
            val.encode("utf-8")
        except UnicodeError:
            return False
    return True


def _load_proxy_secret(path: Path | None) -> str:
    if path is None:
        return ""
    file = Path(path)
    if not file.is_absolute() or not paths.standalone(file) or file.stat().st_size > 1024:
        raise ValueError("代理校验密钥文件须为独立绝对路径且大小合规")
    secret = file.read_text(encoding="utf-8").strip()
    if len(secret) < 32 or not secret.isascii():
        raise ValueError("代理校验密钥须为至少 32 位 ASCII 字符串")
    return secret


class PrivateServer(ThreadingHTTPServer):
    """Bind only IPv4 loopback, including when a fixed HTTPS origin is configured."""
    allow_reuse_address = False

    def __init__(self, config_dir: Path | None, port: int = 0, *, static_dir: Path | None = None,
                 origin: str | None = None, secure_cookie: bool = False, strict: bool = True,
                 trust_proxy: bool = False, proxy_secret_file: Path | None = None):
        self.static_dir = _export_root(Path(static_dir)) if static_dir else None
        self.snapshots = SnapshotManager(config_dir, strict=strict) if config_dir else None
        self.secure_cookie = secure_cookie or bool(origin)
        self.trust_proxy = bool(trust_proxy and origin)
        self.proxy_secret = _load_proxy_secret(proxy_secret_file)
        self._slots = BoundedSemaphore(24)
        host = _origin(origin) if origin else None
        super().__init__(("127.0.0.1", port), Handler)
        self.host = host or f"127.0.0.1:{self.server_port}"
        self.origin = origin or "http://" + self.host
        self.auth = Auth(config_dir, host=self.host) if config_dir else None

    def server_bind(self):
        # Avoid the default reverse DNS lookup.
        self.socket.bind(self.server_address)
        self.server_address = self.socket.getsockname()
        self.server_name, self.server_port = self.server_address

    def process_request(self, request, client_address):
        if not self._slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            request.settimeout(10)
            super().process_request(request, client_address)
        except BaseException:
            self._slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._slots.release()

    def server_close(self):
        super().server_close()
        if self.auth:
            self.auth.clear()

    def handle_error(self, request, client_address):
        # No request line, headers, exceptions or caller data in logs.
        pass

    def health(self) -> dict:
        # Anonymous probes never hash or open a database. Strong validation
        # occurs only behind the owner gate.
        ready = bool(self.snapshots and self.snapshots.ready())
        auth = bool(self.auth and self.auth.configured())
        payload = {"service": "macro-private-v3", "configured": bool(self.snapshots),
                   "authConfigured": auth, "snapshotReady": ready}
        if self.auth and not auth and self.auth.activation_active():
            payload["activationRequired"] = True
        return payload


def _unique(pairs: list) -> dict:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise AuthError(400)
    return result


def _fields(params: dict, allowed: set, required=()):
    if params.keys() - allowed or any(k not in params for k in required):
        raise AuthError(400)


def _query(repo: Repository, route: str, params: dict):
    if route == "/overview":
        _fields(params, {"month"})
        return repo.get_overview(**params)
    if route == "/catalog":
        _fields(params, {"kind", "topic", "frequency", "q", "batch"})
        return repo.list_catalog(**params)
    if route == "/series":
        _fields(params, {"code", "start", "end", "limit", "cutoffMode"}, ("code",))
        if "limit" in params:
            if not re.fullmatch(r"[1-9][0-9]{0,4}", params["limit"]):
                raise AuthError(400)
            params["limit"] = int(params["limit"])
        return repo.get_series_detail(**params)
    if route == "/topic":
        _fields(params, {"topic"}, ("topic",))
        return repo.get_topic_bundle(params["topic"])
    if route in ("/compare", "/export"):
        allowed = {"codes", "start", "end", "align", "eomMode", "excludeIncompleteMonth",
                   "normalize", "transform", "baseMode", "basePeriod", "cutoffMode"}
        _fields(params, allowed, ("codes",))
        codes = params["codes"]
        if (not isinstance(codes, list) or not 1 <= len(codes) <= 8
                or any(not isinstance(c, str) or not c or len(c) > 128 for c in codes)
                or len(set(codes)) != len(codes)
                or any(k in params and not isinstance(params[k], str)
                       for k in ("start", "end", "align", "transform", "baseMode", "basePeriod", "eomMode", "cutoffMode"))
                or type(params.get("normalize", False)) is not bool
                or type(params.get("excludeIncompleteMonth", False)) is not bool):
            raise AuthError(400)
        if route == "/export":
            return repo.export_series_csv(**params)
        return repo.compare_series(**params)
    raise AuthError(404)


class Handler(BaseHTTPRequestHandler):
    server: PrivateServer

    def log_message(self, *args):
        pass

    def send_error(self, code, *args, **kwargs):
        # BaseHTTPRequestHandler can reject a request before dispatch.
        self._reply(code, {"error": HTTPStatus(code).phrase})

    def _reply(self, status, data, mime=JSON, *, cookie=None, cookies=None, retry=None, api=True):
        if status == 204:
            body = b""
        elif mime == JSON and not isinstance(data, bytes):
            body = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
        elif isinstance(data, str):
            body = data.encode()
        else:
            body = data
        self.send_response_only(status)
        if status != 204:
            self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "private, no-store, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        if api:
            self.send_header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
        all_cookies = list(cookies or [])
        if cookie:
            all_cookies.append(cookie)
        for name, value in all_cookies:
            attributes = "; HttpOnly; SameSite=Strict; Path=" + PREFIX
            if self.server.secure_cookie:
                attributes += "; Secure"
            if not value:
                attributes += "; Max-Age=0"
            elif name == PRE:
                attributes += "; Max-Age=300"
            self.send_header("Set-Cookie", name + "=" + value + attributes)
        if retry:
            self.send_header("Retry-After", str(retry))
        if mime == CSV and self.path == PREFIX + "/export":
            self.send_header("Content-Disposition", 'attachment; filename="macro-private-v3.csv"')
        self.send_header("Connection", "close")
        self.close_connection = True
        self.end_headers()
        if self.command != "HEAD" and body:
            self.wfile.write(body)

    def _cookie(self, name):
        matches = []
        for line in self.headers.get_all("Cookie", []):
            for pair in line.split(";"):
                key, _, value = pair.strip().partition("=")
                if key == name:
                    matches.append(value)
        if len(matches) > 1:
            raise AuthError(400)
        return matches[0] if matches else ""

    def _read_body(self):
        if "Transfer-Encoding" in self.headers or "Content-Encoding" in self.headers:
            raise AuthError(400)
        lengths = self.headers.get_all("Content-Length", [])
        if self.command != "POST":
            if lengths not in ([], ["0"]):
                raise AuthError(400)
            return b""
        if len(lengths) != 1 or not re.fullmatch("[0-9]{1,10}", lengths[0]):
            raise AuthError(400)
        n = int(lengths[0])
        if n > MAX_BODY:
            raise AuthError(413)
        if (len(self.headers.get_all("Content-Type", [])) != 1 or not re.fullmatch(
                r"application/json(?:;\s*charset=utf-8)?", self.headers["Content-Type"], re.I)):
            raise AuthError(415)
        raw = self.rfile.read(n)
        if len(raw) != n:
            raise AuthError(400)
        return raw

    def _dispatch(self):
        server = self.server
        post = self.command == "POST"
        if self.headers.get_all("Host") != [server.host]:
            raise AuthError(403)
        if server.proxy_secret:
            supplied = self.headers.get_all("X-Macro-Tunnel-Secret", [])
            if len(supplied) != 1 or not supplied[0].isascii() or not hmac.compare_digest(server.proxy_secret, supplied[0]):
                raise AuthError(403)
        if server.trust_proxy and self.headers.get_all("X-Forwarded-Proto", []) != ["https"]:
            raise AuthError(400)
        origins = self.headers.get_all("Origin", [])
        if (post or origins) and origins != [server.origin]:
            raise AuthError(403)
        if (len(self.path) > 4096 or not self.path.startswith("/")
                or self.raw_requestline.split()[1].startswith(b"//") or "#" in self.path):
            raise AuthError(400)
        path, _, query = self.path.partition("?")
        raw = self._read_body()
        if not path.startswith(PREFIX + "/"):
            if post:
                raise AuthError(404)
            target = _static_file(server.static_dir, unquote(path, errors="strict"))
            return self._reply(200, target.read_bytes(), TYPES[target.suffix], api=False)
        if self.headers.get_all("Sec-Fetch-Site", []) not in ([], ["same-origin"], ["none"]):
            raise AuthError(403)
        route = path[len(PREFIX):]
        if self.command == "HEAD" or post != (route in POST_ROUTES):
            raise AuthError(405)
        if route not in PROTECTED | {"/health", "/auth/login", "/auth/session", "/auth/activate"}:
            raise AuthError(404)
        if query and (post or route in ("/health", "/auth/session")):
            raise AuthError(400)
        if route == "/health":
            return self._reply(200, server.health())
        auth = server.auth
        if not auth:
            raise AuthError(503)
        sid, pre = self._cookie(SID), self._cookie(PRE)
        if route == "/auth/session":
            session, challenge = auth.describe_or_challenge(sid, pre)
            return self._reply(200, session, cookie=(PRE, challenge) if challenge else None)
        tokens = self.headers.get_all("X-Private-CSRF", [])
        csrf = tokens[0] if len(tokens) == 1 else ""
        if route in PROTECTED:
            auth.require(sid, csrf if post else None, touch=route not in ("/auth/logout", "/auth/change-password"))
        if post:
            params = json.loads(raw.decode(), object_pairs_hook=_unique)
            if not isinstance(params, dict):
                raise AuthError(400)
        else:
            params = _unique(parse_qsl(query, keep_blank_values=True, strict_parsing=True,
                                       errors="strict", max_num_fields=6))
            if any(not v or len(v) > 200 for v in params.values()):
                raise AuthError(400)
        if route == "/auth/activate":
            if not _valid_credential_fields(params, {"initialPassword", "activationCode", "newPassword", "confirmPassword"}):
                raise AuthError(400)
            auth.activate(sid, pre, csrf, params["initialPassword"], params["activationCode"],
                          params["newPassword"], params["confirmPassword"])
            return self._reply(204, b"", cookies=[(SID, ""), (PRE, "")])
        if route == "/auth/change-password":
            if not _valid_credential_fields(params, {"currentPassword", "newPassword", "confirmPassword"}):
                raise AuthError(400)
            auth.change_password(sid, csrf, params["currentPassword"], params["newPassword"], params["confirmPassword"])
            return self._reply(204, b"", cookies=[(SID, ""), (PRE, "")])
        if route == "/auth/login":
            _fields(params, {"password", "totp"}, ("password",))
            password, otp = params["password"], params.get("totp", "")
            if (not isinstance(password, str) or not 1 <= len(password) <= 256
                    or not isinstance(otp, str) or len(otp) > 32):
                raise AuthError(400)
            session, new_sid = auth.login(sid, pre, csrf, password, otp)
            return self._reply(200, session, cookie=(SID, new_sid))
        if route == "/auth/logout":
            _fields(params, set())
            auth.logout(sid, csrf)
            return self._reply(200, {"authenticated": False}, cookie=(SID, ""))
        directory = server.snapshots.active_dir()
        if not directory:
            raise AuthError(503)
        with Repository(directory) as repo:
            result = _query(repo, route, params)
        # A logout, password change, role change or expiration during a query invalidates its result.
        auth.require(sid, touch=False)
        self._reply(200, result, CSV if route == "/export" else JSON)

    def do_GET(self):
        try:
            self._dispatch()
        except AuthError as error:
            self._reply(error.status, {"error": error.code or HTTPStatus(error.status).phrase},
                        retry=error.retry_after)
        except (ValueError, RecursionError):
            self.send_error(400)
        except KeyError:
            self.send_error(404)
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception:
            self.send_error(503)

    do_POST = do_HEAD = do_GET
