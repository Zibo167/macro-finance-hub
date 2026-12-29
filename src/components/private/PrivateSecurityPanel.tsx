"use client";

import { useEffect, useState, type FormEvent } from "react";
import { KeyRound, Lock, ShieldAlert, ShieldCheck } from "lucide-react";
import { PrivateApiError, changePrivatePassword } from "@/lib/private/client";

export function PrivateSecurityPanel({
  onPasswordChanged,
  onPasswordUnconfirmed,
  onAuthFailure,
}: {
  onPasswordChanged: (recheckNeeded: boolean) => void;
  onPasswordUnconfirmed: (message: string) => void;
  onAuthFailure: (message: string) => void;
}) {
  const [currentPassword, setCurrentPassword] = useState("");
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
    const wipe = () => {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    };
    const onHide = () => {
      if (document.hidden) wipe();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", wipe);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", wipe);
      wipe();
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || retrySeconds > 0) return;
    const payload = { currentPassword, newPassword, confirmPassword };
    // Clear sensitive inputs before network request.
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setSubmitting(true);
    setError("");
    try {
      await changePrivatePassword(payload);
      onPasswordChanged(false);
    } catch (caught) {
      if (caught instanceof PrivateApiError) {
        if (caught.code === "password_saved_recheck") {
          onPasswordChanged(true);
          return;
        }
        if (caught.code === "password_unconfirmed") {
          onPasswordUnconfirmed(caught.message);
          return;
        }
        if (caught.status === 429) {
          setRetrySeconds(caught.retryAfter ?? 60);
          setError("密码验证失败次数过多，请稍后手动重试。");
        } else if (caught.code === "invalid_input" || caught.code === "invalid_new_password"
                   || caught.code === "password_mismatch") {
          setError(caught.message);
        } else if (caught.status === 400) {
          setError("新密码不符合规则：需 15–128 个字符、两次一致、非纯数字且不可与当前密码相同。");
        } else if (caught.status === 401 || caught.status === 403) {
          onAuthFailure("当前密码校验未通过或会话已失效，请重新登录核验。");
        } else {
          setError(caught.message);
        }
      } else {
        setError("无法完成密码修改，请稍后重新核对会话状态。");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="data-panel private-security-panel" aria-label="账户安全与修改密码">
      <div className="data-heading">
        <div>
          <h2>账户安全 · 修改网站密码</h2>
          <p className="meta">
            修改成功后，服务端立即撤销当前设备及其他所有已登录设备的会话，需使用新密码重新登录。
          </p>
        </div>
      </div>

      <form
        method="post"
        className="private-login-form private-security-form"
        autoComplete="off"
        onSubmit={event => void handleSubmit(event)}
      >
        <label className="private-field">
          <span><KeyRound size={14} strokeWidth={1.75} />当前网站密码</span>
          <input
            type="password"
            data-field="currentPassword"
            value={currentPassword}
            onChange={event => setCurrentPassword(event.target.value)}
            required
            maxLength={128}
            autoComplete="current-password"
            placeholder="请输入当前正在使用的网站密码"
            disabled={submitting || retrySeconds > 0}
          />
        </label>
        <label className="private-field">
          <span><Lock size={14} strokeWidth={1.75} />新密码（15–128 字符）</span>
          <input
            type="password"
            data-field="newPassword"
            value={newPassword}
            onChange={event => setNewPassword(event.target.value)}
            required
            minLength={15}
            maxLength={128}
            autoComplete="new-password"
            placeholder="请输入全新的 15–128 位强密码（不可复用当前密码）"
            disabled={submitting || retrySeconds > 0}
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
            disabled={submitting || retrySeconds > 0}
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
          disabled={submitting || retrySeconds > 0 || !currentPassword || !newPassword || !confirmPassword}
        >
          <ShieldCheck size={16} strokeWidth={1.75} />
          {submitting ? "正在保存新密码并撤销全部会话…" : retrySeconds > 0 ? `请稍候（${retrySeconds}s）` : "保存新密码并全部设备退出"}
        </button>
      </form>

      <ul className="private-security-notes">
        <li>更改网站密码仅影响私人研究网页登录，不会改动原 Choice 账号、离线压缩包解压口令或历史快照。</li>
        <li>如已启用第二因素动态验证码（TOTP），改密后将自动保留原有验证器绑定。</li>
        <li>若提交过程中网络中断，不会自动重提，请先重新检测服务状态后按实际情况使用新/旧密码登录。</li>
      </ul>
    </section>
  );
}
