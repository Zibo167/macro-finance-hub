/**
 * Cloudflare Worker entrypoint for Macro-Finance Hub:
 * - Static public research site served via env.ASSETS
 * - Private Choice V3 research backend (/api/private/*) backed by private Cloudflare D1 (env.PRIVATE_DB)
 *   Strictly server-side authenticated, zero public data leakage, zero cache.
 */
import { AuthError, D1Auth } from "./private-auth.mjs";
import { D1Repository, RepoError } from "./private-repo.mjs";

const PREFIX = "/api/private";
const SID_COOKIE = "macro_private_sid";
const PRE_COOKIE = "macro_private_pre";
const MAX_BODY_BYTES = 8192;
const JSON_MIME = "application/json; charset=utf-8";
const CSV_MIME = "text/csv; charset=utf-8";

const PROTECTED_ROUTES = new Set([
  "/overview",
  "/catalog",
  "/series",
  "/topic",
  "/compare",
  "/export",
  "/auth/logout",
  "/auth/change-password",
]);

const POST_ROUTES = new Set([
  "/auth/login",
  "/auth/logout",
  "/auth/activate",
  "/auth/change-password",
  "/compare",
  "/export",
]);

const ALL_ROUTES = new Set([
  ...PROTECTED_ROUTES,
  "/health",
  "/auth/login",
  "/auth/session",
  "/auth/activate",
]);

function securityHeaders(mime, extra = {}) {
  const headers = new Headers();
  if (mime) headers.set("Content-Type", mime);
  headers.set("Cache-Control", "private, no-store, max-age=0");
  headers.set("Pragma", "no-cache");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null) headers.set(k, String(v));
  }
  return headers;
}

function makeResponse(status, body, mime = JSON_MIME, { cookies = [], retryAfter = null, disposition = null, secureCookie = true } = {}) {
  const extra = {};
  if (retryAfter) extra["Retry-After"] = retryAfter;
  if (disposition) extra["Content-Disposition"] = disposition;
  const headers = securityHeaders(status === 204 ? null : mime, extra);
  for (const [name, value] of cookies) {
    let attrs = `; HttpOnly; SameSite=Strict; Path=${PREFIX}`;
    if (secureCookie) attrs += "; Secure";
    if (!value) attrs += "; Max-Age=0";
    else if (name === PRE_COOKIE) attrs += "; Max-Age=300";
    headers.append("Set-Cookie", `${name}=${value}${attrs}`);
  }
  if (status === 204) {
    return new Response(null, { status: 204, headers });
  }
  const payload =
    mime === JSON_MIME && typeof body !== "string" ? JSON.stringify(body) : body;
  return new Response(payload, { status, headers });
}

function readCookie(request, name) {
  const raw = request.headers.get("Cookie");
  if (!raw) return "";
  const matches = [];
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === name) matches.push(v);
  }
  if (matches.length > 1) throw new AuthError(400);
  return matches[0] || "";
}

function parseUniqueQuery(search) {
  if (!search || search === "?") return {};
  const raw = search.startsWith("?") ? search.slice(1) : search;
  if (!raw) return {};
  const pairs = raw.split("&");
  if (pairs.length > 6) throw new AuthError(400);
  const out = {};
  for (const pair of pairs) {
    if (!pair) throw new AuthError(400);
    const idx = pair.indexOf("=");
    if (idx === -1) throw new AuthError(400);
    let k, v;
    try {
      k = decodeURIComponent(pair.slice(0, idx).replace(/\+/g, " "));
      v = decodeURIComponent(pair.slice(idx + 1).replace(/\+/g, " "));
    } catch {
      throw new AuthError(400);
    }
    if (!k || k in out || !v || v.length > 200) throw new AuthError(400);
    out[k] = v;
  }
  return out;
}

function checkFields(params, allowed, required = []) {
  for (const k of Object.keys(params)) {
    if (!allowed.has(k)) throw new AuthError(400);
  }
  for (const k of required) {
    if (!(k in params)) throw new AuthError(400);
  }
}

function validCredentialFields(params, required) {
  const keys = Object.keys(params);
  if (keys.length !== required.length || !required.every((k) => k in params)) {
    return false;
  }
  for (const val of Object.values(params)) {
    if (typeof val !== "string" || val.includes("\0")) return false;
    const cpLen = [...val].length;
    if (cpLen < 1 || cpLen > 128) return false;
  }
  return true;
}

async function readJsonBody(request, route) {
  if (request.headers.get("Content-Encoding")) throw new AuthError(400);
  const ct = request.headers.get("Content-Type") || "";
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(ct.trim())) {
    throw new AuthError(415);
  }
  const lenHeader = request.headers.get("Content-Length");
  if (lenHeader !== null) {
    if (!/^[0-9]{1,10}$/.test(lenHeader.trim())) throw new AuthError(400);
    if (Number(lenHeader) > MAX_BODY_BYTES) throw new AuthError(413);
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BODY_BYTES) throw new AuthError(413);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw new AuthError(400);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AuthError(400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AuthError(400);
  }
  if (route === "/compare" || route === "/export") {
    // These bodies are flat, with a string array for codes. JSON.parse alone
    // silently keeps the last duplicate field, unlike the Python gateway.
    const fields = text.replace(/"(?:[^"\\]|\\.)*"/g, "").split(":").length - 1;
    if (fields !== Object.keys(parsed).length) throw new AuthError(400);
  }
  return parsed;
}

async function runQuery(repo, route, params) {
  if (route === "/overview") {
    checkFields(params, new Set(["month"]));
    return repo.getOverview(params.month ?? null);
  }
  if (route === "/catalog") {
    checkFields(params, new Set(["kind", "topic", "frequency", "q", "batch"]));
    return repo.listCatalog(params);
  }
  if (route === "/series") {
    checkFields(params, new Set(["code", "start", "end", "limit"]), ["code"]);
    let limit = null;
    if ("limit" in params) {
      if (!/^[1-9][0-9]{0,4}$/.test(params.limit)) throw new AuthError(400);
      limit = Number(params.limit);
    }
    return repo.getSeriesDetail({
      code: params.code,
      start: params.start ?? null,
      end: params.end ?? null,
      limit,
    });
  }
  if (route === "/topic") {
    checkFields(params, new Set(["topic"]), ["topic"]);
    return repo.getTopicBundle(params.topic);
  }
  if (route === "/compare" || route === "/export") {
    const allowed = new Set(["codes", "start", "end", "align", "eomMode", "excludeIncompleteMonth"]);
    if (route === "/compare") {
      allowed.add("normalize");
      allowed.add("transform");
      allowed.add("baseMode");
      allowed.add("basePeriod");
    }
    checkFields(params, allowed, ["codes"]);
    const { codes, start, end, align, transform, baseMode, basePeriod, eomMode } = params;
    const { normalize = false, excludeIncompleteMonth = false } = params;
    if (
      !Array.isArray(codes) ||
      codes.length < 1 ||
      codes.length > 8 ||
      codes.some((c) => typeof c !== "string" || !c || c.length > 128) ||
      new Set(codes).size !== codes.length ||
      (start !== undefined && typeof start !== "string") ||
      (end !== undefined && typeof end !== "string") ||
      (align !== undefined && typeof align !== "string") ||
      (transform !== undefined && typeof transform !== "string") ||
      (baseMode !== undefined && typeof baseMode !== "string") ||
      (basePeriod !== undefined && typeof basePeriod !== "string") ||
      (eomMode !== undefined && typeof eomMode !== "string") ||
      typeof normalize !== "boolean" ||
      typeof excludeIncompleteMonth !== "boolean"
    ) {
      throw new AuthError(400);
    }
    if (route === "/export") {
      return repo.exportSeriesCsv({
        codes,
        start: start ?? null,
        end: end ?? null,
        align: align ?? "exact",
        eomMode: eomMode ?? "independent_eom",
        excludeIncompleteMonth,
      });
    }
    return repo.compareSeries({
      codes,
      start: start ?? null,
      end: end ?? null,
      align: align ?? "exact",
      normalize,
      transform: transform ?? null,
      baseMode: baseMode ?? "first_valid",
      basePeriod: basePeriod ?? null,
      eomMode: eomMode ?? "independent_eom",
      excludeIncompleteMonth,
    });
  }
  throw new AuthError(404);
}

export async function handlePrivateRequest(request, env, options = {}) {
  const allowedHost = options.allowedHost || env.PRIVATE_HOST || "macro.zibo-zhou.top";
  const allowHttp = Boolean(options.allowHttp);
  const secureCookie = !allowHttp;
  const allowedOrigin = `${allowHttp ? "http" : "https"}://${allowedHost}`;

  try {
    const url = new URL(request.url);
    const isPost = request.method === "POST";
    const isGet = request.method === "GET";

    if ((!allowHttp && url.protocol !== "https:") || url.host !== allowedHost) {
      throw new AuthError(403, null, "invalid_origin");
    }
    if (!isGet && !isPost) {
      throw new AuthError(405);
    }
    const origin = request.headers.get("Origin");
    if ((isPost || origin) && origin !== allowedOrigin) {
      throw new AuthError(403, null, "invalid_origin");
    }
    const secFetchSite = request.headers.get("Sec-Fetch-Site");
    if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
      throw new AuthError(403);
    }
    if (url.pathname.length > 4096 || !url.pathname.startsWith(PREFIX + "/")) {
      throw new AuthError(404);
    }

    const route = url.pathname.slice(PREFIX.length);
    if (!ALL_ROUTES.has(route)) {
      throw new AuthError(404);
    }
    if (isPost !== POST_ROUTES.has(route)) {
      throw new AuthError(405);
    }
    if (url.search && (isPost || route === "/health" || route === "/auth/session")) {
      throw new AuthError(400);
    }

    if (!env.PRIVATE_DB) {
      if (route === "/health") {
        return makeResponse(
          200,
          { service: "macro-private-v3", configured: false, authConfigured: false, snapshotReady: false },
          JSON_MIME,
          { secureCookie },
        );
      }
      throw new AuthError(503, null, "unavailable");
    }

    const auth = new D1Auth(env.PRIVATE_DB, {
      host: allowedHost,
      nowMs: options.nowMs,
      idleTimeout: options.idleTimeout,
      absoluteTimeout: options.absoluteTimeout,
      windowSec: options.windowSec,
      maxFailures: options.maxFailures,
    });
    const repo = new D1Repository(env.PRIVATE_DB);

    if (route === "/health") {
      const [authConfigured, snapshotReady] = await Promise.all([
        auth.configured(),
        repo.snapshotReady(),
      ]);
      const payload = {
        service: "macro-private-v3",
        configured: true,
        authConfigured,
        snapshotReady,
      };
      if (!authConfigured && (await auth.activationActive())) {
        payload.activationRequired = true;
      }
      return makeResponse(200, payload, JSON_MIME, { secureCookie });
    }

    const sid = readCookie(request, SID_COOKIE);
    const pre = readCookie(request, PRE_COOKIE);

    if (route === "/auth/session") {
      const [session, newPre] = await auth.describeOrChallenge(sid, pre);
      return makeResponse(200, session, JSON_MIME, {
        cookies: newPre ? [[PRE_COOKIE, newPre]] : [],
        secureCookie,
      });
    }

    const csrf = request.headers.get("X-Private-CSRF") || "";
    if (PROTECTED_ROUTES.has(route)) {
      await auth.require(sid, isPost ? csrf : null, {
        touch: route !== "/auth/logout" && route !== "/auth/change-password",
      });
    }

    const params = isPost ? await readJsonBody(request, route) : parseUniqueQuery(url.search);

    if (route === "/auth/activate") {
      if (!validCredentialFields(params, ["initialPassword", "activationCode", "newPassword", "confirmPassword"])) {
        throw new AuthError(400);
      }
      await auth.activate(
        sid,
        pre,
        csrf,
        params.initialPassword,
        params.activationCode,
        params.newPassword,
        params.confirmPassword,
      );
      return makeResponse(204, "", JSON_MIME, {
        cookies: [[SID_COOKIE, ""], [PRE_COOKIE, ""]],
        secureCookie,
      });
    }

    if (route === "/auth/change-password") {
      if (!validCredentialFields(params, ["currentPassword", "newPassword", "confirmPassword"])) {
        throw new AuthError(400);
      }
      await auth.changePassword(
        sid,
        csrf,
        params.currentPassword,
        params.newPassword,
        params.confirmPassword,
      );
      return makeResponse(204, "", JSON_MIME, {
        cookies: [[SID_COOKIE, ""], [PRE_COOKIE, ""]],
        secureCookie,
      });
    }

    if (route === "/auth/login") {
      checkFields(params, new Set(["password", "totp"]), ["password"]);
      const password = params.password;
      const otp = params.totp ?? "";
      if (
        typeof password !== "string" ||
        password.length < 1 ||
        password.length > 256 ||
        typeof otp !== "string" ||
        otp.length > 32
      ) {
        throw new AuthError(400);
      }
      const [session, newSid] = await auth.login(sid, pre, csrf, password, otp);
      return makeResponse(200, session, JSON_MIME, {
        cookies: [[SID_COOKIE, newSid]],
        secureCookie,
      });
    }

    if (route === "/auth/logout") {
      checkFields(params, new Set());
      await auth.logout(sid, csrf);
      return makeResponse(200, { authenticated: false }, JSON_MIME, {
        cookies: [[SID_COOKIE, ""]],
        secureCookie,
      });
    }

    if (!(await repo.snapshotReady())) {
      throw new AuthError(503, null, "snapshot_unavailable");
    }

    const result = await runQuery(repo, route, params);
    // Re-verify session hasn't been revoked during query execution
    await auth.require(sid, null, { touch: false });

    if (route === "/export") {
      return makeResponse(200, result, CSV_MIME, {
        disposition: 'attachment; filename="macro-private-v3.csv"',
        secureCookie,
      });
    }
    return makeResponse(200, result, JSON_MIME, { secureCookie });
  } catch (err) {
    if (err instanceof AuthError || err instanceof RepoError) {
      return makeResponse(
        err.status,
        { error: err.code || "request_failed" },
        JSON_MIME,
        { retryAfter: err.retryAfter || null, secureCookie },
      );
    }
    return makeResponse(503, { error: "unavailable" }, JSON_MIME, { secureCookie });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(PREFIX + "/")) {
      return env.ASSETS.fetch(request);
    }
    return handlePrivateRequest(request, env);
  },
};
