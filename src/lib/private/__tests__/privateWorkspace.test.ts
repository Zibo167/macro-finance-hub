// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrivateWorkspace } from "@/components/private/PrivateWorkspace";
import { button, click, mount } from "@/lib/content/__tests__/dom";
import type { PrivateOverview, PrivateOwnerSession } from "../types";

const ready = { service: "macro-private-v3", configured: true, authConfigured: true, snapshotReady: true };
const owner = (): PrivateOwnerSession => ({
  authenticated: true, role: "owner", csrfToken: randomUUID(), idleTimeout: 900, absoluteTimeout: 28800,
});
const label = "合成门禁样本";
const overview: PrivateOverview = {
  month: null, availableMonths: ["2001-02"],
  items: Array.from({ length: 16 }, (_, i) => ({
    position: i + 1, code: "test" + i, label, market: "样本", period: "2001-02", value: i,
    previousPeriod: "2001-01", previousCalendarMonth: null, displayUnit: "", pointInTimeReady: false,
  })),
};

// Exercise the real fetch adapter, including cancellation, without retaining request bodies.
async function open(options: {
  health?: () => Response;
  session?: PrivateOwnerSession;
  login?: () => Response;
  logout?: () => Response | Promise<Response>;
  read?: (path: string) => Response | Promise<Response> | undefined;
} = {}) {
  const calls: string[] = [];
  const reads: AbortSignal[] = [];
  let current = options.session;
  const revocations: boolean[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace(/^\/api\/private/, "");
    calls.push(path);
    if (path === "/health") return options.health?.() ?? Response.json(ready);
    if (path === "/auth/session") return Response.json(current ?? { authenticated: false, csrfToken: randomUUID() });
    if (path === "/auth/login") {
      if (options.login) return options.login();
      current = owner();
      return Response.json(current);
    }
    if (path === "/auth/logout") {
      revocations.push(init.method === "POST" && init.keepalive === true &&
        new Headers(init.headers).get("X-Private-CSRF") === current?.csrfToken);
      current = undefined;
      return options.logout?.() ?? Response.json({ authenticated: false });
    }
    reads.push(init.signal!);
    return options.read?.(path) ?? Response.json(path === "/overview" ? overview : { items: [] });
  });
  const ui = await mount(createElement(PrivateWorkspace));
  return { ui, calls, reads, revocations };
}

async function fill(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(ui: HTMLElement) {
  await fill(ui.querySelector<HTMLInputElement>('[type=password]')!, randomUUID());
  await fill(ui.querySelector<HTMLInputElement>('[name=private-totp]')!, String(Math.floor(100000 + Math.random() * 900000)));
  await click(button(ui, "解锁私人研究工作台"));
}

function locked(ui: HTMLElement) {
  expect(ui.querySelector(".private-login-form")).toBeTruthy();
  expect(ui.querySelector("table,canvas,.private-layout,.private-header,.private-model-stage")).toBeNull();
  expect(ui.textContent?.includes(label)).toBe(false);
  expect([...ui.querySelectorAll("input")].every(field => !field.value)).toBe(true);
}

afterEach(() => vi.useRealTimers());

describe("私人工作台 · 静态壳与服务端身份", () => {
  it.each([
    ["静态 HTML", () => new Response("<html></html>"), "公开静态模式"],
    ["未启用", () => new Response(null, { status: 404 }), "未连接私人研究后端"],
    ["服务不可用", () => new Response(null, { status: 503 }), "暂不可用"],
    ["账号未初始化", () => Response.json({ ...ready, authConfigured: false }), "尚未完成本人账号初始化"],
    ["无快照", () => Response.json({ ...ready, snapshotReady: false }), "私人快照尚未就绪"],
  ] as const)("%s 不显示表单或数据，重试仅在服务就绪后签发挑战", async (_, health, message) => {
    const { ui, calls } = await open({ health: vi.fn().mockImplementationOnce(health).mockReturnValue(Response.json(ready)) });
    expect(ui.textContent).toContain(message);
    expect(ui.querySelector("form,table")).toBeNull();
    expect(calls).toEqual(["/health"]);
    await click(button(ui, "重新检测私人服务"));
    locked(ui);
    expect(calls).toEqual(["/health", "/health", "/auth/session"]);
  });

  it.each([[401, "口令或动态验证码无效"], [403, "当前账号无权访问"]] as const)(
    "%i 登录被拒，清空口令及动态码，无读取", async (status, message) => {
      const { ui, calls } = await open({ login: () => new Response(label, { status }) });
      locked(ui);
      await submit(ui);
      locked(ui);
      expect(ui.querySelector("[role=alert]")?.textContent).toContain(message);
      expect(calls).toEqual(["/health", "/auth/session", "/auth/login"]);
    },
  );

  it("429 按服务端秒数倒计时，在结束前禁用提交", async () => {
    vi.useFakeTimers();
    const { ui } = await open({ login: () => new Response(null, { status: 429, headers: { "Retry-After": "2" } }) });
    await submit(ui);
    locked(ui);
    const field = ui.querySelector<HTMLInputElement>("[type=password]")!;
    for (const remaining of [2, 1]) {
      expect(field.disabled).toBe(true);
      expect(button(ui, "请稍候").textContent).toContain(remaining + "s");
      await act(async () => vi.advanceTimersByTimeAsync(1000));
    }
    expect(field.disabled).toBe(false);
  });

  it("登录成功才读取，锁定后重登不保留上次的筛选输入和选择", async () => {
    const { ui, calls, revocations } = await open({});
    locked(ui);
    await submit(ui);
    expect(ui.textContent).toContain(label);
    await fill(ui.querySelector<HTMLInputElement>("[type=search]")!, "合成筛选");
    await click(button(ui, "派生指标（"));
    await click(button(ui, "上锁退出"));
    locked(ui);
    expect(revocations).toEqual([true]);
    expect(calls.filter(p => p === "/auth/session")).toHaveLength(1);
    await submit(ui);
    expect(ui.querySelector<HTMLInputElement>("[type=search]")!.value).toBe("");
    expect(button(ui, "全部（").getAttribute("aria-pressed")).toBe("true");
    expect(ui.textContent).toContain(label);
  });
});

describe("私人工作台 · 撤销和过期", () => {
  it("上锁立即中止所有在途请求，忽略取消并迟到的成功响应也不能恢复私人状态", async () => {
    const late = Promise.withResolvers<Response>();
    const revoke = Promise.withResolvers<Response>();
    const { ui, reads, revocations } = await open({
      session: owner(), read: path => path === "/overview" ? late.promise : undefined,
      logout: () => revoke.promise,
    });
    expect(reads).toHaveLength(2);
    expect(reads.every(signal => !signal.aborted)).toBe(true);
    await click(button(ui, "上锁退出"));
    expect(revocations).toEqual([true]);
    expect(reads.every(signal => signal.aborted)).toBe(true);
    locked(ui);
    await act(async () => late.resolve(Response.json(overview)));
    locked(ui);
    await act(async () => revoke.resolve(Response.json({ authenticated: false })));
    locked(ui);
    expect(ui.textContent).toContain("已安全上锁退出");
  });

  it.each([401, 403])("受保护读取返回 %i 即清表并废止并发响应", async status => {
    const denied = Promise.withResolvers<Response>();
    const { ui, reads } = await open({ session: owner(), read: path => path === "/catalog" ? denied.promise : undefined });
    expect(ui.textContent).toContain(label);
    await act(async () => denied.resolve(new Response(null, { status })));
    locked(ui);
    expect(reads.every(signal => signal.aborted)).toBe(true);
  });

  it.each([
    ["空闲", { idleTimeout: 2 }, "空闲已超时"],
    ["绝对", { absoluteTimeout: 2 }, "最长有效期"],
    ["刷新后剩余", { absoluteRemaining: 2 }, "最长有效期"],
  ] as const)("%s 时限到点自动锁定，无轮询宽限期", async (_, timeouts, message) => {
    vi.useFakeTimers();
    const { ui, revocations } = await open({ session: { ...owner(), ...timeouts } });
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(ui.textContent).toContain(label);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    locked(ui);
    expect(ui.textContent).toContain(message);
    expect(revocations).toEqual([true]);
  });

  it("慢查询完成时间不能延长空闲时限", async () => {
    vi.useFakeTimers();
    const late = Promise.withResolvers<Response>();
    const { ui } = await open({
      session: { ...owner(), idleTimeout: 2 }, read: path => path === "/overview" ? late.promise : undefined,
    });
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    await act(async () => late.resolve(Response.json(overview)));
    expect(ui.textContent).toContain(label);
    await act(async () => vi.advanceTimersByTimeAsync(500));
    locked(ui);
  });

  it("页面进入历史缓存前清除数据，恢复文档不重显旧表", async () => {
    const { ui, reads } = await open({ session: owner() });
    expect(ui.textContent).toContain(label);
    await act(async () => { window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
    locked(ui);
    expect(reads.every(signal => signal.aborted)).toBe(true);
    await act(async () => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
    locked(ui);
  });

  it("撤销失败时保留本地门禁，说明服务端状态未确认", async () => {
    const { ui } = await open({ session: owner(), logout: () => new Response(null, { status: 503 }) });
    await click(button(ui, "上锁退出"));
    locked(ui);
    expect(ui.textContent).toContain("未确认退出");
  });
});
