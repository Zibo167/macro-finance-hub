/**
 * D1-backed single-owner auth for Cloudflare Workers:
 * - Web Crypto PBKDF2-HMAC-SHA256 (100,000 iterations, constant-time verify)
 * - First-use 24h web activation (single-use, host-bound, no auto-login)
 * - Web password change with immediate global all-device revocation
 * - Multi-device concurrent sessions (up to 16), idle 15m / absolute 8h timeout
 * - Sliding-window rate limit (5 failures / 60s -> 429 Retry-After)
 * - Optional RFC 6238 TOTP preservation
 */

export const ACTIVATION_WINDOW_SEC = 24 * 60 * 60;
export const PBKDF2_ITERATIONS = 100000;
const MAX_CONCURRENT_SESSIONS = 16;
const CODE_RE = /^[a-zA-Z0-9_-]{32}$/;

const COMMON_WEAK_PASSWORDS = new Set([
  "passwordpassword",
  "123456789012345",
  "1234567890123456",
  "qwertyuiopasdfg",
  "macro-finance-hub",
  "macrofinancehub",
  "correcthorsebatterystaple",
  "administrator123",
  "changemeplease123",
  "aaaaaaaaaaaaaaaa",
]);

export class AuthError extends Error {
  constructor(status, retryAfter = null, code = "") {
    super(code || String(status));
    this.status = status;
    this.retryAfter = retryAfter;
    this.code = code;
  }
}

const enc = new TextEncoder();

function toHex(bytes) {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function fromHex(hex) {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function randomToken(bytesLen = 32) {
  const buf = new Uint8Array(bytesLen);
  crypto.getRandomValues(buf);
  let binary = "";
  for (const b of buf) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomHex(bytesLen = 16) {
  const buf = new Uint8Array(bytesLen);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

export function safeEqualBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  if (typeof crypto.subtle?.timingSafeEqual === "function") {
    return crypto.subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function safeEqualAscii(expected, supplied) {
  if (typeof expected !== "string" || typeof supplied !== "string") return false;
  // Reject non-ASCII tokens
  if (/[^\x00-\x7f]/.test(supplied)) return false;
  return safeEqualBytes(enc.encode(expected), enc.encode(supplied));
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return toHex(new Uint8Array(digest));
}

export async function derivePbkdf2(secret, saltBytes, iterations = PBKDF2_ITERATIONS) {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "PBKDF2" },
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

function base32Decode(str) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = str.replace(/=+$/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

async function totpCode(base32Key, step) {
  const rawKey = base32Decode(base32Key);
  if (!rawKey || rawKey.length !== 20) throw new AuthError(503);
  const counter = new Uint8Array(8);
  let n = BigInt(step);
  for (let i = 7; i >= 0; i--) {
    counter[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, counter));
  const offset = sig[sig.length - 1] & 0x0f;
  const binary =
    ((sig[offset] & 0x7f) << 24) |
    ((sig[offset + 1] & 0xff) << 16) |
    ((sig[offset + 2] & 0xff) << 8) |
    (sig[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

export function validateNewPassword(newPassword, confirmPassword, previous, activationCode = "") {
  for (const value of [newPassword, confirmPassword]) {
    if (typeof value !== "string" || value.includes("\0")) {
      throw new AuthError(400, null, "invalid_fields");
    }
  }
  if (newPassword !== confirmPassword) {
    throw new AuthError(400, null, "password_mismatch");
  }
  const cpLen = [...newPassword].length;
  if (
    cpLen < 15 ||
    cpLen > 128 ||
    !newPassword.trim() ||
    newPassword === previous ||
    (activationCode && newPassword === activationCode) ||
    /^\d+$/.test(newPassword) ||
    new Set([...newPassword]).size < 4 ||
    COMMON_WEAK_PASSWORDS.has(newPassword.trim().toLowerCase())
  ) {
    throw new AuthError(400, null, "password_policy");
  }
}

export class D1Auth {
  constructor(
    db,
    {
      host = "macro.zibo-zhou.top",
      idleTimeout = 900,
      absoluteTimeout = 28800,
      windowSec = 60,
      maxFailures = 5,
      nowMs = () => Date.now(),
    } = {},
  ) {
    this.db = db;
    this.host = host;
    this.idleTimeout = idleTimeout;
    this.absoluteTimeout = absoluteTimeout;
    this.windowSec = windowSec;
    this.maxFailures = maxFailures;
    this.nowMs = nowMs;
  }

  async _getProfile() {
    const row = await this.db
      .prepare(
        "SELECT role, kdf, iterations, salt_hex, hash_hex, totp_secret, totp_last_step, profile_version FROM private_auth WHERE id = 1",
      )
      .first();
    if (!row) return null;
    const salt = fromHex(row.salt_hex);
    const hash = fromHex(row.hash_hex);
    if (
      typeof row.role !== "string" ||
      row.kdf !== "pbkdf2-sha256" ||
      !Number.isInteger(row.iterations) ||
      row.iterations < 10000 ||
      row.iterations > 100000 ||
      !salt ||
      salt.length !== 16 ||
      !hash ||
      hash.length !== 32
    ) {
      throw new AuthError(503);
    }
    return { ...row, salt, hash };
  }

  async _getActivation() {
    const row = await this.db
      .prepare(
        "SELECT host, started, expires, consumed, kdf, iterations, salt_hex, hash_hex FROM private_activation WHERE id = 1",
      )
      .first();
    if (!row) return null;
    return row;
  }

  async configured() {
    try {
      return (await this._getProfile()) !== null;
    } catch {
      return false;
    }
  }

  async activationActive() {
    if (await this.configured()) return false;
    const rec = await this._getActivation();
    if (!rec || !this.host) return false;
    const nowSec = Math.floor(this.nowMs() / 1000);
    return (
      rec.host === this.host &&
      rec.consumed === null &&
      rec.kdf === "pbkdf2-sha256" &&
      Boolean(rec.hash_hex) &&
      rec.started <= nowSec &&
      nowSec < rec.expires &&
      rec.expires <= rec.started + ACTIVATION_WINDOW_SEC
    );
  }

  async _checkRateLimit() {
    const now = this.nowMs();
    const cutoff = now - this.windowSec * 1000;
    await this.db.prepare("DELETE FROM private_failures WHERE ts_ms <= ?").bind(cutoff).run();
    const res = await this.db
      .prepare("SELECT ts_ms FROM private_failures ORDER BY ts_ms ASC")
      .all();
    const rows = res.results || [];
    if (rows.length >= this.maxFailures) {
      const oldest = Number(rows[0].ts_ms);
      const retry = Math.max(1, Math.ceil((oldest + this.windowSec * 1000 - now) / 1000));
      throw new AuthError(429, retry, "try_later");
    }
  }

  async _recordFailure() {
    await this.db
      .prepare("INSERT INTO private_failures (ts_ms) VALUES (?)")
      .bind(this.nowMs())
      .run();
  }

  async _clearFailures() {
    await this.db.prepare("DELETE FROM private_failures").run();
  }

  _expired(session, nowMs) {
    return (
      nowMs - Number(session.touched_ms) >= this.idleTimeout * 1000 ||
      nowMs - Number(session.issued_ms) >= this.absoluteTimeout * 1000
    );
  }

  _describe(session, nowMs) {
    const absRem = Math.max(0, this.absoluteTimeout - (nowMs - Number(session.issued_ms)) / 1000);
    const idleRem = Math.max(0, this.idleTimeout - (nowMs - Number(session.touched_ms)) / 1000);
    const expiresIn = Math.max(1, Math.ceil(Math.min(idleRem, absRem)));
    return {
      authenticated: true,
      role: "owner",
      csrfToken: session.csrf_token,
      absoluteRemaining: absRem,
      expiresIn,
      idleTimeout: this.idleTimeout,
      absoluteTimeout: this.absoluteTimeout,
    };
  }

  async require(sid, csrf = null, { touch = true } = {}) {
    if (!sid) throw new AuthError(401);
    const sidHash = await sha256Hex(sid);
    const session = await this.db
      .prepare(
        "SELECT sid_hash, csrf_token, profile_version, issued_ms, touched_ms FROM private_sessions WHERE sid_hash = ?",
      )
      .bind(sidHash)
      .first();
    const now = this.nowMs();
    if (!session || this._expired(session, now)) {
      if (session) {
        await this.db.prepare("DELETE FROM private_sessions WHERE sid_hash = ?").bind(sidHash).run();
      }
      throw new AuthError(401);
    }
    const profile = await this._getProfile();
    if (!profile) {
      await this.db.prepare("DELETE FROM private_sessions WHERE sid_hash = ?").bind(sidHash).run();
      throw new AuthError(503);
    }
    if (profile.role !== "owner") {
      await this.db.prepare("DELETE FROM private_sessions WHERE sid_hash = ?").bind(sidHash).run();
      throw new AuthError(403);
    }
    if (profile.profile_version !== session.profile_version) {
      await this.db.prepare("DELETE FROM private_sessions WHERE sid_hash = ?").bind(sidHash).run();
      throw new AuthError(401);
    }
    if (csrf !== null && !safeEqualAscii(session.csrf_token, csrf)) {
      throw new AuthError(403);
    }
    if (touch) {
      await this.db
        .prepare("UPDATE private_sessions SET touched_ms = ? WHERE sid_hash = ?")
        .bind(now, sidHash)
        .run();
      session.touched_ms = now;
    }
    return session;
  }

  async _issueChallenge(pre) {
    const now = this.nowMs();
    await this.db.prepare("DELETE FROM private_challenges WHERE expires_ms <= ?").bind(now).run();
    if (pre) {
      const preHash = await sha256Hex(pre);
      const existing = await this.db
        .prepare("SELECT csrf_token, expires_ms FROM private_challenges WHERE pre_hash = ?")
        .bind(preHash)
        .first();
      if (existing && Number(existing.expires_ms) > now) {
        return [existing.csrf_token, null];
      }
    }
    const newPre = randomToken(32);
    const token = randomToken(32);
    const preHash = await sha256Hex(newPre);
    await this.db
      .prepare("INSERT OR REPLACE INTO private_challenges (pre_hash, csrf_token, expires_ms) VALUES (?, ?, ?)")
      .bind(preHash, token, now + 300_000)
      .run();
    return [token, newPre];
  }

  async _verifyChallenge(pre, csrf) {
    if (!pre || !csrf) throw new AuthError(403, null, "csrf_rejected");
    const preHash = await sha256Hex(pre);
    const row = await this.db
      .prepare("SELECT csrf_token, expires_ms FROM private_challenges WHERE pre_hash = ?")
      .bind(preHash)
      .first();
    const now = this.nowMs();
    if (!row || now >= Number(row.expires_ms) || !safeEqualAscii(row.csrf_token, csrf)) {
      throw new AuthError(403, null, "csrf_rejected");
    }
    return preHash;
  }

  async describeOrChallenge(sid, pre) {
    if (sid) {
      try {
        const session = await this.require(sid, null, { touch: false });
        return [this._describe(session, this.nowMs()), null];
      } catch (err) {
        if (!(err instanceof AuthError) || err.status !== 401) throw err;
      }
    }
    if (await this.configured()) {
      const [token, newPre] = await this._issueChallenge(pre);
      return [{ authenticated: false, csrfToken: token }, newPre];
    }
    if (await this.activationActive()) {
      const [token, newPre] = await this._issueChallenge(pre);
      return [{ authenticated: false, csrfToken: token, activationRequired: true }, newPre];
    }
    throw new AuthError(503, null, "setup_unavailable");
  }

  async login(sid, pre, csrf, password, totp = "") {
    let existingSidHash = null;
    let verifiedPreHash = null;
    if (sid) {
      try {
        const sess = await this.require(sid, csrf, { touch: false });
        existingSidHash = sess.sid_hash;
      } catch (err) {
        if (err instanceof AuthError && err.status === 401) {
          verifiedPreHash = await this._verifyChallenge(pre, csrf);
        } else {
          throw err;
        }
      }
    } else {
      verifiedPreHash = await this._verifyChallenge(pre, csrf);
    }

    await this._checkRateLimit();
    const profile = await this._getProfile();
    if (!profile) {
      if (await this.activationActive()) {
        await this._recordFailure();
        throw new AuthError(401, null, "login_failed");
      }
      throw new AuthError(503);
    }

    const derived = await derivePbkdf2(password, profile.salt, profile.iterations);
    let ok = safeEqualBytes(profile.hash, derived);
    let acceptedStep = null;

    if (ok && profile.totp_secret) {
      const step = Math.floor(this.nowMs() / 1000 / 30);
      const matches = [];
      for (const s of [step - 1, step, step + 1]) {
        if (s >= 0) {
          const expectedCode = await totpCode(profile.totp_secret, s);
          if (safeEqualAscii(expectedCode, totp)) matches.push(s);
        }
      }
      if (!matches.length) {
        ok = false;
      } else {
        const best = Math.max(...matches);
        if (profile.totp_last_step !== null && best <= Number(profile.totp_last_step)) {
          ok = false;
        } else {
          acceptedStep = best;
        }
      }
    }

    if (!ok) {
      await this._recordFailure();
      throw new AuthError(401, null, "login_failed");
    }
    if (profile.role !== "owner") {
      throw new AuthError(403);
    }

    const now = this.nowMs();
    const newSid = randomToken(32);
    const newSidHash = await sha256Hex(newSid);
    const newCsrf = randomToken(32);

    const stmts = [this.db.prepare("DELETE FROM private_failures")];
    if (acceptedStep !== null) {
      stmts.push(
        this.db.prepare("UPDATE private_auth SET totp_last_step = ? WHERE id = 1").bind(acceptedStep),
      );
    }
    if (existingSidHash) {
      stmts.push(
        this.db.prepare("DELETE FROM private_sessions WHERE sid_hash = ?").bind(existingSidHash),
      );
    }
    if (verifiedPreHash) {
      stmts.push(
        this.db.prepare("DELETE FROM private_challenges WHERE pre_hash = ?").bind(verifiedPreHash),
      );
    }
    // Trim expired sessions and enforce max concurrent sessions cap
    const idleCut = now - this.idleTimeout * 1000;
    const absCut = now - this.absoluteTimeout * 1000;
    stmts.push(
      this.db
        .prepare("DELETE FROM private_sessions WHERE touched_ms <= ? OR issued_ms <= ?")
        .bind(idleCut, absCut),
    );
    stmts.push(
      this.db
        .prepare(
          "INSERT INTO private_sessions (sid_hash, csrf_token, profile_version, issued_ms, touched_ms) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(newSidHash, newCsrf, profile.profile_version, now, now),
    );
    await this.db.batch(stmts);

    // Enforce MAX_CONCURRENT_SESSIONS if exceeded
    const active = await this.db
      .prepare("SELECT sid_hash FROM private_sessions ORDER BY touched_ms DESC")
      .all();
    const rows = active.results || [];
    if (rows.length > MAX_CONCURRENT_SESSIONS) {
      const toEvict = rows.slice(MAX_CONCURRENT_SESSIONS).map((r) => r.sid_hash);
      await this.db.batch(
        toEvict.map((h) => this.db.prepare("DELETE FROM private_sessions WHERE sid_hash = ?").bind(h)),
      );
    }

    const sessionObj = {
      csrf_token: newCsrf,
      issued_ms: now,
      touched_ms: now,
    };
    return [this._describe(sessionObj, now), newSid];
  }

  async activate(sid, pre, csrf, initialPassword, activationCode, newPassword, confirmPassword) {
    if (sid) {
      try {
        await this.require(sid, null, { touch: false });
        throw new AuthError(409, null, "setup_closed");
      } catch (err) {
        if (err instanceof AuthError && err.status === 409) throw err;
      }
    }
    const preHash = await this._verifyChallenge(pre, csrf);
    await this._checkRateLimit();

    if ((await this.configured()) || !(await this.activationActive())) {
      throw new AuthError(409, null, "setup_closed");
    }
    const rec = await this._getActivation();
    const salt = rec ? fromHex(rec.salt_hex) : null;
    const expectedHash = rec ? fromHex(rec.hash_hex) : null;
    if (!rec || !salt || !expectedHash || !CODE_RE.test(activationCode)) {
      await this._recordFailure();
      throw new AuthError(401, null, "activation_failed");
    }

    const derived = await derivePbkdf2(
      `${initialPassword}\0${activationCode}`,
      salt,
      rec.iterations,
    );
    if (!safeEqualBytes(expectedHash, derived)) {
      await this._recordFailure();
      throw new AuthError(401, null, "activation_failed");
    }

    validateNewPassword(newPassword, confirmPassword, initialPassword, activationCode);

    if ((await this.configured()) || !(await this.activationActive())) {
      throw new AuthError(409, null, "setup_closed");
    }

    const nowSec = Math.floor(this.nowMs() / 1000);
    const newSalt = new Uint8Array(16);
    crypto.getRandomValues(newSalt);
    const newHash = await derivePbkdf2(newPassword, newSalt, PBKDF2_ITERATIONS);
    const profileVersion = randomHex(16);

    try {
      // Atomic batch: INSERT (id = 1) fails with UNIQUE constraint if a concurrent caller won.
      await this.db.batch([
        this.db
          .prepare(
            "INSERT INTO private_auth (id, role, kdf, iterations, salt_hex, hash_hex, totp_secret, totp_last_step, profile_version, updated_at) VALUES (1, 'owner', 'pbkdf2-sha256', ?, ?, ?, NULL, NULL, ?, ?)",
          )
          .bind(PBKDF2_ITERATIONS, toHex(newSalt), toHex(newHash), profileVersion, nowSec),
        this.db
          .prepare(
            "UPDATE private_activation SET consumed = ?, salt_hex = '', hash_hex = '' WHERE id = 1",
          )
          .bind(nowSec),
        this.db.prepare("DELETE FROM private_failures"),
        this.db.prepare("DELETE FROM private_sessions"),
        this.db.prepare("DELETE FROM private_challenges WHERE pre_hash = ?").bind(preHash),
      ]);
    } catch {
      throw new AuthError(409, null, "setup_closed");
    }
  }

  async changePassword(sid, csrf, currentPassword, newPassword, confirmPassword) {
    const session = await this.require(sid, csrf, { touch: false });
    await this._checkRateLimit();
    const profile = await this._getProfile();
    if (!profile) throw new AuthError(503);
    if (profile.role !== "owner") throw new AuthError(403, null, "not_owner");
    if (profile.profile_version !== session.profile_version) {
      throw new AuthError(401, null, "locked");
    }

    const currentDerived = await derivePbkdf2(currentPassword, profile.salt, profile.iterations);
    if (!safeEqualBytes(profile.hash, currentDerived)) {
      await this._recordFailure();
      throw new AuthError(401, null, "verification_failed");
    }

    validateNewPassword(newPassword, confirmPassword, currentPassword);

    // Re-check session hasn't expired or been revoked while verifying
    await this.require(sid, csrf, { touch: false });

    const nowSec = Math.floor(this.nowMs() / 1000);
    const newSalt = new Uint8Array(16);
    crypto.getRandomValues(newSalt);
    const newHash = await derivePbkdf2(newPassword, newSalt, PBKDF2_ITERATIONS);
    const newVersion = randomHex(16);

    // Preserve role & TOTP; rotate profile_version; revoke ALL devices globally.
    await this.db.batch([
      this.db
        .prepare(
          "UPDATE private_auth SET kdf = 'pbkdf2-sha256', iterations = ?, salt_hex = ?, hash_hex = ?, profile_version = ?, updated_at = ? WHERE id = 1",
        )
        .bind(PBKDF2_ITERATIONS, toHex(newSalt), toHex(newHash), newVersion, nowSec),
      this.db
        .prepare(
          "UPDATE private_activation SET consumed = COALESCE(consumed, ?), salt_hex = '', hash_hex = '' WHERE id = 1",
        )
        .bind(nowSec),
      this.db.prepare("DELETE FROM private_failures"),
      this.db.prepare("DELETE FROM private_sessions"),
      this.db.prepare("DELETE FROM private_challenges"),
    ]);
  }

  async logout(sid, csrf) {
    const session = await this.require(sid, csrf, { touch: true });
    await this.db
      .prepare("DELETE FROM private_sessions WHERE sid_hash = ?")
      .bind(session.sid_hash)
      .run();
  }
}
