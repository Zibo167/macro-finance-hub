"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, KeyRound, Lock, RefreshCw, ShieldAlert, ShieldCheck, UserCheck } from "lucide-react";
import { PrivateApiError, activatePrivate, loginPrivate } from "@/lib/private/client";
import type { PrivateHealth, PrivateOwnerSession } from "@/lib/private/types";

export function PrivateLoginGate({
  health,
  serviceError,
  notice,
  activationRequired = false,
  logoutUnconfirmed = false,
  passwordUnconfirmed = false,
  onRetryHealth,
  onRetryLogout,
  onAuthenticated,
  onActivated,
  onPasswordUnconfirmed,
}: {
  health: PrivateHealth | null;
  serviceError: string;
  notice: string;
  activationRequired?: boolean;
  logoutUnconfirmed?: boolean;
  passwordUnconfirmed?: boolean;
  onRetryHealth: () => void;
  onRetryLogout?: () => void;
  onAuthenticated: (session: PrivateOwnerSession) => void;
  onActivated?: (recheckNeeded: boolean) => void;
  onPasswordUnconfirmed?: (message: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [initialPassword, setInitialPassword] = useState("");
  const [activationCode, setActivationCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [retrySeconds, setRetrySeconds] = useState(0);

  useEffect(() => {
    if (retrySeconds <= 0) return;
    const timer = setInterval(() => {
      setRetrySeconds(prev => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [retrySeconds]);

  useEffect(() => {
    const clearFields = () => {
      setPassword("");
      setTotp("");
      setInitialPassword("");
      setActivationCode("");
      setNewPassword("");
      setConfirmPassword("");
    };
    const onHide = () => {
      if (document.hidden) clearFields();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", clearFields);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", clearFields);
      clearFields();
    };
  }, []);

  const canActivate = Boolean(health?.configured && !health.authConfigured && activationRequired);
  const canLogin = Boolean(health?.configured && health.authConfigured && health.snapshotReady && !activationRequired);

  async function handleLoginSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password || submitting || retrySeconds > 0 || logoutUnconfirmed || passwordUnconfirmed) return;
    const submittedPassword = password;
    const submittedTotp = totp.trim() || undefined;
    // Clear credentials from component state immediately on submission.
    setPassword("");
    setTotp("");
    setSubmitting(true);
    setError("");
    try {
      const owner = await loginPrivate({ password: submittedPassword, totp: submittedTotp });
      onAuthenticated(owner);
    } catch (caught) {
      if (caught instanceof PrivateApiError) {
        if (caught.status === 429) {
          const wait = caught.retryAfter ?? 60;
          setRetrySeconds(wait);
          setError("登录失败次数过多，请稍后重试。");
        } else if (caught.status === 401) {
          setError("口令或动态验证码无效，请核对后重试。");
        } else if (caught.status === 403) {
          setError("当前账号无权访问私人研究库，或同源防伪校验未通过。");
        } else {
          setError(caught.message);
        }
      } else {
        setError("无法完成服务端鉴权，请稍后重试。");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleActivateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || retrySeconds > 0 || passwordUnconfirmed) return;
    const payload = { initialPassword, activationCode, newPassword, confirmPassword };
    // Clear all sensitive fields immediately before network transmission.
    setInitialPassword("");
    setActivationCode("");
    setNewPassword("");
    setConfirmPassword("");
    setSubmitting(true);
    setError("");
    try {
      await activatePrivate(payload);
      onActivated?.(false);
    } catch (caught) {
      if (caught instanceof PrivateApiError) {
        if (caught.code === "password_saved_recheck") {
          onActivated?.(true);
          return;
        }
        if (caught.code === "password_unconfirmed") {
          setError(caught.message);
          onPasswordUnconfirmed?.(caught.message);
          return;
        }
        if (caught.status === 429) {
          const wait = caught.retryAfter ?? 60;
          setRetrySeconds(wait);
          setError("验证失败次数过多，请稍后重试。");
        } else if (caught.status === 401 || caught.status === 403) {
          setError("无法验证初始口令、专属激活码或同源防伪令牌，请核对后重新检测并重试。");
        } else if (caught.status === 409) {
          setError("首次激活窗口已关闭或账号已存在，请点击“重新检测私人服务”查看当前状态。");
        } else if (caught.code === "invalid_input" || caught.code === "invalid_new_password"
                   || caught.code === "password_mismatch") {
          setError(caught.message);
        } else if (caught.status === 400) {
          setError("请检查输入：新密码需为 15 至 128 个字符、两次一致、不得为纯数字或常见弱密码，且不可复用初始口令或激活码。");
        } else {
          setError(caught.message);
        }
      } else {
        setError("首次激活未完成，请先重新检测服务状态。");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="private-gate-wrap">
      <div className="private-gate-card">
        <div className="private-gate-badge">
          <Lock size={15} strokeWidth={1.75} />
          <span>{canActivate ? "FIRST-USE ACTIVATION · 24H WINDOW" : "PRIVATE RESEARCH · SERVER AUTH"}</span>
        </div>
        <h1 className="editorial">{canActivate ? "首次使用 · 设置网站密码" : "私人研究工作台"}</h1>
        <p className="private-gate-desc">
          {canActivate
            ? "请使用指定的初始口令与本人单独保管的专属激活码，一次性设置独立网站密码（15–128 个字符）。激活完成前不会建立会话，也不会读取私人数据库。"
            : "仅限本人在服务端身份验证后使用，完整接入 16 项月度概览、原始与派生指标库、12 大宏观专题、混频对比与本地计量实证分析。"}
        </p>

        {notice && (
          <aside className="private-notice" role="status">
            <ShieldAlert size={16} strokeWidth={1.65} />
            <div className="private-notice-body">
              <span>{notice}</span>
              {logoutUnconfirmed && onRetryLogout && (
                <div className="private-notice-actions">
                  <button type="button" className="data-link" onClick={onRetryLogout}>
                    <RefreshCw size={14} strokeWidth={1.65} />重试退出
                  </button>
                </div>
              )}
              {passwordUnconfirmed && (
                <div className="private-notice-actions">
                  <button type="button" className="data-link" onClick={onRetryHealth}>
                    <RefreshCw size={14} strokeWidth={1.65} />重新检测私人服务
                  </button>
                </div>
              )}
            </div>
          </aside>
        )}

        {!canActivate && !canLogin ? (
          <div className="private-unavailable-box" role="status">
            <div className="private-unavailable-head">
              <ShieldAlert size={18} strokeWidth={1.65} />
              <strong>
                {!health
                  ? "当前为公开静态模式，未连接私人研究后端"
                  : !health.authConfigured
                    ? "私人服务已连接，但尚未完成本人账号初始化"
                    : !health.snapshotReady
                      ? "私人服务已连接，但私人快照尚未就绪"
                      : "私人研究服务暂未配置"}
              </strong>
            </div>
            <p>
              {serviceError ||
                "公开研究（知识库、实战操演、公开数据看板与计量工作台）独立运行且不读取私人数据库。如需使用私人工作台，请在受控主机完成服务端接入与一次性激活后刷新本页。"}
            </p>
            <div className="private-unavailable-actions">
              <button type="button" className="data-link" onClick={onRetryHealth}>
                <RefreshCw size={15} strokeWidth={1.65} />重新检测私人服务
              </button>
              <Link href="/data/" className="data-link">
                前往公开数据看板 <ArrowRight size={14} strokeWidth={1.65} />
              </Link>
              <Link href="/workbench/" className="data-link">
                前往公开计量工作台 <ArrowRight size={14} strokeWidth={1.65} />
              </Link>
            </div>
          </div>
        ) : canActivate ? (
          <form
            method="post"
            className="private-login-form private-activation-form"
            autoComplete="off"
            onSubmit={event => void handleActivateSubmit(event)}
          >
            <label className="private-field">
              <span><KeyRound size={14} strokeWidth={1.75} />初始口令</span>
              <input
                type="password"
                data-field="initialPassword"
                value={initialPassword}
                onChange={event => setInitialPassword(event.target.value)}
                required
                maxLength={128}
                autoComplete="off"
                placeholder="请输入指定的初始口令"
                disabled={submitting || retrySeconds > 0 || passwordUnconfirmed}
              />
            </label>
            <label className="private-field">
              <span><UserCheck size={14} strokeWidth={1.75} />本人专属激活码</span>
              <input
                type="password"
                data-field="activationCode"
                value={activationCode}
                onChange={event => setActivationCode(event.target.value)}
                required
                maxLength={128}
                autoComplete="off"
                placeholder="请输入本人单独保管的 32 位激活码"
                disabled={submitting || retrySeconds > 0 || passwordUnconfirmed}
              />
            </label>
            <label className="private-field">
              <span><Lock size={14} strokeWidth={1.75} />设置全新网站密码（15–128 字符）</span>
              <input
                type="password"
                data-field="newPassword"
                value={newPassword}
                onChange={event => setNewPassword(event.target.value)}
                required
                minLength={15}
                maxLength={128}
                autoComplete="new-password"
                placeholder="建议使用密码管理器生成 15–128 位独立强密码"
                disabled={submitting || retrySeconds > 0 || passwordUnconfirmed}
              />
            </label>
            <label className="private-field">
              <span><Lock size={14} strokeWidth={1.75} />确认新密码</span>
              <input
                type="password"
                data-field="confirmPassword"
                value={confirmPassword}
                onChange={event => setConfirmPassword(event.target.value)}
                required
                minLength={15}
                maxLength={128}
                autoComplete="new-password"
                placeholder="请再次输入新密码"
                disabled={submitting || retrySeconds > 0 || passwordUnconfirmed}
              />
            </label>
            {error && (
              <p className="data-error" role="alert">
                <ShieldAlert size={15} strokeWidth={1.65} />
                {error}
                {retrySeconds > 0 ? `（剩余 ${retrySeconds}s）` : ""}
              </p>
            )}
            <button
              type="submit"
              className="button-primary private-submit-btn"
              disabled={submitting || retrySeconds > 0 || passwordUnconfirmed
                || !initialPassword || !activationCode || !newPassword || !confirmPassword}
            >
              <ShieldCheck size={16} strokeWidth={1.75} />
              {submitting ? "正在服务端激活并设置密码…" : retrySeconds > 0 ? `请稍候（${retrySeconds}s）` : "激活并设置密码"}
            </button>
            <div className="private-unavailable-actions">
              <button type="button" className="data-link" onClick={onRetryHealth}>
                <RefreshCw size={14} strokeWidth={1.65} />重新检测私人服务
              </button>
            </div>
          </form>
        ) : (
          <form
            method="post"
            className="private-login-form"
            autoComplete="off"
            onSubmit={event => void handleLoginSubmit(event)}
          >
            <label className="private-field">
              <span><KeyRound size={14} strokeWidth={1.75} />网站专属口令</span>
              <input
                type="password"
                value={password}
                onChange={event => setPassword(event.target.value)}
                required
                maxLength={256}
                autoComplete="current-password"
                placeholder="请输入本人设置的网站专属口令"
                disabled={submitting || retrySeconds > 0 || logoutUnconfirmed || passwordUnconfirmed}
              />
            </label>
            <label className="private-field">
              <span>动态验证码（如已开启第二因素，选填 6 位数字）</span>
              <input
                type="text"
                name="private-totp"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={8}
                autoComplete="one-time-code"
                value={totp}
                onChange={event => setTotp(event.target.value)}
                placeholder="未开启第二因素请留空"
                disabled={submitting || retrySeconds > 0 || logoutUnconfirmed || passwordUnconfirmed}
              />
            </label>
            {error && (
              <p className="data-error" role="alert">
                <ShieldAlert size={15} strokeWidth={1.65} />
                {error}
                {retrySeconds > 0 ? `（剩余 ${retrySeconds}s）` : ""}
              </p>
            )}
            <button
              type="submit"
              className="button-primary private-submit-btn"
              disabled={submitting || retrySeconds > 0 || logoutUnconfirmed || passwordUnconfirmed || !password}
            >
              <ShieldCheck size={16} strokeWidth={1.75} />
              {submitting ? "正在服务端校验…" : retrySeconds > 0 ? `请稍候（${retrySeconds}s）` : "解锁私人研究工作台"}
            </button>
          </form>
        )}

        <ul className="private-security-notes">
          <li>全部权限判断在服务端执行，前端与构建产物不含口令、激活码、私人数据库或私人观测。</li>
          <li>会话采用 HttpOnly 同源 Cookie，空闲 15 分钟自动锁定，退出即刻吊销会话并清除页面状态。</li>
          <li>私人数据库与公开数据严格隔离，公开计算、图表与检索对私人数据库读取次数始终为零。</li>
        </ul>
      </div>
    </section>
  );
}
