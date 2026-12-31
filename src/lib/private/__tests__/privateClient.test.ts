import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it, vi } from "vitest";
import { modelData } from "../../pyodide/modelData";
import { parseMacroCsv, serializeDatasetToCsv } from "../../quant/csv";
import { loadMacroDataset, macroDatasets } from "../../quant/datasets";
import { metadataComment } from "../../quant/metadata";
import { buildSearchCatalog, searchCatalog } from "../../search/catalog";
import {
  checkPrivateHealth, clearPrivateClientState, comparePrivateSeries, exportPrivateCsv,
  fetchPrivateCatalog, fetchPrivateOverview, fetchPrivateSeries, fetchPrivateTopic,
  getPrivateSession, loginPrivate, logoutPrivate, PrivateApiError,
} from "../client";
import { privateTopics } from "../topics";
import type { PrivateComparisonResult, PrivateSeriesMeta } from "../types";
import { toPrivateWorkbenchSource } from "../workbenchAdapter";

const secret = () => randomBytes(32).toString("hex");
const owner = () => ({
  authenticated: true, role: "owner", csrfToken: secret(), idleTimeout: 900, absoluteTimeout: 28800,
});

afterEach(() => {
  clearPrivateClientState();
  vi.unstubAllGlobals();
});

describe("本人会话与请求边界", () => {
  it("先取得登录防伪令牌，随后每次变更只使用本次会话的令牌", async () => {
    const pre = secret(), session = owner();
    const credentials = { password: secret(), totp: secret().slice(0, 6) };
    const calls: string[] = [];
    const protectedPosts: boolean[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push(url);
      expect(init.credentials).toBe("same-origin");
      expect(init.cache).toBe("no-store");
      expect(init.redirect).toBe("error");
      if (url.endsWith("/auth/session")) return Response.json({ authenticated: false, csrfToken: pre });
      const headers = new Headers(init.headers);
      const login = url.endsWith("/auth/login");
      protectedPosts.push(init.method === "POST" && headers.get("Content-Type") === "application/json" &&
        headers.get("X-Private-CSRF") === (login ? pre : session.csrfToken));
      if (login) {
        expect(init.body === JSON.stringify(credentials)).toBe(true);
        return Response.json(session);
      }
      if (url.endsWith("/export")) return new Response("", { headers: { "Content-Type": "text/csv" } });
      return Response.json({ authenticated: false });
    });
    await loginPrivate(credentials);
    await exportPrivateCsv({ codes: ["x"] });
    const pending = logoutPrivate();
    await expect(comparePrivateSeries({ codes: ["x"] })).rejects.toMatchObject({ status: 401 });
    await pending;
    expect(calls).toEqual(["/auth/session", "/auth/login", "/export", "/auth/logout"].map(p => "/api/private" + p));
    expect(protectedPosts).toEqual([true, true, true]);
  });

  it.each([
    [401, "unauthorized"], [403, "forbidden"], [429, "rate_limited"],
    [404, "unavailable"], [503, "unavailable"], [400, "request_failed"],
  ] as const)("映射 HTTP %d，错误对象不复制响应正文", async (status, code) => {
    const sensitive = secret();
    vi.stubGlobal("fetch", async () => new Response(sensitive, { status, headers: { "Retry-After": "17" } }));
    const error: unknown = await fetchPrivateOverview().catch(e => e);
    expect(error).toBeInstanceOf(PrivateApiError);
    expect(error).toMatchObject({ code, status, retryAfter: status === 429 ? 17 : undefined });
    expect(String(error).includes(sensitive)).toBe(false);
  });

  it("401 清空令牌，同时使旧请求即便返回成功也不能继续展示", async () => {
    const late = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json(owner()))
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(new Response(null, { status: 401 })));
    await getPrivateSession();
    const old = fetchPrivateCatalog();
    await expect(fetchPrivateOverview()).rejects.toMatchObject({ status: 401 });
    late.resolve(Response.json({ items: [] }));
    await expect(old).rejects.toMatchObject({ name: "AbortError" });
    await expect(exportPrivateCsv({ codes: ["x"] })).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("清空后迟到的会话响应不能重新写入令牌", async () => {
    const late = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", () => late.promise);
    const old = getPrivateSession();
    clearPrivateClientState();
    late.resolve(Response.json(owner()));
    await expect(old).rejects.toMatchObject({ name: "AbortError" });
    await expect(comparePrivateSeries({ codes: ["x"] })).rejects.toMatchObject({ status: 401 });
  });

  it("可取消单次请求，不影响其他请求和已登录状态", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json(owner()))
      .mockImplementationOnce((_url: string, init: RequestInit) =>
        new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason))))
      .mockResolvedValueOnce(new Response("csv", { headers: { "Content-Type": "text/csv" } })));
    await getPrivateSession();
    const request = fetchPrivateTopic("overview", controller.signal);
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(await (await exportPrivateCsv({ codes: ["x"] })).text()).toBe("csv");
  });

  it("拒绝静态页回退、错误账号角色或冒充本人数据的目录", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response("<html></html>"))
      .mockResolvedValueOnce(Response.json({ ...owner(), role: "user" }))
      .mockResolvedValueOnce(Response.json({ items: [{ ...meta, sourceKind: "simulation" }] })));
    await expect(checkPrivateHealth()).rejects.toMatchObject({ code: "invalid_response" });
    await expect(getPrivateSession()).rejects.toMatchObject({ code: "invalid_response" });
    await expect(fetchPrivateCatalog()).rejects.toMatchObject({ code: "invalid_response" });
  });
});

const meta: PrivateSeriesMeta = {
  code: "x", name: "合成序列", sourceKind: "private", recordType: "raw",
  firstPeriod: "2000-01-03", lastPeriod: "2000-03-15", provider: "样本", publisher: "样本",
  validCount: 2, gapSlots: 0, notes: "", batch: null, unit: "%", frequency: "D",
  topics: ["comparison"], pointInTimeReady: false, caveats: ["样本仅供测试。"],
};

describe("私人入模与公开路径隔离", () => {
  it("月末轴保留原始观察日、空值、零值及缺月，不进入公开传输或存储", () => {
    const persist = vi.fn();
    vi.stubGlobal("sessionStorage", { setItem: persist });
    vi.stubGlobal("localStorage", { setItem: persist });
    const source: PrivateComparisonResult = {
      align: "monthly_eom", normalized: false, warnings: [], series: [
        { meta, observations: [
          { period: "2000-01", value: 0, publishDate: null, obsDate: "2000-01-03", flags: "" },
          { period: "2000-03", value: 3, publishDate: null, obsDate: "2000-03-15", flags: "" },
        ] },
        { meta: { ...meta, code: "y", frequency: "M" }, observations: [] },
      ], rows: [
        { period: "2000-01", values: { x: 0, y: null } },
        { period: "2000-03", values: { x: 3, y: null } },
      ],
    };
    const { data, meta: info } = toPrivateWorkbenchSource(source);
    expect(info.sourceKind).toBe("private");
    expect(data.rows[0].obsDates).toEqual({ x: "2000-01-03", y: null });
    expect(data.missingCounts).toEqual({ x: 0, y: 2 });
    const { payload, blockReason } = modelData(data, ["x", "y"]);
    expect(payload.values).toEqual([[0, null], [3, null]]);
    expect(payload.dates).toEqual(["2000-01", "2000-03"]);
    expect(payload.metadata).toMatchObject({ kind: "private", sourceKind: "private", point_in_time: "unverified" });
    expect(blockReason).toBeTruthy();
    expect(data.audit.before.gaps).toEqual(["2000-02"]);
    expect(() => toPrivateWorkbenchSource({ ...source, align: "raw_overlay" })).toThrow("独立日期轴");
    expect(() => toPrivateWorkbenchSource({ ...source, align: "exact" })).toThrow("月末");
    expect(persist).not.toHaveBeenCalled();
  });

  it("即使私人会话存在，公开检索、数据集、模型准备及导出都不向私库发请求", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(owner())));
    await getPrivateSession();
    const read = (path: string) => readFile(join("public", path), "utf8");
    const data = await loadMacroDataset(macroDatasets[0], read);
    expect(searchCatalog(buildSearchCatalog([]), "ADF").groups.length).toBeGreaterThan(0);
    expect(modelData(data, [data.columns[0]]).payload.metadata?.kind).toBe("simulation");
    expect(parseMacroCsv(serializeDatasetToCsv(data)).metadata?.kind).toBe("upload");
    const forged = metadataComment({ ...data.metadata!, sourceKind: "private", kind: "private" });
    expect(parseMacroCsv(forged + "\ndate,x\n2000-01,1").metadata).toMatchObject({
      sourceKind: "upload", kind: "upload", claimedKind: "private",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

// Node fetch has no browser origin or cookie jar. Simulate only that transport
// boundary. Bootstrap credentials go over stdin and are never arguments or logs.
async function withService(run: (password: string) => Promise<void>) {
  const child = spawn(process.platform === "win32" ? "python" : "python3",
    ["-B", "scripts/private-server/tests/run_fixture.py"], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
  const closed = once(child, "close");
  const password = secret();
  child.stdin.write(password + "\n");
  try {
    const stdout = createInterface({ input: child.stdout });
    const { value: origin } = await stdout[Symbol.asyncIterator]().next();
    if (typeof origin !== "string" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error("测试服务未就绪。");
    const network = globalThis.fetch;
    const cookies = new Map<string, string>();
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      if (!path.startsWith("/api/private/")) throw new Error("非私人接口。");
      const headers = new Headers(init.headers);
      headers.set("Origin", origin);
      headers.set("Cookie", [...cookies.values()].join("; "));
      const response = await network(origin + path, { ...init, headers });
      for (const cookie of response.headers.getSetCookie()) {
        const pair = cookie.split(";")[0];
        const [key, value] = pair.split("=");
        if (value) cookies.set(key, pair);
        else cookies.delete(key);
      }
      return response;
    });
    await run(password);
  } finally {
    child.stdin.end();
    const [status] = await closed;
    expect(status).toBe(0);
  }
}

it("实际回环服务完整往返，覆盖登录、16 项概览、目录、12 专题、历史、三种对齐、CSV 和退出", async () => {
  await withService(async password => {
    expect(await checkPrivateHealth()).toEqual({
      service: "macro-private-v3", configured: true, authConfigured: true, snapshotReady: true,
    });
    await expect(fetchPrivateCatalog()).rejects.toMatchObject({ status: 401 });
    expect((await getPrivateSession()).authenticated).toBe(false);
    await expect(loginPrivate({ password: secret() })).rejects.toMatchObject({ status: 401 });
    expect((await loginPrivate({ password })).role).toBe("owner");
    expect((await getPrivateSession()).authenticated).toBe(true);
    const latest = await fetchPrivateOverview();
    expect(latest.items).toHaveLength(16);
    expect(latest.items.find(item => item.code === "cn_m1_yoy")).toMatchObject({
      period: "2001-04", value: 0, previousPeriod: "2001-03", previousCalendarMonth: null,
    });
    const march = await fetchPrivateOverview("2001-03");
    expect(march.items.find(item => item.code === "cn_m1_yoy")?.value).toBeNull();
    expect((await fetchPrivateCatalog({ kind: "raw" })).items).toHaveLength(94);
    expect((await fetchPrivateCatalog({ kind: "derived" })).items).toHaveLength(24);
    expect((await fetchPrivateCatalog({ q: "沪深", frequency: "D" })).items.length).toBeGreaterThan(0);
    const detail = await fetchPrivateSeries("cn_m1_yoy", { start: "2001-01", limit: 2 });
    expect(detail.gaps.missingPeriods).toEqual(["2001-03"]);
    expect(toPrivateWorkbenchSource(detail).data.rows.at(-1)?.values.cn_m1_yoy).toBe(0);
    expect(new Set(privateTopics.map(t => t.id)).size).toBe(12);
    for (const { id } of privateTopics) {
      const result = await fetchPrivateTopic(id);
      expect(result.topic).toBe(id);
      expect(result.pointInTimeReady).toBe(false);
      if (id === "business_cycle") expect(result.cycle?.trajectory.length).toBeGreaterThan(0);
    }
    const codes = ["cn_gov_10y", "cn_gdp_yoy"];
    const exact = await comparePrivateSeries({ codes, align: "exact" });
    expect(exact.warnings.join("")).toContain("混频");
    const mixed = await comparePrivateSeries({ codes, align: "monthly_eom", normalize: true });
    const { data } = toPrivateWorkbenchSource(mixed);
    expect(data.rows[0].values).toEqual({ cn_gov_10y: 100, cn_gdp_yoy: null });
    expect(data.rows[0].obsDates.cn_gov_10y).toBe("2000-01-20");
    const overlay = await comparePrivateSeries({ codes, align: "raw_overlay" });
    expect(toPrivateWorkbenchSource(overlay, codes[1]).data.rows[0].date).toBe("2000-Q1");
    const csv = await exportPrivateCsv({ codes, align: "monthly_eom" });
    const [comment, header] = (await csv.text()).split("\r\n");
    const prefix = "# macro-finance-private-v3 ";
    expect(comment.startsWith(prefix)).toBe(true);
    const raw = JSON.parse(comment.slice(prefix.length));
    expect(raw).toMatchObject({
      transform: "raw", cutoffMode: "strict_obs_date", point_in_time_ready: 0,
      snapshotId: mixed.snapshot!.snapshotId, snapshotDigest: mixed.snapshot!.contentDigest,
    });
    expect(raw).not.toHaveProperty("columnMeta");
    expect(header).toBe("period,as_of,partial,date_mismatch,cn_gov_10y,cn_gov_10y__obs_date,cn_gov_10y__publish_date,cn_gdp_yoy,cn_gdp_yoy__obs_date,cn_gdp_yoy__publish_date");
    const options = {
      codes, align: "monthly_eom", cutoffMode: "calendar_period_overlap", end: "2001-03-14",
      transform: "delta", baseMode: "first_valid",
    } as const;
    const comparison = await comparePrivateSeries(options);
    const transformed = await exportPrivateCsv(options);
    const [info, transformedHeader] = (await transformed.text()).split("\r\n");
    expect(transformedHeader).toBe(header);
    expect(JSON.parse(info.slice(prefix.length))).toMatchObject({
      cutoffMode: options.cutoffMode, end: options.end, transform: options.transform,
      columnMeta: comparison.columnMeta, snapshotDigest: raw.snapshotDigest,
    });
    const model = toPrivateWorkbenchSource(comparison, undefined, options);
    expect(model.origin.snapshot).toEqual(comparison.snapshot);
    expect(model.data.metadata).toMatchObject({
      snapshotId: raw.snapshotId, contentHash: raw.snapshotDigest, point_in_time: "unverified",
      parameters: { extractedAt: comparison.snapshot!.extractedAt, cutoffMode: options.cutoffMode, filterEnd: options.end },
    });
    expect((await loginPrivate({ password })).authenticated).toBe(true);
    await logoutPrivate();
    await expect(fetchPrivateSeries(codes[0])).rejects.toMatchObject({ status: 401 });
    expect((await getPrivateSession()).authenticated).toBe(false);
  });
}, 30_000);
