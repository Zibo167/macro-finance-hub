"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, KeyRound, Lock, LogOut, ShieldCheck } from "lucide-react";
import {
  PrivateApiError, checkPrivateHealth, clearPrivateClientState, fetchPrivateSeries,
  getPrivateSession, hasPendingPrivateLogout, lastPrivateReadStarted, logoutPrivate,
} from "@/lib/private/client";
import { privateTopics, type PrivateTopicId } from "@/lib/private/topics";
import type {
  PrivateAlignment, PrivateComparisonResult, PrivateCutoffMode, PrivateHealth,
  PrivateOwnerSession, PrivateSeriesDetail,
} from "@/lib/private/types";
import {
  toPrivateWorkbenchSource, type PrivateWorkbenchOrigin, type PrivateWorkbenchSource,
} from "@/lib/private/workbenchAdapter";
import { PrivateLoginGate } from "./PrivateLoginGate";
import { PrivateOverviewPanel } from "./PrivateOverviewPanel";
import { PrivateTopicPanel } from "./PrivateTopicPanel";
import { PrivateSeriesDetailPanel } from "./PrivateSeriesDetail";
import { PrivateComparePanel, type PrivateCompareState } from "./PrivateComparePanel";
import { PrivateEconometricsPanel } from "./PrivateEconometricsPanel";
import { PrivateCyclePanel } from "./PrivateCyclePanel";
import { PrivateSecurityPanel } from "./PrivateSecurityPanel";

const topicGroups = ["月度跟踪", "宏观基本面", "资产与风险", "研究工具"] as const;
const broadcastChannelName = "private-workspace-lock";
const storageSignalKey = "macro-private-visibility-signal";

type WorkspaceSection = PrivateTopicId | "security";

function defaultCompareState(): PrivateCompareState {
  return {
    codes: [],
    align: "monthly_eom",
    cutoffMode: "strict_obs_date",
    transform: "raw",
    baseMode: "first_valid",
    basePeriod: "",
    eomMode: "independent_eom",
    excludeIncompleteMonth: false,
    draftStart: "",
    draftEnd: "",
    appliedStart: undefined,
    appliedEnd: undefined,
  };
}

export function PrivateWorkspace() {
  const [checking, setChecking] = useState(true);
  const [health, setHealth] = useState<PrivateHealth | null>(null);
  const [serviceError, setServiceError] = useState("");
  const [session, setSession] = useState<PrivateOwnerSession | null>(null);
  const [activationRequired, setActivationRequired] = useState(false);
  const [logoutUnconfirmed, setLogoutUnconfirmed] = useState(() => hasPendingPrivateLogout());
  const [passwordUnconfirmed, setPasswordUnconfirmed] = useState(false);
  const [notice, setNotice] = useState("");
  const [activeSection, setActiveSection] = useState<WorkspaceSection>("overview");
  const [detailCode, setDetailCode] = useState<string | null>(null);
  const [compareState, setCompareState] = useState<PrivateCompareState>(defaultCompareState);
  const [modelSource, setModelSource] = useState<PrivateWorkbenchSource | null>(null);
  const [actionError, setActionError] = useState("");

  const lastActivityRef = useRef<number>(Date.now());
  const sessionStartRef = useRef<number>(Date.now());
  const epochRef = useRef(0);
  const quickModel = useRef<AbortController | null>(null);
  const tabs = useRef<BroadcastChannel | null>(null);

  const announceTabs = useCallback((event: "lock" | "logout_pending" | "logout_done") => {
    if (tabs.current) {
      try {
        tabs.current.postMessage(event);
        return;
      } catch {
        // Fallback below.
      }
    }
    try {
      localStorage.setItem(storageSignalKey, event);
      localStorage.removeItem(storageSignalKey);
    } catch {
      // Ignore storage restrictions.
    }
  }, []);

  const wipePrivateUiState = useCallback((message = "") => {
    epochRef.current++;
    quickModel.current?.abort();
    clearPrivateClientState();
    setSession(null);
    setDetailCode(null);
    setCompareState(defaultCompareState());
    setModelSource(null);
    setActiveSection("overview");
    setActionError("");
    setNotice(message);
  }, []);

  const probeService = useCallback(async (preserveNotice = false) => {
    const ticket = ++epochRef.current;
    setChecking(true);
    setServiceError("");
    setPasswordUnconfirmed(false);
    const pendingLogout = hasPendingPrivateLogout();
    setLogoutUnconfirmed(pendingLogout);
    try {
      const h = await checkPrivateHealth();
      if (ticket !== epochRef.current) return;
      setHealth(h);
      const canQuerySession = Boolean(
        h.configured && ((h.authConfigured && h.snapshotReady) || (!h.authConfigured && h.activationRequired)),
      );
      if (canQuerySession) {
        const started = Date.now();
        const s = await getPrivateSession();
        if (ticket !== epochRef.current) return;
        if (s.authenticated) {
          if (pendingLogout) {
            setSession(null);
            setActivationRequired(false);
            setNotice("已清屏，服务端未确认退出。请恢复联网后点击“重试退出”。");
          } else {
            lastActivityRef.current = started;
            sessionStartRef.current = started;
            setSession(s);
            setActivationRequired(false);
            if (!preserveNotice) setNotice("");
          }
        } else {
          setSession(null);
          setActivationRequired(Boolean(s.activationRequired));
        }
      } else {
        setSession(null);
        setActivationRequired(false);
      }
    } catch (caught) {
      if (ticket !== epochRef.current) return;
      setHealth(null);
      setSession(null);
      setActivationRequired(false);
      if (caught instanceof PrivateApiError) {
        setServiceError(caught.message);
      } else {
        setServiceError("未检测到本地或同源私人研究后端服务。");
      }
    } finally {
      if (ticket === epochRef.current) setChecking(false);
    }
  }, []);

  useEffect(() => {
    void probeService();
    const hide = (message = "页面已上锁，请重新登录。") => flushSync(() => {
      wipePrivateUiState(message);
      setChecking(false);
    });
    const onPageHide = () => hide();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) hide();
    };
    const handleSignal = (signal: string | null) => {
      if (signal === "logout_pending") {
        setLogoutUnconfirmed(true);
        hide("其他标签已发起退出，本页已清屏，正在等待服务端确认。");
      } else if (signal === "logout_done") {
        setLogoutUnconfirmed(false);
        hide("已在其他标签退出登录，请重新验证。");
      } else if (signal === "lock") {
        hide();
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageSignalKey) handleSignal(event.newValue);
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("storage", onStorage);
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(broadcastChannelName);
      tabs.current = channel;
      channel.onmessage = event => {
        if (typeof event.data === "string") handleSignal(event.data);
      };
    }
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("storage", onStorage);
      tabs.current?.close();
      tabs.current = null;
      epochRef.current++;
      quickModel.current?.abort();
      clearPrivateClientState();
    };
  }, [probeService, wipePrivateUiState]);

  const markActivity = useCallback(() => {
    lastActivityRef.current = Math.max(lastActivityRef.current, lastPrivateReadStarted());
  }, []);

  const handleLockAndLogout = useCallback(async (message = "已安全上锁退出，私人工作台状态已清除。") => {
    const pending = logoutPrivate();
    setLogoutUnconfirmed(true);
    wipePrivateUiState("本页已上锁，正在撤销会话。");
    announceTabs("logout_pending");
    const ticket = epochRef.current;
    try {
      await pending;
      if (ticket === epochRef.current) {
        setLogoutUnconfirmed(false);
        setNotice(message);
      }
      announceTabs("logout_done");
    } catch (error) {
      if (!(error instanceof PrivateApiError && error.status === 401)) {
        if (ticket === epochRef.current) {
          setLogoutUnconfirmed(true);
          setNotice("本页已上锁，但服务端未确认退出。请恢复连接后点击“重试退出”，或关闭私人服务以撤销会话。");
        }
      } else if (ticket === epochRef.current) {
        setLogoutUnconfirmed(false);
        setNotice(message);
        announceTabs("logout_done");
      }
    }
  }, [announceTabs, wipePrivateUiState]);

  const handleRetryLogout = useCallback(async () => {
    await handleLockAndLogout("服务端已确认退出，请重新登录。");
    void probeService(true);
  }, [handleLockAndLogout, probeService]);

  const handleAuthFailure = useCallback((message: string) => {
    announceTabs("lock");
    wipePrivateUiState(message || "会话已过期或权限校验未通过，请重新登录。");
  }, [announceTabs, wipePrivateUiState]);

  const handleActivated = useCallback((recheckNeeded: boolean) => {
    announceTabs("lock");
    setActivationRequired(false);
    setPasswordUnconfirmed(false);
    setHealth(prev => (prev ? { ...prev, authConfigured: true, activationRequired: false } : prev));
    if (recheckNeeded) {
      setNotice("服务端已保存新密码，但登录状态复核未完成；请点击“重新检测私人服务”后使用新密码登录。");
    } else {
      setNotice("首次网站密码设置成功，激活凭据已作废。请使用新密码重新登录。");
    }
  }, [announceTabs]);

  const handlePasswordChanged = useCallback((recheckNeeded: boolean) => {
    announceTabs("lock");
    flushSync(() => {
      wipePrivateUiState(
        recheckNeeded
          ? "服务端已保存新密码并撤销全部会话，请点击“重新检测私人服务”后使用新密码登录。"
          : "密码已修改，当前及其他设备的全部会话已撤销，请使用新密码重新登录。",
      );
      setActivationRequired(false);
      setPasswordUnconfirmed(false);
      setLogoutUnconfirmed(false);
    });
  }, [announceTabs, wipePrivateUiState]);

  const handlePasswordUnconfirmed = useCallback((message: string) => {
    announceTabs("lock");
    flushSync(() => {
      wipePrivateUiState(message);
      setPasswordUnconfirmed(true);
    });
  }, [announceTabs, wipePrivateUiState]);

  useEffect(() => {
    if (!session) return;
    const absoluteEnd = sessionStartRef.current + 1000 * Math.min(
      session.absoluteTimeout, session.absoluteRemaining ?? session.absoluteTimeout,
    );
    const idle = session.idleTimeout * 1000;
    let timer: ReturnType<typeof setTimeout>;
    function checkExpiry() {
      clearTimeout(timer);
      const now = Date.now();
      const idleEnd = lastActivityRef.current + idle;
      const deadline = Math.min(idleEnd, absoluteEnd);
      if (now >= deadline) {
        void handleLockAndLogout(idleEnd <= absoluteEnd ? "会话空闲已超时，已自动上锁。" : "会话已达到最长有效期，请重新登录。");
      } else {
        timer = setTimeout(checkExpiry, deadline - now);
      }
    }
    checkExpiry();
    const onVisibility = () => {
      if (document.visibilityState === "visible") checkExpiry();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [session, handleLockAndLogout]);

  function handleAuthenticated(owner: PrivateOwnerSession) {
    epochRef.current++;
    announceTabs("lock");
    const now = Date.now();
    lastActivityRef.current = now;
    sessionStartRef.current = now;
    setNotice("");
    setActionError("");
    setActivationRequired(false);
    setLogoutUnconfirmed(false);
    setPasswordUnconfirmed(false);
    setActiveSection("overview");
    setDetailCode(null);
    setSession(owner);
  }

  function selectDetail(code: string | null) {
    quickModel.current?.abort();
    setDetailCode(code);
  }

  function switchSection(next: WorkspaceSection) {
    selectDetail(null);
    setActionError("");
    if (next !== "econometrics") setModelSource(null);
    setActiveSection(next);
  }

  function handleAddCompare(code: string) {
    switchSection("comparison");
    setCompareState(prev => (
      prev.codes.includes(code) || prev.codes.length >= 8
        ? prev
        : { ...prev, codes: [...prev.codes, code] }
    ));
  }

  function handleLaunchComparison(codes: string[], align: PrivateAlignment) {
    switchSection("comparison");
    setCompareState(prev => ({
      ...prev,
      codes: codes.slice(0, 8),
      align,
    }));
  }

  function handleSendDetailToModel(
    detail: PrivateSeriesDetail,
    range?: { start?: string; end?: string; cutoffMode?: PrivateCutoffMode },
  ) {
    try {
      setActionError("");
      setModelSource(toPrivateWorkbenchSource(detail, undefined, {
        kind: "detail",
        cutoffMode: range?.cutoffMode ?? detail.cutoffMode ?? "strict_obs_date",
        start: range?.start,
        end: range?.end,
      }));
      switchSection("econometrics");
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "无法送入计量工作台。");
    }
  }

  function handleSendComparisonToModel(
    comparison: PrivateComparisonResult,
    overlayCode?: string,
    context?: Partial<Pick<
      PrivateWorkbenchOrigin,
      "cutoffMode" | "start" | "end" | "baseMode" | "basePeriod" | "eomMode" | "excludeIncompleteMonth"
    >>,
  ) {
    try {
      setActionError("");
      setModelSource(toPrivateWorkbenchSource(comparison, overlayCode, {
        kind: overlayCode ? "overlay" : "comparison",
        ...context,
      }));
      switchSection("econometrics");
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "无法将当前对比数据送入计量工作台。");
    }
  }

  async function handleQuickModel(code: string) {
    quickModel.current?.abort();
    const controller = new AbortController();
    quickModel.current = controller;
    setActionError("");
    try {
      const detail = await fetchPrivateSeries(code, {}, controller.signal);
      if (controller.signal.aborted) return;
      markActivity();
      handleSendDetailToModel(detail);
    } catch (caught) {
      if (controller.signal.aborted) return;
      if (caught instanceof PrivateApiError && (caught.status === 401 || caught.status === 403)) {
        handleAuthFailure(caught.message);
        return;
      }
      setActionError(caught instanceof Error ? caught.message : "无法载入指标进行计量建模。");
    }
  }

  const groupedTopics = useMemo(
    () => topicGroups.map(group => ({ group, items: privateTopics.filter(t => t.group === group) })),
    [],
  );

  if (checking) {
    return (
      <div className="wrap private-shell">
        <div className="private-gate-card" role="status">
          <div className="private-gate-badge"><Lock size={15} strokeWidth={1.75} /><span>PRIVATE RESEARCH</span></div>
          <h1 className="editorial">私人研究工作台</h1>
          <p className="meta">正在核验私人研究后端连接与服务端会话状态…</p>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="wrap private-shell">
        <PrivateLoginGate
          key={epochRef.current}
          health={health}
          serviceError={serviceError}
          notice={notice}
          activationRequired={activationRequired}
          logoutUnconfirmed={logoutUnconfirmed}
          passwordUnconfirmed={passwordUnconfirmed}
          onRetryHealth={() => void probeService()}
          onRetryLogout={() => void handleRetryLogout()}
          onAuthenticated={handleAuthenticated}
          onActivated={handleActivated}
          onPasswordUnconfirmed={handlePasswordUnconfirmed}
        />
      </div>
    );
  }

  return (
    <div className="wrap private-shell tabular-nums">
      <header className="private-header">
        <div>
          <div className="private-mode-badge">
            <ShieldCheck size={14} strokeWidth={1.75} />
            <span>私人研究模式 · Choice 只读快照（仅限本人 · 事后分析）</span>
          </div>
          <h1 className="editorial">私人研究工作台</h1>
        </div>
        <div className="private-header-actions">
          <Link href="/data/" className="data-link" onClick={() => wipePrivateUiState()}>
            <ArrowLeft size={15} strokeWidth={1.65} />返回公开研究
          </Link>
          <button
            type="button"
            className="private-security-btn"
            aria-pressed={activeSection === "security"}
            onClick={() => switchSection(activeSection === "security" ? "overview" : "security")}
          >
            <KeyRound size={15} strokeWidth={1.75} />账户安全
          </button>
          <button type="button" className="private-logout-btn" onClick={() => void handleLockAndLogout()}>
            <LogOut size={15} strokeWidth={1.75} />上锁退出
          </button>
        </div>
      </header>

      <div className="private-mobile-nav">
        <label>
          <span>研究专题（12 项）</span>
          <select
            aria-label="切换私人研究专题"
            value={activeSection === "security" ? "overview" : activeSection}
            onChange={event => switchSection(event.target.value as PrivateTopicId)}
          >
            {groupedTopics.map(({ group, items }) => (
              <optgroup key={group} label={group}>
                {items.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
      </div>

      <div className="private-layout">
        <aside className="private-sidebar" aria-label="私人研究 12 大专题导航">
          {groupedTopics.map(({ group, items }) => (
            <div key={group} className="private-nav-group">
              <h3>{group}</h3>
              <nav>
                {items.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={activeSection === item.id ? "page" : undefined}
                    onClick={() => switchSection(item.id)}
                  >
                    {item.title}
                  </button>
                ))}
              </nav>
            </div>
          ))}
        </aside>

        <div className="private-main">
          {actionError && <p className="data-error" role="alert">{actionError}</p>}

          {detailCode && activeSection !== "security" && (
            <PrivateSeriesDetailPanel
              key={detailCode}
              code={detailCode}
              onClose={() => selectDetail(null)}
              onAddCompare={handleAddCompare}
              onSendModel={handleSendDetailToModel}
              onAuthFailure={handleAuthFailure}
              onActivity={markActivity}
            />
          )}

          {activeSection === "security" && (
            <PrivateSecurityPanel
              onPasswordChanged={handlePasswordChanged}
              onPasswordUnconfirmed={handlePasswordUnconfirmed}
              onAuthFailure={handleAuthFailure}
            />
          )}

          {activeSection === "overview" && (
            <PrivateOverviewPanel
              onSelectSeries={selectDetail}
              onAddCompare={handleAddCompare}
              onQuickModel={code => void handleQuickModel(code)}
              onAuthFailure={handleAuthFailure}
              onActivity={markActivity}
            />
          )}

          {activeSection === "comparison" && (
            <PrivateComparePanel
              state={compareState}
              onChangeState={updater => {
                setActionError("");
                setCompareState(prev => (typeof updater === "function" ? updater(prev) : updater));
              }}
              onSendModel={handleSendComparisonToModel}
              onAuthFailure={handleAuthFailure}
              onActivity={markActivity}
            />
          )}

          {activeSection === "econometrics" && (
            <PrivateEconometricsPanel
              source={modelSource}
              onSetSource={setModelSource}
              onReturnComparison={compareState.codes.length > 0 ? () => switchSection("comparison") : undefined}
              onAuthFailure={handleAuthFailure}
              onActivity={markActivity}
            />
          )}

          {activeSection === "business_cycle" && (
            <PrivateCyclePanel
              onSelectSeries={selectDetail}
              onLaunchComparison={handleLaunchComparison}
              onAuthFailure={handleAuthFailure}
              onActivity={markActivity}
            />
          )}

          {!["overview", "comparison", "econometrics", "business_cycle", "security"].includes(activeSection) && (
            <PrivateTopicPanel
              key={activeSection}
              topicId={activeSection as PrivateTopicId}
              onSelectSeries={selectDetail}
              onAddCompare={handleAddCompare}
              onLaunchComparison={handleLaunchComparison}
              onQuickModel={code => void handleQuickModel(code)}
              onAuthFailure={handleAuthFailure}
              onActivity={markActivity}
            />
          )}
        </div>
      </div>
    </div>
  );
}
