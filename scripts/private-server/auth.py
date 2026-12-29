"""Single-owner auth with first-use web activation, web password change, and all-device revocation."""
import base64
from collections import deque
from dataclasses import dataclass
import hashlib
import hmac
import json
import math
from pathlib import Path
import re
import secrets
import shutil
import subprocess
from threading import RLock
import time

from paths import atomic_json, private_dir, standalone


ACTIVATION_WINDOW = 24 * 60 * 60
MAX_CONCURRENT_SESSIONS = 16
CODE_RE = re.compile(r"^[a-zA-Z0-9_-]{32}$")
PHC_RE = re.compile(
    r"^\$argon2id\$v=19\$m=([0-9]+),t=([0-9]+),p=([0-9]+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$"
)
# Representative subset of very common long passwords/phrases rejected alongside numeric-only checks.
COMMON_WEAK_PASSWORDS = frozenset({
    "passwordpassword", "123456789012345", "1234567890123456", "qwertyuiopasdfg",
    "macro-finance-hub", "macrofinancehub", "correcthorsebatterystaple",
    "administrator123", "changemeplease123", "aaaaaaaaaaaaaaaa",
})


class AuthError(Exception):
    def __init__(self, status: int, retry_after: int | None = None, code: str = ""):
        super().__init__(status)
        self.status = status
        self.retry_after = retry_after
        self.code = code


def _derive(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**17, r=8, p=1,
                          maxmem=256 * 1024**2, dklen=32)


def _b64_nopad(text: str) -> bytes:
    pad = "=" * ((4 - len(text) % 4) % 4)
    return base64.b64decode(text + pad, validate=True)


def parse_argon2id_phc(encoded: str) -> tuple[int, int, int, bytes, bytes]:
    """Validate PHC Argon2id parameters matching V4.1 stage_activation bounds."""
    if not isinstance(encoded, str) or not 10 < len(encoded) < 512:
        raise ValueError("Invalid verifier length")
    match = PHC_RE.fullmatch(encoded)
    if not match:
        raise ValueError("Invalid Argon2id PHC format")
    memory_cost, time_cost, parallelism = int(match[1]), int(match[2]), int(match[3])
    salt = _b64_nopad(match[4])
    digest = _b64_nopad(match[5])
    if not (19456 <= memory_cost <= 131072 and 2 <= time_cost <= 6
            and 1 <= parallelism <= 8 and len(salt) >= 16 and len(digest) >= 32):
        raise ValueError("Argon2id parameters out of policy bounds")
    return memory_cost, time_cost, parallelism, salt, digest


def verify_argon2id(encoded: str, message: str) -> bool:
    """Verify an Argon2id PHC string using argon2-cffi, or Node >= 24 crypto.argon2Sync over stdin."""
    try:
        memory_cost, time_cost, parallelism, salt, digest = parse_argon2id_phc(encoded)
    except ValueError:
        return False
    try:
        from argon2 import PasswordHasher
        from argon2.exceptions import InvalidHashError, VerificationError
        try:
            return bool(PasswordHasher().verify(encoded, message))
        except (VerificationError, InvalidHashError, ValueError):
            return False
    except ImportError:
        pass
    node = shutil.which("node")
    if not node:
        return False
    script = (
        "const c=require('crypto'),fs=require('fs');"
        "if(typeof c.argon2Sync!=='function')process.exit(2);"
        "const d=JSON.parse(fs.readFileSync(0,'utf8'));"
        "const actual=c.argon2Sync('argon2id',{"
        "message:Buffer.from(d.m,'utf8'),nonce:Buffer.from(d.s,'base64'),"
        "parallelism:d.p,tagLength:d.l,memory:d.k,passes:d.t});"
        "const exp=Buffer.from(d.e,'base64');"
        "process.stdout.write(actual.length===exp.length&&c.timingSafeEqual(actual,exp)?'1':'0');"
    )
    payload = json.dumps({
        "m": message, "s": base64.b64encode(salt).decode("ascii"),
        "e": base64.b64encode(digest).decode("ascii"),
        "k": memory_cost, "t": time_cost, "p": parallelism, "l": len(digest),
    })
    try:
        proc = subprocess.run(
            [node, "-e", script], input=payload, capture_output=True, text=True, timeout=15,
        )
        return proc.returncode == 0 and proc.stdout == "1"
    except (OSError, subprocess.SubprocessError):
        return False


def validate_new_password(new_password: str, confirm_password: str, previous: str,
                          activation_code: str = "") -> None:
    """Enforce V4.1 web password policy: 15-128 Unicode codepoints, non-weak, confirmed."""
    for value in (new_password, confirm_password):
        if type(value) is not str or "\0" in value:
            raise AuthError(400, code="invalid_fields")
        try:
            value.encode("utf-8")
        except UnicodeError:
            raise AuthError(400, code="invalid_fields") from None
    if new_password != confirm_password:
        raise AuthError(400, code="password_mismatch")
    if (not 15 <= len(new_password) <= 128 or not new_password.strip()
            or new_password == previous
            or (activation_code and new_password == activation_code)
            or new_password.isdigit()
            or len(set(new_password)) < 4
            or new_password.strip().lower() in COMMON_WEAK_PASSWORDS):
        raise AuthError(400, code="password_policy")


def load_activation_config(path: Path, expected_host: str) -> str:
    """Validate an absolute first-use verifier JSON file and return its Argon2id verifier."""
    try:
        file = Path(path)
        if not file.is_absolute() or not standalone(file) or file.stat().st_size > 2048:
            raise ValueError("Invalid verifier path or size")
        cfg = json.loads(file.read_text(encoding="utf-8-sig"))
        if (type(cfg) is not dict or set(cfg) != {"version", "host", "verifier"}
                or cfg["version"] != 1 or cfg["host"] != expected_host):
            raise ValueError("Invalid host or setup verifier file")
        parse_argon2id_phc(cfg["verifier"])
        return cfg["verifier"]
    except (ValueError, TypeError, KeyError, OSError, UnicodeError) as exc:
        raise ValueError("Invalid host or setup verifier file.") from exc


def stage_activation(config_dir: Path, verifier_file: Path, expected_host: str, *,
                     renew_expired: bool = False) -> dict:
    """One-time deployment task opening a 24-hour first-use activation window on a fresh site."""
    directory = private_dir(config_dir)
    if not expected_host or not isinstance(expected_host, str):
        raise ValueError("Invalid host or setup verifier file.")
    verifier = load_activation_config(verifier_file, expected_host)
    if (directory / "auth.json").exists():
        raise ValueError("Owner exists. Preserve the account and use normal login.")
    now_wall = int(time.time())
    state_path = directory / "activation.json"
    existing = None
    if state_path.exists():
        if not standalone(state_path) or state_path.stat().st_size > 4096:
            raise ValueError("Setup is already armed, expired or closed. No change.")
        existing = json.loads(state_path.read_text(encoding="utf-8"))
        if (existing.get("consumed") is not None
                or existing.get("host") != expected_host
                or now_wall < int(existing.get("expires", 0))
                or not renew_expired):
            raise ValueError("Setup is already armed, expired or closed. No change.")
    elif renew_expired:
        raise ValueError("No expired window here.")
    record = {
        "version": 1,
        "host": expected_host,
        "started": now_wall,
        "expires": now_wall + ACTIVATION_WINDOW,
        "consumed": None,
        "verifier": verifier,
    }
    atomic_json(state_path, record, replace=True)
    return {"host": expected_host, "started": now_wall, "expires": now_wall + ACTIVATION_WINDOW}


def init_auth(config_dir: Path, password: str, *, totp: bool = False) -> str | None:
    """Create an owner once. Only the interactive caller receives the enrollment key."""
    directory = private_dir(config_dir)
    if not 15 <= len(password) <= 256 or not password.strip():
        raise ValueError("请输入 15 至 256 个字符的独立口令")
    salt = secrets.token_bytes(16)
    key = base64.b32encode(secrets.token_bytes(20)).decode("ascii") if totp else None
    atomic_json(directory / "auth.json", {
        "version": 1, "role": "owner", "salt": salt.hex(),
        "scrypt": _derive(password, salt).hex(), "totp": key,
    }, replace=False)
    return key


def totp_code(key: str, step: int) -> str:
    """RFC 6238, 30-second step number, HMAC-SHA1, six digits."""
    mac = hmac.digest(base64.b32decode(key), step.to_bytes(8, "big"), "sha1")
    offset = mac[-1] & 15
    number = int.from_bytes(mac[offset:offset + 4], "big") & 0x7fffffff
    return f"{number % 1_000_000:06d}"


def _equal(expected: str, supplied: str) -> bool:
    return isinstance(supplied, str) and supplied.isascii() and hmac.compare_digest(expected, supplied)


@dataclass(repr=False)
class Session:
    csrf: str
    issued: float
    touched: float
    profile_id: bytes


class Auth:
    def __init__(self, config_dir: Path, *, host: str = "", idle_timeout: int = 900,
                 absolute_timeout: int = 28800, window: int = 60, max_failures: int = 5):
        self.directory = private_dir(config_dir)
        self.host = host
        self.idle_timeout, self.absolute_timeout = idle_timeout, absolute_timeout
        self.window, self.max_failures = window, max_failures
        self._sessions: dict[str, Session] = {}
        self._challenges: dict[str, tuple[str, float]] = {}
        self._failures: deque[float] = deque()
        # Also serializes scrypt/argon2, throttle decisions, activation, and OTP consumption.
        self._lock = RLock()

    def _profile(self):
        try:
            path = self.directory / "auth.json"
            if not standalone(path) or path.stat().st_size > 4096:
                raise AuthError(503)
            raw = path.read_bytes()
            profile = json.loads(raw)
            if (profile["version"] != 1 or not isinstance(profile["role"], str)
                    or len(bytes.fromhex(profile["salt"])) != 16
                    or len(bytes.fromhex(profile["scrypt"])) != 32
                    or (profile["totp"] is not None and
                        len(base64.b32decode(profile["totp"])) != 20)):
                raise AuthError(503)
            return profile, hashlib.sha256(raw).digest()
        except (KeyError, TypeError, ValueError, OSError, RecursionError):
            raise AuthError(503) from None

    def _activation_record(self) -> dict | None:
        try:
            path = self.directory / "activation.json"
            if not standalone(path) or path.stat().st_size > 4096:
                return None
            record = json.loads(path.read_bytes())
            if (type(record) is not dict or record.get("version") != 1
                    or not isinstance(record.get("host"), str)
                    or not isinstance(record.get("started"), int)
                    or not isinstance(record.get("expires"), int)
                    or (record.get("consumed") is not None and not isinstance(record.get("consumed"), int))
                    or not isinstance(record.get("verifier"), str)):
                return None
            return record
        except (ValueError, OSError, RecursionError):
            return None

    def activation_active(self, now_wall: int | None = None) -> bool:
        if (self.directory / "auth.json").exists():
            return False
        record = self._activation_record()
        if not record or not self.host:
            return False
        t = int(time.time()) if now_wall is None else int(now_wall)
        return (record["host"] == self.host
                and record["consumed"] is None
                and bool(record["verifier"])
                and record["started"] <= t < record["expires"] <= record["started"] + ACTIVATION_WINDOW)

    def _seal_activation(self, now_wall: int) -> None:
        existing = self._activation_record()
        started = existing["started"] if existing else now_wall
        expires = existing["expires"] if existing else now_wall
        host = existing["host"] if existing else (self.host or "sealed")
        atomic_json(self.directory / "activation.json", {
            "version": 1, "host": host, "started": started, "expires": expires,
            "consumed": now_wall, "verifier": "",
        }, replace=True)

    def configured(self) -> bool:
        try:
            self._profile()
            return True
        except AuthError:
            return False

    def _expired(self, session: Session, now: float) -> bool:
        return (now - session.touched >= self.idle_timeout or
                now - session.issued >= self.absolute_timeout)

    def _describe(self, session: Session, now: float | None = None) -> dict:
        # Reloading or polling the UI must not extend idle or absolute lifetime.
        current = time.monotonic() if now is None else now
        abs_rem = max(0.0, self.absolute_timeout - (current - session.issued))
        idle_rem = max(0.0, self.idle_timeout - (current - session.touched))
        expires_in = max(1, math.ceil(min(idle_rem, abs_rem)))
        return {"authenticated": True, "role": "owner", "csrfToken": session.csrf,
                "absoluteRemaining": abs_rem, "expiresIn": expires_in,
                "idleTimeout": self.idle_timeout, "absoluteTimeout": self.absolute_timeout}

    def _check_rate_limit(self, now: float) -> None:
        while self._failures and now - self._failures[0] >= self.window:
            self._failures.popleft()
        if len(self._failures) >= self.max_failures:
            raise AuthError(429, max(1, math.ceil(self._failures[0] + self.window - now)), code="try_later")

    def require(self, sid: str, csrf: str | None = None, *, touch: bool = True) -> Session:
        with self._lock:
            session = self._sessions.get(sid)
            now = time.monotonic()
            if not session or self._expired(session, now):
                self._sessions.pop(sid, None)
                raise AuthError(401)
            try:
                profile, identity = self._profile()
                if profile["role"] != "owner":
                    raise AuthError(403)
                if identity != session.profile_id:
                    raise AuthError(401)
            except AuthError:
                self._sessions.pop(sid, None)
                raise
            if csrf is not None and not _equal(session.csrf, csrf):
                raise AuthError(403)
            if touch:
                session.touched = now
            return session

    def _issue_challenge(self, pre: str) -> tuple[str, str | None]:
        now = time.monotonic()
        self._challenges = {k: v for k, v in self._challenges.items() if v[1] > now}
        if pre in self._challenges:
            return self._challenges[pre][0], None
        if len(self._challenges) >= 256:
            self._challenges.pop(next(iter(self._challenges)))
        new_pre, token = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        self._challenges[new_pre] = (token, now + 300)
        return token, new_pre

    def describe_or_challenge(self, sid: str, pre: str) -> tuple[dict, str | None]:
        with self._lock:
            if sid:
                try:
                    # Background session check MUST NOT extend idle timeout.
                    session = self.require(sid, touch=False)
                    return self._describe(session, time.monotonic()), None
                except AuthError as error:
                    if error.status != 401:
                        raise
            if self.configured():
                token, new_pre = self._issue_challenge(pre)
                return {"authenticated": False, "csrfToken": token}, new_pre
            if self.activation_active():
                token, new_pre = self._issue_challenge(pre)
                return {"authenticated": False, "csrfToken": token, "activationRequired": True}, new_pre
            raise AuthError(503, code="setup_unavailable")

    def _check_otp(self, key: str, supplied: str) -> int | None:
        step = int(time.time()) // 30
        matches = [n for n in (step - 1, step, step + 1)
                   if n >= 0 and _equal(totp_code(key, n), supplied)]
        if not matches:
            return None
        # Keep only the highest accepted time step across restarts, never the code.
        record = self.directory / "totp-step.json"
        if record.exists():
            if not standalone(record):
                raise AuthError(503)
            if max(matches) <= json.loads(record.read_bytes())["step"]:
                return None
        return max(matches)

    def login(self, sid: str, pre: str, csrf: str, password: str, totp: str = "") -> tuple[dict, str]:
        with self._lock:
            now = time.monotonic()
            if sid in self._sessions and not self._expired(self._sessions[sid], now):
                self.require(sid, csrf, touch=False)
            else:
                token, expiry = self._challenges.get(pre, ("", 0))
                if now >= expiry or not token or not _equal(token, csrf):
                    raise AuthError(403)
            self._check_rate_limit(now)
            # During pending activation (no owner yet), initial password cannot log in.
            if not (self.directory / "auth.json").exists():
                if self.activation_active():
                    self._failures.append(time.monotonic())
                    raise AuthError(401, code="login_failed")
                raise AuthError(503)
            profile, identity = self._profile()
            password_hash = _derive(password, bytes.fromhex(profile["salt"]))
            ok = hmac.compare_digest(bytes.fromhex(profile["scrypt"]), password_hash)
            step = None
            if ok and profile["totp"]:
                step = self._check_otp(profile["totp"], totp)
                ok = step is not None
            if not ok:
                self._failures.append(time.monotonic())
                raise AuthError(401, code="login_failed")
            if profile["role"] != "owner":
                raise AuthError(403)
            if step is not None:
                atomic_json(self.directory / "totp-step.json", {"step": step})
            self._failures.clear()
            # Rotate caller's prior session while permitting concurrent multi-device owner sessions.
            if sid:
                self._sessions.pop(sid, None)
            self._challenges.pop(pre, None)
            if len(self._sessions) >= MAX_CONCURRENT_SESSIONS:
                oldest = min(self._sessions, key=lambda key: self._sessions[key].touched)
                self._sessions.pop(oldest, None)
            new_sid = secrets.token_urlsafe(32)
            now = time.monotonic()
            session = Session(secrets.token_urlsafe(32), now, now, identity)
            self._sessions[new_sid] = session
            return self._describe(session, now), new_sid

    def activate(self, sid: str, pre: str, csrf: str, initial_password: str,
                 activation_code: str, new_password: str, confirm_password: str) -> None:
        """Consume the one-time first-use activation window to create the owner password."""
        with self._lock:
            now_mono = time.monotonic()
            if sid in self._sessions and not self._expired(self._sessions[sid], now_mono):
                raise AuthError(409, code="setup_closed")
            token, expiry = self._challenges.get(pre, ("", 0))
            if now_mono >= expiry or not token or not _equal(token, csrf):
                raise AuthError(403, code="csrf_rejected")
            self._check_rate_limit(now_mono)
            now_wall = int(time.time())
            if (self.directory / "auth.json").exists() or not self.activation_active(now_wall):
                raise AuthError(409, code="setup_closed")
            record = self._activation_record()
            if (not record or not CODE_RE.fullmatch(activation_code)
                    or not verify_argon2id(record["verifier"], initial_password + "\0" + activation_code)):
                self._failures.append(time.monotonic())
                raise AuthError(401, code="activation_failed")
            validate_new_password(new_password, confirm_password, initial_password, activation_code)
            now_wall = int(time.time())
            if (self.directory / "auth.json").exists() or not self.activation_active(now_wall):
                raise AuthError(409, code="setup_closed")
            salt = secrets.token_bytes(16)
            digest = _derive(new_password, salt)
            try:
                atomic_json(self.directory / "auth.json", {
                    "version": 1, "role": "owner", "salt": salt.hex(),
                    "scrypt": digest.hex(), "totp": None,
                }, replace=False)
            except FileExistsError:
                raise AuthError(409, code="setup_closed") from None
            self._seal_activation(now_wall)
            self._failures.clear()
            self._sessions.clear()
            self._challenges.pop(pre, None)

    def change_password(self, sid: str, csrf: str, current_password: str,
                        new_password: str, confirm_password: str) -> None:
        """Verify current password, rotate owner scrypt hash (preserving TOTP), revoke all devices."""
        with self._lock:
            session = self.require(sid, csrf, touch=False)
            now_mono = time.monotonic()
            self._check_rate_limit(now_mono)
            profile, identity = self._profile()
            if profile["role"] != "owner":
                raise AuthError(403, code="not_owner")
            if identity != session.profile_id:
                raise AuthError(401, code="locked")
            password_hash = _derive(current_password, bytes.fromhex(profile["salt"]))
            if not hmac.compare_digest(bytes.fromhex(profile["scrypt"]), password_hash):
                self._failures.append(time.monotonic())
                raise AuthError(401, code="verification_failed")
            validate_new_password(new_password, confirm_password, current_password)
            if sid not in self._sessions or self._expired(self._sessions[sid], time.monotonic()):
                raise AuthError(401, code="locked")
            salt = secrets.token_bytes(16)
            digest = _derive(new_password, salt)
            # Preserve existing role and optional TOTP second factor.
            atomic_json(self.directory / "auth.json", {
                "version": 1, "role": profile["role"], "salt": salt.hex(),
                "scrypt": digest.hex(), "totp": profile["totp"],
            }, replace=True)
            self._seal_activation(int(time.time()))
            self._failures.clear()
            self._sessions.clear()
            self._challenges.clear()

    def logout(self, sid: str, csrf: str) -> None:
        with self._lock:
            self.require(sid, csrf)
            del self._sessions[sid]

    def clear(self) -> None:
        with self._lock:
            self._sessions.clear()
            self._challenges.clear()
