import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { privateContract } from "@/lib/private/types";
import { privateTopics } from "@/lib/private/topics";

// Import the Cloudflare Worker modules directly (pure ESM, runs in Node 26 & Cloudflare Workers)
import { handlePrivateRequest } from "../../../../scripts/cloudflare/worker.mjs";
import { PBKDF2_ITERATIONS, derivePbkdf2 } from "../../../../scripts/cloudflare/private-auth.mjs";
import { annotate } from "../../../../scripts/cloudflare/private-topics.mjs";

const SCHEMA_SQL = readFileSync(
  resolve(process.cwd(), "scripts/cloudflare/d1-schema.sql"),
  "utf8",
);

/** Minimal Cloudflare D1-compatible shim backed by real SQLite (node:sqlite). */
class MockD1Database {
  db: DatabaseSync;

  constructor() {
    this.db = new DatabaseSync(":memory:");
    this.db.exec(SCHEMA_SQL);
  }

  prepare(sql: string) {
    const db = this.db;
    const makeBound = (params: unknown[]) => ({
      bind(...next: unknown[]) {
        return makeBound([...params, ...next]);
      },
      async first<T = Record<string, unknown>>() {
        const stmt = db.prepare(sql);
        const row = stmt.get(...(params as (string | number | null | Uint8Array)[]));
        return (row ?? null) as T | null;
      },
      async all<T = Record<string, unknown>>() {
        const stmt = db.prepare(sql);
        const results = stmt.all(...(params as (string | number | null | Uint8Array)[])) as T[];
        return { results, success: true };
      },
      async run() {
        const stmt = db.prepare(sql);
        const info = stmt.run(...(params as (string | number | null | Uint8Array)[]));
        return { success: true, meta: { changes: Number(info.changes) } };
      },
      _sql: sql,
      _params: params,
    });
    return makeBound([]);
  }

  async batch(statements: Array<{ _sql: string; _params: unknown[] }>) {
    this.db.exec("BEGIN");
    try {
      const out = [];
      for (const s of statements) {
        const stmt = this.db.prepare(s._sql);
        const info = stmt.run(...(s._params as (string | number | null | Uint8Array)[]));
        out.push({ success: true, meta: { changes: Number(info.changes) } });
      }
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
}

function toHex(bytes: Uint8Array) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function extractCookies(res: Response, jar: Map<string, string>) {
  const list =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [];
  for (const line of list) {
    const [pair, ...attrs] = line.split(";");
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    const name = pair.slice(0, eq).trim();
    const val = pair.slice(eq + 1).trim();
    const maxAgeZero = attrs.some((a) => a.trim().toLowerCase() === "max-age=0");
    if (!val || maxAgeZero) jar.delete(name);
    else jar.set(name, val);
  }
}

function cookieHeader(jar: Map<string, string>) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function seedSyntheticChoiceD1(
  d1: MockD1Database,
  {
    host = "macro.zibo-zhou.top",
    initialPassword = "Initial-Pass-Word-2026!",
    activationCode = "AbCdEfGhIjKlMnOpQrStUvWxYz012345",
    nowSec = Math.floor(Date.now() / 1000),
  } = {},
) {
  const salt = new Uint8Array(16).fill(7);
  const hash = await derivePbkdf2(`${initialPassword}\0${activationCode}`, salt, PBKDF2_ITERATIONS);

  await d1
    .prepare(
      "INSERT INTO private_activation (id, host, started, expires, consumed, kdf, iterations, salt_hex, hash_hex) VALUES (1, ?, ?, ?, NULL, 'pbkdf2-sha256', ?, ?, ?)",
    )
    .bind(host, nowSec - 60, nowSec + 86000, PBKDF2_ITERATIONS, toHex(salt), toHex(hash))
    .run();

  const watchCodes = [
    "cn_cpi_yoy", "cn_ppi_yoy", "cn_ind_va_yoy", "cn_pmi_mfg",
    "cn_m1_yoy", "cn_m2_yoy", "cn_tsf_sum_12m", "cn_gov_10y",
    "cn_10y_1y_bp", "cn_hs300_ey_gov10_pp", "us_cpi_yoy", "us_core_cpi_yoy",
    "us_payroll_change_k", "us_ust_10y", "us_10y_2y_bp", "gl_brent_spot_month",
  ];
  const watchSet = new Set(watchCodes);

  const rawDefs = [
    { code: "cn_cpi_yoy", name: "中国 CPI 同比", frequency: "M", unit: "%", recordType: "raw", batch: 1 },
    { code: "cn_ppi_yoy", name: "中国 PPI 同比", frequency: "M", unit: "%", recordType: "raw", batch: 1 },
    { code: "cn_ind_va_yoy", name: "中国工业增加值当月同比", frequency: "M", unit: "%", recordType: "raw", batch: 1 },
    { code: "cn_pmi_mfg", name: "中国制造业 PMI", frequency: "M", unit: "%", recordType: "raw", batch: 1 },
    { code: "cn_m1_yoy", name: "中国 M1 同比", frequency: "M", unit: "%", recordType: "raw", batch: 1 },
    { code: "cn_m2_yoy", name: "中国 M2 同比", frequency: "M", unit: "%", recordType: "raw", batch: 1 },
    { code: "cn_fiscal_exp_ytd_yoy", name: "中国财政支出累计同比", frequency: "M", unit: "%", recordType: "raw", batch: 2 },
    { code: "cn_fiscal_rev_ytd_yoy", name: "中国财政收入累计同比", frequency: "M", unit: "%", recordType: "raw", batch: 2 },
    { code: "cn_gov_1y", name: "中债国债 1 年", frequency: "D", unit: "%", recordType: "raw", batch: 1 },
    { code: "cn_gov_3y", name: "中债国债 3 年", frequency: "D", unit: "%", recordType: "raw", batch: 1 },
    { code: "cn_gov_10y", name: "中债国债 10 年", frequency: "D", unit: "%", recordType: "raw", batch: 1 },
    { code: "cn_mtn_aaa_3y", name: "中债中短期票据 AAA 3 年", frequency: "D", unit: "%", recordType: "raw", batch: 2 },
    { code: "cn_hs300_pe_ttm", name: "沪深 300 PE-TTM", frequency: "D", unit: "倍", recordType: "raw", batch: 2 },
    { code: "us_cpi_yoy", name: "美国 CPI 同比", frequency: "M", unit: "%", recordType: "raw", batch: 1 },
    { code: "us_core_cpi_yoy", name: "美国核心 CPI 同比", frequency: "M", unit: "%", recordType: "raw", batch: 1 },
    { code: "us_ust_2y", name: "美国国债 2 年", frequency: "D", unit: "%", recordType: "raw", batch: 1 },
    { code: "us_ust_10y", name: "美国国债 10 年", frequency: "D", unit: "%", recordType: "raw", batch: 1 },
    { code: "gl_brent_spot_month", name: "布伦特原油月现货", frequency: "M", unit: "美元/桶", recordType: "raw", batch: 2 },
    { code: "gl_wti_spot_month", name: "WTI 原油月现货", frequency: "M", unit: "美元/桶", recordType: "raw", batch: 2 },
    { code: "cn_shfe_gold_close", name: "沪金主力连续收盘价", frequency: "D", unit: "元/克", recordType: "raw", batch: 2 },
    { code: "cn_tsf_sum_12m", name: "中国过去 12 个月社融增量合计", frequency: "M", unit: "亿元", recordType: "derived", batch: null },
    { code: "cn_10y_1y_bp", name: "中国国债 10 年与 1 年利差", frequency: "D", unit: "bp", recordType: "derived", batch: null },
    { code: "cn_orders_stock_pts", name: "中国制造业 PMI 新订单减产成品库存", frequency: "M", unit: "点", recordType: "derived", batch: null },
    { code: "cn_hs300_ey_pct", name: "沪深 300 盈利收益率", frequency: "D", unit: "%", recordType: "derived", batch: null },
    { code: "cn_hs300_ey_gov10_pp", name: "沪深 300 盈利收益率减 10 年期中债收益率", frequency: "D", unit: "百分点", recordType: "derived", batch: null },
    { code: "us_payroll_change_k", name: "美国非农就业月增", frequency: "M", unit: "千人", recordType: "derived", batch: null },
    { code: "us_10y_2y_bp", name: "美国国债 10 年与 2 年利差", frequency: "D", unit: "bp", recordType: "derived", batch: null },
    { code: "gl_brent_wti_usd", name: "布伦特减 WTI 月现货差价", frequency: "M", unit: "美元/桶", recordType: "derived", batch: null },
  ];

  const seriesPoints: Record<string, Array<[string, string | null, number | null, string | null, string]>> = {
    cn_cpi_yoy: [
      ["2025-01", "2025-01-31", 0.5, "2025-02-09", ""],
      ["2025-02", "2025-02-28", 0.8, "2025-03-09", ""],
      ["2025-04", "2025-04-30", 0.3, "2025-05-10", ""],
    ],
    cn_ppi_yoy: [
      ["2025-01", "2025-01-31", -2.3, null, ""],
      ["2025-02", "2025-02-28", -2.0, null, ""],
      ["2025-04", "2025-04-30", -2.5, null, ""],
    ],
    cn_ind_va_yoy: [
      ["2025-01", "2025-01-31", 5.0, null, ""],
      ["2025-02", "2025-02-28", 6.2, null, ""],
      ["2025-03", "2025-03-31", 5.8, null, ""],
      ["2025-04", "2025-04-30", 6.1, null, ""],
    ],
    cn_gov_1y: [
      ["2025-02-27", "2025-02-27", 1.4, null, ""],
      ["2025-02-28", "2025-02-28", 1.45, null, ""],
    ],
    cn_gov_10y: [
      ["2025-02-27", "2025-02-27", 1.72, null, ""],
      ["2025-02-28", "2025-02-28", 1.75, null, ""],
    ],
    cn_hs300_pe_ttm: [
      ["2025-02-27", "2025-02-27", 12.5, null, ""],
      ["2025-02-28", "2025-02-28", 12.8, null, ""],
    ],
    cn_hs300_ey_pct: [
      ["2025-02-27", "2025-02-27", 8.0, null, ""],
      ["2025-02-28", "2025-02-28", 7.8125, null, ""],
    ],
    cn_hs300_ey_gov10_pp: [
      ["2025-02-27", "2025-02-27", 6.28, null, ""],
      ["2025-02-28", "2025-02-28", 6.0625, null, ""],
    ],
    cn_10y_1y_bp: [
      ["2025-02-27", "2025-02-27", 32.0, null, ""],
      ["2025-02-28", "2025-02-28", 30.0, null, ""],
    ],
    gl_brent_spot_month: [
      ["2025-01", "2025-01-31", 78.2, null, ""],
      ["2025-02", "2025-02-28", 75.4, null, ""],
    ],
    gl_wti_spot_month: [
      ["2025-01", "2025-01-31", 74.5, null, ""],
      ["2025-02", "2025-02-28", 71.9, null, ""],
    ],
    gl_brent_wti_usd: [
      ["2025-01", null, 3.7, null, ""],
      ["2025-02", null, 3.5, null, ""],
    ],
    cn_shfe_gold_close: [
      ["2025-02-27", "2025-02-27", 680.5, null, ""],
      ["2025-02-28", "2025-02-28", 685.0, null, ""],
    ],
  };

  const catalog = rawDefs.map((d) => {
    const defaultPeriod = d.frequency === "D" || d.frequency === "W"
      ? "2025-02-28"
      : d.frequency === "Q"
        ? "2025-Q1"
        : "2025-02";
    const pts = seriesPoints[d.code] || [[defaultPeriod, "2025-02-28", 1.5, null, ""]];
    const firstPeriod = pts[0][0];
    const lastPeriod = pts[pts.length - 1][0];
    return annotate(
      {
        code: d.code,
        name: d.name,
        provider: "Choice",
        publisher: d.recordType === "derived" ? "派生计算" : "国家统计局",
        frequency: d.frequency,
        unit: d.unit,
        firstPeriod,
        lastPeriod,
        validCount: pts.filter((p) => p[2] !== null).length,
        gapSlots: d.code === "cn_cpi_yoy" ? 1 : 0,
        notes: "",
        batch: d.batch,
        recordType: d.recordType,
      },
      watchSet,
    );
  });

  const overviewItems = watchCodes.map((code, idx) => ({
    position: idx + 1,
    code,
    market: code.startsWith("cn_") ? "中国" : code.startsWith("us_") ? "美国" : "全球",
    label: code,
    displayUnit: "%",
    period: "2025-02",
    value: idx + 1.5,
    previousPeriod: "2025-01",
    previousCalendarMonth: idx + 1.2,
    pointInTimeReady: false,
  }));

  await d1
    .prepare("INSERT INTO private_meta (key, value) VALUES ('snapshot_ready', '1')")
    .run();
  await d1
    .prepare("INSERT INTO private_meta (key, value) VALUES ('catalog', ?)")
    .bind(JSON.stringify(catalog))
    .run();
  await d1
    .prepare("INSERT INTO private_meta (key, value) VALUES ('overview_latest', ?)")
    .bind(JSON.stringify(overviewItems))
    .run();
  await d1
    .prepare("INSERT INTO private_meta (key, value) VALUES ('overview_months', ?)")
    .bind(JSON.stringify(["2025-02", "2025-01"]))
    .run();
  await d1
    .prepare("INSERT INTO private_overview_month (month, items_json) VALUES ('2025-02', ?)")
    .bind(JSON.stringify(overviewItems))
    .run();

  for (const item of catalog) {
    const defaultPeriod = item.frequency === "D" || item.frequency === "W"
      ? "2025-02-28"
      : item.frequency === "Q"
        ? "2025-Q1"
        : "2025-02";
    const pts = seriesPoints[item.code] || [[defaultPeriod, "2025-02-28", 1.5, null, ""]];
    await d1
      .prepare("INSERT INTO private_series_chunks (code, chunk_idx, points_json) VALUES (?, 0, ?)")
      .bind(item.code, JSON.stringify(pts))
      .run();
  }

  return { initialPassword, activationCode };
}

describe("Cloudflare Worker D1 Private Research Backend", () => {
  const HOST = "macro.zibo-zhou.top";
  const ORIGIN = `https://${HOST}`;

  function callWorker(
    d1: MockD1Database,
    path: string,
    {
      method = "GET",
      jar,
      csrf,
      body,
      origin = ORIGIN,
      secFetchSite = "same-origin",
      nowMs,
    }: {
      method?: string;
      jar?: Map<string, string>;
      csrf?: string;
      body?: unknown;
      origin?: string | null;
      secFetchSite?: string;
      nowMs?: () => number;
    } = {},
  ) {
    const headers = new Headers();
    if (origin !== null && (method === "POST" || origin !== ORIGIN)) {
      headers.set("Origin", origin);
    }
    if (secFetchSite) headers.set("Sec-Fetch-Site", secFetchSite);
    if (jar && jar.size > 0) headers.set("Cookie", cookieHeader(jar));
    if (csrf) headers.set("X-Private-CSRF", csrf);
    let payload: string | undefined;
    if (method === "POST") {
      headers.set("Content-Type", "application/json");
      payload = JSON.stringify(body ?? {});
    }
    const req = new Request(`${ORIGIN}/api/private${path}`, {
      method,
      headers,
      body: payload,
    });
    return handlePrivateRequest(req, { PRIVATE_DB: d1, PRIVATE_HOST: HOST }, { nowMs });
  }

  it("blocks all unauthenticated data requests with 401 and enforces no-store security headers", async () => {
    const d1 = new MockD1Database();
    await seedSyntheticChoiceD1(d1);

    for (const path of ["/overview", "/catalog", "/series?code=cn_cpi_yoy", "/topic?topic=china_macro"]) {
      const res = await callWorker(d1, path);
      expect(res.status).toBe(401);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store, max-age=0");
      expect(res.headers.get("X-Robots-Tag")).toContain("noindex");
      expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    }

    const crossOrigin = await callWorker(d1, "/auth/login", {
      method: "POST",
      origin: "https://evil.example",
      body: { password: "x" },
    });
    expect(crossOrigin.status).toBe(403);
  });

  it("completes full first-use web activation, login, multi-device revocation on password change, and re-login", async () => {
    let clock = 1_767_000_000_000;
    const nowMs = () => clock;
    const d1 = new MockD1Database();
    const { initialPassword, activationCode } = await seedSyntheticChoiceD1(d1, {
      nowSec: Math.floor(clock / 1000),
    });

    // 1. Health reports activationRequired=true, authConfigured=false, snapshotReady=true
    const health1 = await callWorker(d1, "/health", { nowMs });
    expect(health1.status).toBe(200);
    const h1 = privateContract.health.parse(await health1.json());
    expect(h1).toEqual({
      service: "macro-private-v3",
      configured: true,
      authConfigured: false,
      snapshotReady: true,
      activationRequired: true,
    });

    // 2. Pre-activation session issues pre cookie + CSRF + activationRequired=true
    const jarA = new Map<string, string>();
    const s1 = await callWorker(d1, "/auth/session", { jar: jarA, nowMs });
    expect(s1.status).toBe(200);
    extractCookies(s1, jarA);
    expect(jarA.has("macro_private_pre")).toBe(true);
    const s1Body = privateContract.session.parse(await s1.json());
    expect(s1Body.authenticated).toBe(false);
    if (!s1Body.authenticated) expect(s1Body.activationRequired).toBe(true);

    // 3. Initial password cannot log in before activation
    const badLogin = await callWorker(d1, "/auth/login", {
      method: "POST",
      jar: jarA,
      csrf: s1Body.csrfToken,
      body: { password: initialPassword },
      nowMs,
    });
    expect(badLogin.status).toBe(401);

    // 4. Reject weak/reused password during activation
    const weakAct = await callWorker(d1, "/auth/activate", {
      method: "POST",
      jar: jarA,
      csrf: s1Body.csrfToken,
      body: {
        initialPassword,
        activationCode,
        newPassword: "123456789012345678",
        confirmPassword: "123456789012345678",
      },
      nowMs,
    });
    expect(weakAct.status).toBe(400);

    // 5. Valid activation returns 204, clears cookies, does NOT auto-login
    const firstOwnerPassword = "Owner-Strong-Password-Alpha-2026!";
    const okAct = await callWorker(d1, "/auth/activate", {
      method: "POST",
      jar: jarA,
      csrf: s1Body.csrfToken,
      body: {
        initialPassword,
        activationCode,
        newPassword: firstOwnerPassword,
        confirmPassword: firstOwnerPassword,
      },
      nowMs,
    });
    expect(okAct.status).toBe(204);
    extractCookies(okAct, jarA);
    expect(jarA.has("macro_private_sid")).toBe(false);

    // 6. Health now shows authConfigured=true and no activationRequired
    const h2 = privateContract.health.parse(await (await callWorker(d1, "/health", { nowMs })).json());
    expect(h2.authConfigured).toBe(true);
    expect(h2.activationRequired).toBeUndefined();

    // 7. Replaying activation fails with 409
    const sReplay = await callWorker(d1, "/auth/session", { jar: jarA, nowMs });
    extractCookies(sReplay, jarA);
    const sReplayBody = privateContract.session.parse(await sReplay.json());
    const replayAct = await callWorker(d1, "/auth/activate", {
      method: "POST",
      jar: jarA,
      csrf: sReplayBody.csrfToken,
      body: {
        initialPassword,
        activationCode,
        newPassword: "Another-Strong-Password-2026!",
        confirmPassword: "Another-Strong-Password-2026!",
      },
      nowMs,
    });
    expect(replayAct.status).toBe(409);

    // 8. Device A and Device B log in concurrently
    const loginA = await callWorker(d1, "/auth/login", {
      method: "POST",
      jar: jarA,
      csrf: sReplayBody.csrfToken,
      body: { password: firstOwnerPassword },
      nowMs,
    });
    expect(loginA.status).toBe(200);
    extractCookies(loginA, jarA);
    const ownerA = privateContract.owner.parse(await loginA.json());

    const jarB = new Map<string, string>();
    const preB = await callWorker(d1, "/auth/session", { jar: jarB, nowMs });
    extractCookies(preB, jarB);
    const preBBody = privateContract.session.parse(await preB.json());
    const loginB = await callWorker(d1, "/auth/login", {
      method: "POST",
      jar: jarB,
      csrf: preBBody.csrfToken,
      body: { password: firstOwnerPassword },
      nowMs,
    });
    expect(loginB.status).toBe(200);
    extractCookies(loginB, jarB);
    privateContract.owner.parse(await loginB.json());

    // 9. GET /auth/session does NOT touch idle timer
    clock += 800_000; // 800s elapsed (< 900s idle)
    const pollA = await callWorker(d1, "/auth/session", { jar: jarA, nowMs });
    expect(pollA.status).toBe(200);
    const pollBody = privateContract.owner.parse(await pollA.json());
    expect(pollBody.expiresIn).toBeLessThanOrEqual(100);

    // 10. Device A changes password -> 204 and revokes BOTH Device A and Device B immediately
    const secondOwnerPassword = "Owner-Rotated-Password-Beta-2026!";
    const changeRes = await callWorker(d1, "/auth/change-password", {
      method: "POST",
      jar: jarA,
      csrf: ownerA.csrfToken,
      body: {
        currentPassword: firstOwnerPassword,
        newPassword: secondOwnerPassword,
        confirmPassword: secondOwnerPassword,
      },
      nowMs,
    });
    expect(changeRes.status).toBe(204);
    extractCookies(changeRes, jarA);

    // Device B is immediately locked out (401)
    expect((await callWorker(d1, "/overview", { jar: jarB, nowMs })).status).toBe(401);

    // Old password rejected, new password succeeds
    const jarC = new Map<string, string>();
    const preC = await callWorker(d1, "/auth/session", { jar: jarC, nowMs });
    extractCookies(preC, jarC);
    const preCBody = privateContract.session.parse(await preC.json());
    expect(
      (
        await callWorker(d1, "/auth/login", {
          method: "POST",
          jar: jarC,
          csrf: preCBody.csrfToken,
          body: { password: firstOwnerPassword },
          nowMs,
        })
      ).status,
    ).toBe(401);

    const relogin = await callWorker(d1, "/auth/login", {
      method: "POST",
      jar: jarC,
      csrf: preCBody.csrfToken,
      body: { password: secondOwnerPassword },
      nowMs,
    });
    expect(relogin.status).toBe(200);
    extractCookies(relogin, jarC);
    const ownerC = privateContract.owner.parse(await relogin.json());

    // Logout revokes Device C cleanly
    const out = await callWorker(d1, "/auth/logout", {
      method: "POST",
      jar: jarC,
      csrf: ownerC.csrfToken,
      body: {},
      nowMs,
    });
    expect(out.status).toBe(200);
    privateContract.logout.parse(await out.json());
    expect((await callWorker(d1, "/overview", { jar: jarC, nowMs })).status).toBe(401);
  });

  it("enforces sliding-window 429 rate limiting after 5 failed attempts", async () => {
    const d1 = new MockD1Database();
    await seedSyntheticChoiceD1(d1);
    const jar = new Map<string, string>();
    const pre = await callWorker(d1, "/auth/session", { jar });
    extractCookies(pre, jar);
    const { csrfToken } = privateContract.session.parse(await pre.json());

    for (let i = 0; i < 5; i++) {
      const res = await callWorker(d1, "/auth/login", {
        method: "POST",
        jar,
        csrf: csrfToken,
        body: { password: "wrong-password" },
      });
      expect(res.status).toBe(401);
    }
    const sixth = await callWorker(d1, "/auth/login", {
      method: "POST",
      jar,
      csrf: csrfToken,
      body: { password: "wrong-password" },
    });
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("serves overview, catalog, series detail, all 12 topics, compare, and CSV export matching Zod contracts", async () => {
    const d1 = new MockD1Database();
    const { initialPassword, activationCode } = await seedSyntheticChoiceD1(d1);

    // Activate & login
    const jar = new Map<string, string>();
    let pre = await callWorker(d1, "/auth/session", { jar });
    extractCookies(pre, jar);
    let csrf = privateContract.session.parse(await pre.json()).csrfToken;
    const pw = "Research-Analyst-Strong-Key-2026!";
    expect(
      (
        await callWorker(d1, "/auth/activate", {
          method: "POST",
          jar,
          csrf,
          body: { initialPassword, activationCode, newPassword: pw, confirmPassword: pw },
        })
      ).status,
    ).toBe(204);

    jar.clear();
    pre = await callWorker(d1, "/auth/session", { jar });
    extractCookies(pre, jar);
    csrf = privateContract.session.parse(await pre.json()).csrfToken;
    const login = await callWorker(d1, "/auth/login", {
      method: "POST",
      jar,
      csrf,
      body: { password: pw },
    });
    extractCookies(login, jar);
    const owner = privateContract.owner.parse(await login.json());

    // Overview latest & specific month
    const ov = privateContract.overview.parse(await (await callWorker(d1, "/overview", { jar })).json());
    expect(ov.items).toHaveLength(16);
    expect(ov.availableMonths).toContain("2025-02");

    const ovMonth = privateContract.overview.parse(
      await (await callWorker(d1, "/overview?month=2025-02", { jar })).json(),
    );
    expect(ovMonth.month).toBe("2025-02");

    // Catalog filters
    const catAll = privateContract.catalog.parse(await (await callWorker(d1, "/catalog", { jar })).json());
    expect(catAll.items.length).toBeGreaterThanOrEqual(20);
    const catDerived = privateContract.catalog.parse(
      await (await callWorker(d1, "/catalog?kind=derived", { jar })).json(),
    );
    expect(catDerived.items.every((i) => i.recordType === "derived")).toBe(true);

    // Series detail with calendar gap check (2025-03 missing in cn_cpi_yoy)
    const detail = privateContract.detail.parse(
      await (await callWorker(d1, "/series?code=cn_cpi_yoy", { jar })).json(),
    );
    expect(detail.gaps.missingPeriods).toEqual(["2025-03"]);
    expect(detail.stats.validCount).toBe(3);
    expect(detail.cutoffMode).toBe("strict_obs_date");

    // All 12 topics validate cleanly
    for (const topic of privateTopics) {
      const bundleRes = await callWorker(d1, `/topic?topic=${topic.id}`, { jar });
      expect(bundleRes.status).toBe(200);
      const bundle = privateContract.bundle.parse(await bundleRes.json());
      expect(bundle.topic).toBe(topic.id);
      if (topic.id === "business_cycle") {
        expect(bundle.cycle).not.toBeNull();
        expect(bundle.cycle?.trajectory.some((pt) => pt.quadrant === "过热")).toBe(true);
      }
    }

    // Compare with mixed frequency + currency + futures/spot warnings
    const cmpRes = await callWorker(d1, "/compare", {
      method: "POST",
      jar,
      csrf: owner.csrfToken,
      body: {
        codes: ["gl_brent_spot_month", "cn_shfe_gold_close"],
        align: "monthly_eom",
        normalize: true,
      },
    });
    expect(cmpRes.status).toBe(200);
    const cmp = privateContract.comparison.parse(await cmpRes.json());
    expect(cmp.cutoffMode).toBe("strict_obs_date");
    const explicit = await callWorker(d1, "/compare", {
      method: "POST", jar, csrf: owner.csrfToken,
      body: { codes: ["gl_brent_spot_month", "cn_shfe_gold_close"], align: "monthly_eom",
        normalize: true, cutoffMode: "strict_obs_date" },
    });
    const strict = privateContract.comparison.parse(await explicit.json());
    expect(strict.cutoffMode).toBe(cmp.cutoffMode);
    expect(strict.rows).toEqual(cmp.rows);
    expect(cmp.warnings.some((w) => w.includes("混频"))).toBe(true);
    expect(cmp.warnings.some((w) => w.includes("不同币种"))).toBe(true);
    expect(cmp.warnings.some((w) => w.includes("期货与现货"))).toBe(true);

    // Export CSV
    const expRes = await callWorker(d1, "/export", {
      method: "POST",
      jar,
      csrf: owner.csrfToken,
      body: { codes: ["cn_cpi_yoy", "cn_ppi_yoy"], align: "exact" },
    });
    expect(expRes.status).toBe(200);
    expect(expRes.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(expRes.headers.get("Content-Disposition")).toContain("macro-private-v3.csv");
    const csv = await expRes.text();
    expect(csv.startsWith("# macro-finance-private-v3 ")).toBe(true);
    const header = (text: string) => JSON.parse(text.split("\n")[0].slice("# macro-finance-private-v3 ".length));
    expect(header(csv)).toMatchObject({ transform: "raw", cutoffMode: "strict_obs_date" });
    expect(header(csv)).not.toHaveProperty("columnMeta");
    const transformed = await callWorker(d1, "/export", {
      method: "POST", jar, csrf: owner.csrfToken,
      body: { codes: ["cn_cpi_yoy", "cn_ppi_yoy"], align: "exact", end: "2025-03-14",
        cutoffMode: "calendar_period_overlap", normalize: true, transform: "index100", baseMode: "first_valid" },
    });
    expect(transformed.status).toBe(200);
    expect(header(await transformed.text())).toMatchObject({
      transform: "index100", cutoffMode: "calendar_period_overlap", end: "2025-03-14",
      columnMeta: { cn_cpi_yoy: { transform: "index100" }, cn_ppi_yoy: { transform: "index100" } },
    });
    expect(csv).toContain(
      "period,as_of,partial,date_mismatch,cn_cpi_yoy,cn_cpi_yoy__obs_date,cn_cpi_yoy__publish_date,cn_ppi_yoy,cn_ppi_yoy__obs_date,cn_ppi_yoy__publish_date",
    );
  });
});
