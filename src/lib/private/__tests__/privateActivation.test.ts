// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { randomUUID } from "node:crypto";
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrivateWorkspace } from "@/components/private/PrivateWorkspace";
import {
  activatePrivate, changePrivatePassword, clearPrivateClientState,
  getPrivateSession, setPendingPrivateLogout,
} from "@/lib/private/client";
import type { PrivateOverview, PrivateOwnerSession } from "@/lib/private/types";
import { button, click, mount } from "@/lib/content/__tests__/dom";

const readyHealth = {
  service: "macro-private-v3", configured: true, authConfigured: true, snapshotReady: true,
};
const activationHealth = {
  service: "macro-private-v3", configured: true, authConfigured: false, snapshotReady: true, activationRequired: true,
};
const ownerSession = (): PrivateOwnerSession => ({
  authenticated: true, role: "owner", csrfToken: randomUUID(), idleTimeout: 900, absoluteTimeout: 28800, expiresIn: 900,
});
const overview: PrivateOverview = {
  month: null, availableMonths: ["2001-02"],
  items: Array.from({ length: 16 }, (_, i) => ({
    position: i + 1, code: "t" + i, label: "合成门禁样本", market: "样本", period: "2001-02", value: i,
    previousPeriod: "2001-01", previousCalendarMonth: null, displayUnit: "", pointInTimeReady: false,
  })),
};

async function fill(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

afterEach(() => {
  clearPrivateClientState();
  setPendingPrivateLogout(false);
  try { sessionStorage.clear(); } catch {}
  vi.unstubAllGlobals();
});

describe("V4.1 B01–B08 · 首次激活、网页改密与中断恢复", () => {
  it("B01/B03: activationRequired=true 显示 4 字段首次激活表单，204 后不自动登录，切换至正常登录", async () => {
    let activated = false;
    let current: PrivateOwnerSession | undefined;
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const path = url.replace(/^\/api\/private/, "");
      calls.push(path);
      if (path === "/health") return Response.json(activated ? readyHealth : activationHealth);
      if (path === "/auth/session") {
        if (current) return Response.json(current);
        return Response.json(activated
          ? { authenticated: false, csrfToken: randomUUID() }
          : { authenticated: false, csrfToken: randomUUID(), activationRequired: true });
      }
      if (path === "/auth/activate") {
        const body = JSON.parse(String(init.body));
        expect(Object.keys(body).sort()).toEqual(["activationCode", "confirmPassword", "initialPassword", "newPassword"]);
        activated = true;
        return new Response(null, { status: 204 });
      }
      if (path === "/auth/login") {
        current = ownerSession();
        return Response.json(current);
      }
      if (path === "/overview") return Response.json(overview);
      return Response.json({ items: [] });
    });

    const ui = await mount(createElement(PrivateWorkspace));
    expect(ui.querySelector(".private-activation-form")).toBeTruthy();
    expect(ui.textContent).toContain("首次使用 · 设置网站密码");
    expect(ui.querySelector("table")).toBeNull();
    // Inputs carry no name attribute (no GET fallback).
    for (const input of ui.querySelectorAll<HTMLInputElement>(".private-activation-form input")) {
      expect(input.type).toBe("password");
      expect(input.hasAttribute("name")).toBe(false);
    }

    const pwd = "StrongOwnerPass_2026!@#";
    await fill(ui.querySelector<HTMLInputElement>('[data-field="initialPassword"]')!, "init-temp-pass");
    await fill(ui.querySelector<HTMLInputElement>('[data-field="activationCode"]')!, "A".repeat(32));
    await fill(ui.querySelector<HTMLInputElement>('[data-field="newPassword"]')!, pwd);
    await fill(ui.querySelector<HTMLInputElement>('[data-field="confirmPassword"]')!, pwd);
    await click(button(ui, "激活并设置密码"));

    // Must NOT auto-login; switches cleanly to normal login form with notice.
    expect(ui.querySelector(".private-activation-form")).toBeNull();
    expect(ui.querySelector(".private-login-form")).toBeTruthy();
    expect(ui.querySelector("table")).toBeNull();
    expect(ui.textContent).toContain("请使用新密码重新登录");
    expect(calls).toEqual(["/health", "/auth/session", "/auth/activate", "/auth/session"]);

    // Now log in with new password and confirm overview renders.
    await fill(ui.querySelector<HTMLInputElement>('[type="password"]')!, pwd);
    await click(button(ui, "解锁私人研究工作台"));
    expect(ui.textContent).toContain("合成门禁样本");
  });

  it("B04: 长度不足 15、超 128、不一致、纯数字或复用旧密码在发送前拦截", async () => {
    const fetchSpy = vi.fn().mockResolvedValueOnce(Response.json({
      authenticated: false, csrfToken: randomUUID(), activationRequired: true,
    }));
    vi.stubGlobal("fetch", fetchSpy);
    await getPrivateSession();
    const base = { initialPassword: "init-pass-12345", activationCode: "B".repeat(32) };
    await expect(activatePrivate({ ...base, newPassword: "short14chars!!", confirmPassword: "short14chars!!" }))
      .rejects.toMatchObject({ code: "invalid_new_password" });
    await expect(activatePrivate({ ...base, newPassword: "x".repeat(129), confirmPassword: "x".repeat(129) }))
      .rejects.toMatchObject({ code: "invalid_new_password" });
    await expect(activatePrivate({ ...base, newPassword: "1".repeat(20), confirmPassword: "1".repeat(20) }))
      .rejects.toMatchObject({ code: "invalid_new_password" });
    await expect(activatePrivate({ ...base, newPassword: base.initialPassword, confirmPassword: base.initialPassword }))
      .rejects.toMatchObject({ code: "invalid_new_password" });
    await expect(activatePrivate({ ...base, newPassword: "ValidStrongPass_1", confirmPassword: "ValidStrongPass_2" }))
      .rejects.toMatchObject({ code: "password_mismatch" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("B06: 已登录在账户安全改密，204 清屏、广播锁屏并返回正常登录", async () => {
    let current: PrivateOwnerSession | undefined = ownerSession();
    const broadcast: string[] = [];
    class FakeChannel {
      onmessage: ((e: MessageEvent) => void) | null = null;
      postMessage(msg: string) { broadcast.push(msg); }
      close() {}
    }
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    vi.stubGlobal("fetch", async (url: string) => {
      const path = url.replace(/^\/api\/private/, "");
      if (path === "/health") return Response.json(readyHealth);
      if (path === "/auth/session") return Response.json(current ?? { authenticated: false, csrfToken: randomUUID() });
      if (path === "/auth/change-password") {
        current = undefined;
        return new Response(null, { status: 204 });
      }
      if (path === "/overview") return Response.json(overview);
      return Response.json({ items: [] });
    });

    const ui = await mount(createElement(PrivateWorkspace));
    expect(ui.textContent).toContain("合成门禁样本");
    await click(button(ui, "账户安全"));
    expect(ui.textContent).toContain("账户安全 · 修改网站密码");

    const oldPwd = "OldStrongPassword_2026!";
    const newPwd = "NewStrongPassword_2027!";
    await fill(ui.querySelector<HTMLInputElement>('[data-field="currentPassword"]')!, oldPwd);
    await fill(ui.querySelector<HTMLInputElement>('[data-field="newPassword"]')!, newPwd);
    await fill(ui.querySelector<HTMLInputElement>('[data-field="confirmPassword"]')!, newPwd);
    await click(button(ui, "保存新密码并全部设备退出"));

    expect(ui.querySelector(".private-login-form")).toBeTruthy();
    expect(ui.querySelector("table")).toBeNull();
    expect(ui.textContent).not.toContain("合成门禁样本");
    expect(ui.textContent).toContain("全部会话已撤销");
    expect(broadcast).toContain("lock");
  });

  it("B08: 改密请求断网返回 password_unconfirmed，不自动重提、不声称成功且清空凭据", async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce(Response.json(ownerSession()))
      .mockRejectedValueOnce(new TypeError("network down"));
    vi.stubGlobal("fetch", fetchSpy);
    await getPrivateSession();
    await expect(changePrivatePassword({
      currentPassword: "OldStrongPassword_2026!",
      newPassword: "NewStrongPassword_2027!",
      confirmPassword: "NewStrongPassword_2027!",
    })).rejects.toMatchObject({ code: "password_unconfirmed" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(sessionStorage.length).toBe(0);
  });

  it("A09/B08: 退出未确认时持久化仅布尔标记并展示重试退出按钮，恢复后可确认撤销", async () => {
    let failLogout = true;
    let current: PrivateOwnerSession | undefined = ownerSession();
    vi.stubGlobal("fetch", async (url: string) => {
      const path = url.replace(/^\/api\/private/, "");
      if (path === "/health") return Response.json(readyHealth);
      if (path === "/auth/session") return Response.json(current ?? { authenticated: false, csrfToken: randomUUID() });
      if (path === "/auth/logout") {
        if (failLogout) return new Response(null, { status: 503 });
        current = undefined;
        return Response.json({ authenticated: false });
      }
      if (path === "/overview") return Response.json(overview);
      return Response.json({ items: [] });
    });

    const ui = await mount(createElement(PrivateWorkspace));
    await click(button(ui, "上锁退出"));
    expect(sessionStorage.getItem("macro-private-logout-pending")).toBe("1");
    expect(ui.textContent).toContain("未确认退出");
    expect(button(ui, "重试退出")).toBeTruthy();
    expect(button(ui, "解锁私人研究工作台").disabled).toBe(true);

    failLogout = false;
    await click(button(ui, "重试退出"));
    expect(sessionStorage.getItem("macro-private-logout-pending")).toBeNull();
    expect(ui.textContent).toContain("服务端已确认退出");
  });
});
