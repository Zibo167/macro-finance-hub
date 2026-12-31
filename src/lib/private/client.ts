"use client";

import type { ZodType } from "zod";
import {
  privateContract, type PrivateActivationPayload, type PrivateCatalogFilters,
  type PrivateChangePasswordPayload, type PrivateComparisonRequest, type PrivateCredentials,
  type PrivateExportRequest, type PrivateSeriesOptions, type PrivateTopicId,
} from "./types";

const prefix = "/api/private";
const logoutRetryKey = "macro-private-logout-pending";
const errors = {
  0: ["network", "无法连接私人服务。"],
  401: ["unauthorized", "请登录本人账号，或重新验证已过期的会话。"],
  403: ["forbidden", "没有权限执行此操作。"],
  404: ["unavailable", "私人服务未启用或资源不可用。"],
  409: ["conflict", "当前账号或激活状态已变化，请先重新检测服务状态。"],
  429: ["rate_limited", "请求过于频繁，请稍后再试。"],
  502: ["invalid_response", "私人服务响应格式不符。"],
  503: ["unavailable", "私人服务暂不可用。"],
} as const;

export type PrivateErrorCode =
  | typeof errors[keyof typeof errors][0]
  | "request_failed"
  | "invalid_input"
  | "invalid_new_password"
  | "password_mismatch"
  | "password_unconfirmed"
  | "password_saved_recheck"
  | "check_first";

export class PrivateApiError extends Error {
  readonly code: PrivateErrorCode;

  constructor(
    readonly status: number,
    readonly retryAfter?: number,
    overrideCode?: PrivateErrorCode,
    overrideMessage?: string,
  ) {
    const [code, message] = errors[status as keyof typeof errors] ?? ["request_failed", "私人请求未完成。"];
    super(overrideMessage ?? message);
    this.name = "PrivateApiError";
    this.code = overrideCode ?? code;
  }
}

let sessionScope = new AbortController();
let auth: { csrfToken: string; authenticated: boolean; activationRequired?: boolean } | undefined;
let revoking: Promise<void> | undefined;
let lastRead = 0;

// Persist only a single boolean retry marker per tab — never credentials or research data.
export function hasPendingPrivateLogout(): boolean {
  try {
    return typeof sessionStorage !== "undefined" && sessionStorage.getItem(logoutRetryKey) === "1";
  } catch {
    return false;
  }
}

export function setPendingPrivateLogout(pending: boolean): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (pending) sessionStorage.setItem(logoutRetryKey, "1");
    else sessionStorage.removeItem(logoutRetryKey);
  } catch {
    // Ignore storage restrictions.
  }
}

// The server updates idle time on receipt, not after computing a slow response.
export function lastPrivateReadStarted() {
  return lastRead;
}

/** Also fence off fetch implementations that resolve after cancellation. */
export function clearPrivateClientState() {
  const expired = sessionScope;
  auth = undefined;
  lastRead = 0;
  sessionScope = new AbortController();
  expired.abort();
}

function query(path: string, values: Record<string, string | number | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  return params.size ? path + "?" + params : path;
}

type Post = { body: object; csrf: string };

async function request<T>(
  path: string, read: (response: Response) => Promise<T>, signal?: AbortSignal, post?: Post, surviveClear = false,
): Promise<T> {
  // Revocation must survive route unmount and page navigation. It carries no data.
  const revocation = path === "/auth/logout" || surviveClear;
  const scope = revocation ? new AbortController().signal : sessionScope.signal;
  const active = signal ? AbortSignal.any([scope, signal]) : scope;
  active.throwIfAborted();
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(prefix + path, {
      method: post ? "POST" : "GET", credentials: "same-origin", cache: "no-store",
      keepalive: revocation,
      redirect: "error", referrerPolicy: "strict-origin", signal: active,
      headers: post && { "Content-Type": "application/json", "X-Private-CSRF": post.csrf },
      body: post && JSON.stringify(post.body),
    });
  } catch {
    active.throwIfAborted();
    throw new PrivateApiError(0);
  }
  active.throwIfAborted();
  if (!response.ok) {
    if (!revocation && (response.status === 401 || response.status === 403)) clearPrivateClientState();
    const retry = response.headers.get("Retry-After");
    // Never forward a server error body, even when a proxy returned an HTML error page.
    throw new PrivateApiError(response.status,
      response.status === 429 && retry && /^\d+$/.test(retry) ? Number(retry) : undefined);
  }

  try {
    const result = await read(response);
    active.throwIfAborted();
    if (auth?.authenticated && !revocation && path !== "/health") {
      lastRead = Math.max(lastRead, started);
    }
    return result;
  } catch {
    active.throwIfAborted();
    throw new PrivateApiError(502);
  }
}

function json<T>(path: string, schema: ZodType<T>, signal?: AbortSignal, post?: Post, surviveClear = false) {
  return request(path, async response => {
    const body: unknown = await response.json();
    return schema.parse(body);
  }, signal, post, surviveClear);
}

function ownerToken() {
  if (!auth?.authenticated) throw new PrivateApiError(401);
  return auth.csrfToken;
}

function codepointLength(value: string) {
  return [...value].length;
}

export function validateNewPasswordInput(
  newPassword: string,
  confirmPassword: string,
  previousPassword: string,
  activationCode?: string,
) {
  if (typeof newPassword !== "string" || typeof confirmPassword !== "string") {
    throw new PrivateApiError(400, undefined, "invalid_input", "请完整填写全部密码字段。");
  }
  const len = codepointLength(newPassword);
  if (len < 15 || len > 128 || !newPassword.trim() || /^\d+$/.test(newPassword)
      || newPassword === previousPassword || (activationCode && newPassword === activationCode)) {
    throw new PrivateApiError(
      400, undefined, "invalid_new_password",
      "新密码需为 15 至 128 个字符，不得为纯数字，且不能与当前密码、初始口令或激活码相同。",
    );
  }
  if (newPassword !== confirmPassword) {
    throw new PrivateApiError(400, undefined, "password_mismatch", "两次输入的新密码不一致，请核对后重试。");
  }
}

export function checkPrivateHealth(signal?: AbortSignal) {
  return json("/health", privateContract.health, signal);
}

export async function getPrivateSession(signal?: AbortSignal) {
  const scope = sessionScope.signal;
  if (revoking) await revoking;
  scope.throwIfAborted();
  const session = await json("/auth/session", privateContract.session, signal);
  scope.throwIfAborted();
  signal?.throwIfAborted();
  if (auth && auth.csrfToken !== session.csrfToken) clearPrivateClientState();
  auth = {
    csrfToken: session.csrfToken,
    authenticated: session.authenticated,
    activationRequired: session.authenticated ? false : Boolean(session.activationRequired),
  };
  return session;
}

export async function loginPrivate({ password, totp }: PrivateCredentials, signal?: AbortSignal) {
  const csrf = auth?.csrfToken;
  clearPrivateClientState();
  const scope = sessionScope.signal;
  if (revoking) await revoking;
  scope.throwIfAborted();
  const challenge = csrf ?? (await json("/auth/session", privateContract.session, signal)).csrfToken;
  scope.throwIfAborted();
  const session = await json("/auth/login", privateContract.owner, signal, {
    csrf: challenge, body: { password, totp },
  });
  scope.throwIfAborted();
  signal?.throwIfAborted();
  clearPrivateClientState();
  auth = { csrfToken: session.csrfToken, authenticated: true, activationRequired: false };
  return session;
}

async function submitPasswordMutation(
  path: "/auth/activate" | "/auth/change-password",
  csrf: string,
  body: object,
  signal?: AbortSignal,
) {
  clearPrivateClientState();
  const scope = sessionScope.signal;
  if (revoking) await revoking;
  scope.throwIfAborted();
  const active = signal ? AbortSignal.any([scope, signal]) : scope;
  active.throwIfAborted();

  let response: Response;
  try {
    response = await fetch(prefix + path, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "same-origin",
      signal: active,
      headers: { "Content-Type": "application/json", "X-Private-CSRF": csrf },
      body: JSON.stringify(body),
    });
  } catch {
    active.throwIfAborted();
    throw new PrivateApiError(
      0, undefined, "password_unconfirmed",
      "未能确认服务端保存结果，请勿自动重复提交；请恢复连接后点击“重新检测私人服务”核实状态。",
    );
  }
  active.throwIfAborted();

  if (response.status !== 204) {
    const retry = response.headers.get("Retry-After");
    const retryAfter = response.status === 429 && retry && /^\d+$/.test(retry) ? Number(retry) : undefined;
    if ([400, 401, 403, 409, 429, 503].includes(response.status)) {
      throw new PrivateApiError(response.status, retryAfter);
    }
    throw new PrivateApiError(
      502, undefined, "password_unconfirmed",
      "服务端响应异常，未能确认保存结果；请勿自动重提，请先重新检测服务状态。",
    );
  }

  // 204 confirms password saved and all old sessions revoked; request a fresh pre-login CSRF token.
  try {
    const fresh = await json("/auth/session", privateContract.session, signal);
    scope.throwIfAborted();
    if (fresh.authenticated || fresh.activationRequired) {
      throw new PrivateApiError(502);
    }
    auth = { csrfToken: fresh.csrfToken, authenticated: false, activationRequired: false };
    return fresh;
  } catch (caught) {
    if (caught instanceof DOMException && caught.name === "AbortError") throw caught;
    clearPrivateClientState();
    throw new PrivateApiError(
      503, undefined, "password_saved_recheck",
      "服务端已保存新密码并撤销旧会话，但登录状态复核未完成；请点击“重新检测私人服务”后使用新密码登录。",
    );
  }
}

export async function activatePrivate(payload: PrivateActivationPayload, signal?: AbortSignal) {
  const { initialPassword, activationCode, newPassword, confirmPassword } = payload;
  if (!auth || auth.authenticated || !auth.activationRequired || !auth.csrfToken) {
    throw new PrivateApiError(409, undefined, "check_first", "当前未处于首次激活状态，请先重新检测服务状态。");
  }
  if (!initialPassword || !activationCode) {
    throw new PrivateApiError(400, undefined, "invalid_input", "请填写初始口令与本人专属激活码。");
  }
  validateNewPasswordInput(newPassword, confirmPassword, initialPassword, activationCode);
  return submitPasswordMutation(
    "/auth/activate",
    auth.csrfToken,
    { initialPassword, activationCode, newPassword, confirmPassword },
    signal,
  );
}

export async function changePrivatePassword(payload: PrivateChangePasswordPayload, signal?: AbortSignal) {
  const { currentPassword, newPassword, confirmPassword } = payload;
  if (!auth?.authenticated || !auth.csrfToken) {
    throw new PrivateApiError(401);
  }
  if (!currentPassword) {
    throw new PrivateApiError(400, undefined, "invalid_input", "请输入当前网站密码。");
  }
  validateNewPasswordInput(newPassword, confirmPassword, currentPassword);
  return submitPasswordMutation(
    "/auth/change-password",
    auth.csrfToken,
    { currentPassword, newPassword, confirmPassword },
    signal,
  );
}

export async function logoutPrivate(signal?: AbortSignal) {
  const csrf = auth?.csrfToken;
  setPendingPrivateLogout(true);
  clearPrivateClientState();
  const scope = sessionScope.signal;
  try {
    // An HttpOnly cookie can outlive this module (e.g. a fresh page load).
    let challenge = csrf;
    if (!challenge) {
      const state = await json("/auth/session", privateContract.session, signal, undefined, true);
      if (!state.authenticated) {
        setPendingPrivateLogout(false);
        return { authenticated: false as const };
      }
      challenge = state.csrfToken;
    }
    const pending = json("/auth/logout", privateContract.logout, signal, { csrf: challenge, body: {} }, true);
    revoking = pending.then(() => {}, () => {});
    const result = await pending;
    setPendingPrivateLogout(false);
    return result;
  } catch (caught) {
    if (caught instanceof PrivateApiError && caught.status === 401) {
      setPendingPrivateLogout(false);
      return { authenticated: false as const };
    }
    throw caught;
  } finally {
    revoking = undefined;
    // Discard concurrent reads started before revocation reached the server.
    if (!scope.aborted) clearPrivateClientState();
  }
}

export function fetchPrivateOverview(month?: string, signal?: AbortSignal) {
  return json(query("/overview", { month }), privateContract.overview, signal);
}

export function fetchPrivateCatalog(
  { kind, topic, frequency, q, batch }: PrivateCatalogFilters = {}, signal?: AbortSignal,
) {
  return json(query("/catalog", { kind, topic, frequency, q: q?.trim() || undefined, batch }),
    privateContract.catalog, signal);
}

export function fetchPrivateSeries(
  code: string, { start, end, limit, cutoffMode }: PrivateSeriesOptions = {}, signal?: AbortSignal,
) {
  return json(query("/series", { code, start, end, limit, cutoffMode }), privateContract.detail, signal);
}

export async function comparePrivateSeries(
  {
    codes, start, end, align, normalize, transform, baseMode, basePeriod, eomMode, excludeIncompleteMonth, cutoffMode,
  }: PrivateComparisonRequest,
  signal?: AbortSignal,
) {
  const body: Record<string, unknown> = { codes };
  if (start !== undefined) body.start = start;
  if (end !== undefined) body.end = end;
  if (align !== undefined) body.align = align;
  if (normalize !== undefined) body.normalize = normalize;
  if (transform !== undefined) body.transform = transform;
  if (baseMode !== undefined) body.baseMode = baseMode;
  if (basePeriod !== undefined) body.basePeriod = basePeriod;
  if (eomMode !== undefined) body.eomMode = eomMode;
  if (excludeIncompleteMonth !== undefined) body.excludeIncompleteMonth = excludeIncompleteMonth;
  if (cutoffMode !== undefined) body.cutoffMode = cutoffMode;
  return json("/compare", privateContract.comparison, signal, {
    csrf: ownerToken(), body,
  });
}

export function fetchPrivateTopic(topic: PrivateTopicId, signal?: AbortSignal) {
  return json(query("/topic", { topic }), privateContract.bundle, signal);
}

export async function exportPrivateCsv(
  {
    codes, start, end, align, eomMode, excludeIncompleteMonth, cutoffMode, normalize, transform, baseMode, basePeriod,
  }: PrivateExportRequest,
  signal?: AbortSignal,
) {
  const body: Record<string, unknown> = { codes };
  if (start !== undefined) body.start = start;
  if (end !== undefined) body.end = end;
  if (align !== undefined) body.align = align;
  if (eomMode !== undefined) body.eomMode = eomMode;
  if (excludeIncompleteMonth !== undefined) body.excludeIncompleteMonth = excludeIncompleteMonth;
  if (cutoffMode !== undefined) body.cutoffMode = cutoffMode;
  if (normalize !== undefined) body.normalize = normalize;
  if (transform !== undefined) body.transform = transform;
  if (baseMode !== undefined) body.baseMode = baseMode;
  if (basePeriod !== undefined) body.basePeriod = basePeriod;
  return request("/export", async response => {
    if (!/^text\/csv(?:;|$)/i.test(response.headers.get("Content-Type") ?? "")) throw new Error();
    return response.blob();
  }, signal, { csrf: ownerToken(), body });
}
