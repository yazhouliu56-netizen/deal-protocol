"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "@/components/SessionProvider";
import { isAdminProfile } from "@/lib/role";
import { useNotifications } from "@/components/providers/NotificationProvider";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { Bell, BellOff, Gem, Glasses, Handshake, House, Scale, Scroll, ShieldCheck, Volume2, VolumeX, Wallet } from "lucide-react";
import { applyElderModeClass, readElderModePref, writeElderModePref } from "@/lib/elder-mode";
import { stopSpeaking } from "@/lib/speak";
import { readVoiceBroadcastPref, writeVoiceBroadcastPref } from "@/lib/voice-pref";
import { readNotifAlertPref, writeNotifAlertPref, requestNotifyPermission } from "@/adapters/notify/systemNotify";
import { verificationLabel } from "./status-labels";
import { applyViewToSearch, parseView, type WorkspaceView } from "./view-url";

export type { WorkspaceView };

const ViewContext = createContext<{ view: WorkspaceView; setView: (v: WorkspaceView) => void }>({
  view: "demander",
  setView: () => {},
});
export const useWorkspaceView = () => useContext(ViewContext);

interface ProfileBrief {
  name: string | null;
  email: string | null;
  credit_score: number | null;
  verification_status: string | null;
}

interface NotifRow {
  id: string;
  title: string;
  content: string;
  type: string;
  is_read: boolean;
  created_at: string;
  link_url?: string | null;
  metadata?: { contractId?: unknown; category?: unknown } | null;
}

type NotifCategory = "order" | "chat" | "security";

/** 模块6 通知分类映射：优先 metadata.category，其次类型兜底（老通知无元数据亦可分）。 */
export function notifCategoryOf(n: NotifRow): NotifCategory {
  const cat = (n.metadata ?? {}).category;
  if (cat === "chat" || n.type === "chat") return "chat";
  if (cat === "security" || ["arbitration", "sos_alert", "safety", "dispute"].includes(n.type)) return "security";
  return "order";
}

const quickBtn =
  "inline-flex min-h-[44px] items-center whitespace-nowrap rounded-full border border-[var(--color-duo-swan)] bg-white px-3 py-1 text-sm text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]";

export default function WorkspaceShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, loading } = useSession();
  const [view, setView] = useState<WorkspaceView>("demander");
  const [profile, setProfile] = useState<ProfileBrief | null>(null);
  // notifs 由 NotificationProvider 上下文提供（见下方 useNotifications 解构）。
  const [bellOpen, setBellOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement>(null);
  // 水合门（4B 修复）：挂载前两端统一渲染登录确认占位，mounted 后才按真实会话分支，
  // 杜绝 SSR loading 占位 vs 客户端直出登录卡/快捷按钮的首帧 DOM 分叉。
  const [mounted, setMounted] = useState(false);
  // 5B 语音播报偏好：初值恒 false（两端一致），mounted 后读本地偏好（默认开）。
  const [voiceOn, setVoiceOn] = useState(false);
  const [notifAlertOn, setNotifAlertOn] = useState(false);
  // 批19A 长辈大字模式：初值 false 两端一致，mounted 后读本地偏好并应用 html.elder-mode
  const [elderOn, setElderOn] = useState(false);
  const [bellCategory, setBellCategory] = useState<"all" | NotifCategory>("all");
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      setMounted(true);
      setVoiceOn(readVoiceBroadcastPref());
      setNotifAlertOn(readNotifAlertPref());
      const elderPref = readElderModePref();
      setElderOn(elderPref);
      applyElderModeClass(elderPref);
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const toggleElder = useCallback(() => {
    setElderOn((prev) => {
      const next = !prev;
      writeElderModePref(next);
      applyElderModeClass(next);
      return next;
    });
  }, []);

  const toggleVoice = useCallback(() => {
    setVoiceOn((prev) => {
      const next = !prev;
      writeVoiceBroadcastPref(next);
      if (!next) stopSpeaking();
      return next;
    });
  }, []);

  // 模块6 新消息提醒总开关（独立于语音播报）：开启时在用户手势内礼貌请求系统通知权限
  const toggleNotifAlert = useCallback(() => {
    setNotifAlertOn((prev) => {
      const next = !prev;
      writeNotifAlertPref(next);
      if (next) void requestNotifyPermission();
      return next;
    });
  }, []);

  // 4B 视角与 URL 双向同步：初次读 ?view= + 监听 popstate；切换经 replaceState 回写，刷新/返回不丢视角。
  useEffect(() => {
    let raf = 0;
    const apply = () => {
      const v = parseView(window.location.search);
      if (v) raf = requestAnimationFrame(() => setView(v));
    };
    apply();
    window.addEventListener("popstate", apply);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("popstate", apply);
    };
  }, []);

  const setViewAndUrl = useCallback((v: WorkspaceView) => {
    setView(v);
    try {
      const url = new URL(window.location.href);
      window.history.replaceState(null, "", url.pathname + applyViewToSearch(url.search, v));
    } catch { /* URL 不可用时仅本地状态切换 */ }
  }, []);

  const loadProfile = useCallback(async () => {
    const sb = getBrowserSupabase();
    if (!sb || !user) return;
    const { data } = await sb
      .from("profiles")
      .select("name, email, credit_score, verification_status")
      .eq("id", user.id)
      .maybeSingle();
    if (data) setProfile(data as ProfileBrief);
  }, [user]);

  // 13B：通知铃铛改走 NotificationProvider 实时上下文（Realtime 秒推 + 切后台补拉），退役 20 秒轮询。
  const { notifications: ctxNotifs, unreadCount, markAsRead, markAllAsRead: ctxMarkAll, loadMoreNotifications, hasMoreNotifications } = useNotifications();
  const notifs = ctxNotifs as unknown as NotifRow[];

  useEffect(() => {
    if (!user) return;
    void (async () => {
      await loadProfile();
    })();
  }, [user, loadProfile]);

  useEffect(() => {
    if (!bellOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) setBellOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [bellOpen]);

  const unread = unreadCount;

  const markAllRead = async () => {
    await ctxMarkAll();
  };

  const openNotif = async (n: NotifRow) => {
    setBellOpen(false);
    if (!n.is_read) {
      await markAsRead(n.id);
    }
    // 模块6 深链：有 link_url 直接直达对应合同/页面（如聊天通知 → 合同聊天室）
    if (n.link_url) {
      router.push(n.link_url);
      void loadProfile();
      return;
    }
    const base = window.location.pathname.startsWith("/workspace/contracts") ? "/workspace" : window.location.pathname;
    if (n.type === "demand_match") {
      setView("provider");
      router.push(`${base}?view=provider`);
    } else {
      router.push(base === "/workspace/skills" ? "/workspace" : base);
    }
    void loadProfile();
  };

  const goLogin = () => {
    // 模块1：回跳目标用当前实际路径（含查询，如 /?view=provider），不再写死 /workspace。
    const next = `${window.location.pathname}${window.location.search}`;
    try {
      window.localStorage.setItem("oto:workspace-next", next);
    } catch { /* ignore */ }
    window.location.href = `/?auth=open&next=${encodeURIComponent(next)}`;
  };

  const [quickError, setQuickError] = useState("");

  // 3C 本地快捷登录（仅开发环境）：种子账号邮箱密码直登后整页回工作台
  const quickLogin = async (email: string, pwd: string) => {
    setQuickError("");
    const sb = getBrowserSupabase();
    if (!sb) {
      setQuickError("快捷登录失败：登录服务不可用，请稍后重试。");
      return;
    }
    const { error } = await sb.auth.signInWithPassword({ email, password: pwd });
    if (error) {
      setQuickError(`快捷登录失败：${error.message.includes("Invalid login credentials") ? "种子账号不可用，请先运行 npm run db:seed:local" : error.message}`);
      return;
    }
    window.location.href = "/workspace";
  };

  const logout = async () => {
    const sb = getBrowserSupabase();
    try {
      await sb?.auth.signOut();
    } catch { /* ignore */ }
    window.location.href = "/?auth=open";
  };

  if (!mounted || loading) {
    return <div className="mx-auto max-w-5xl px-4 py-16 text-center text-[var(--color-duo-wolf)]">正在确认登录状态…</div>;
  }

  if (!user) {
    // 模块1 拆墙：游客在首页 /（需求方）可完整体验对话舱；/?view=provider 与一切子路由仍登录守卫。
    const isHome = pathname === "/";
    const guestProviderAttempt = isHome && view === "provider";
    const guestHeader = (
      <header className="sticky top-0 z-40 border-b border-[var(--color-duo-swan)]/70 bg-white/75 shadow-[0_1px_16px_rgba(15,23,42,0.04)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 py-2.5">
          <Link href="/" className="flex items-center gap-2 text-base font-bold text-[var(--color-duo-eel)]">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--color-duo-blue)] text-white">
              <Scroll className="size-4" />
            </span>
            通用 OTO 智能交易平台
          </Link>
          <span className="hidden text-xs text-[var(--color-duo-wolf)] sm:inline">游客可先体验发单对话，发布时再登录</span>
          <div className="ml-auto flex items-center gap-2">
            <button
              onClick={goLogin}
              data-testid="guest-login-btn"
              className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 py-1.5 text-sm font-bold text-neutral-900 shadow-sm hover:brightness-105"
            >
              登录 / 注册
            </button>
          </div>
        </div>
        {process.env.NODE_ENV !== "production" && (
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 pb-2">
            <span className="text-[11px] text-[var(--color-duo-hare)]">本地开发快捷登录：</span>
            <button
              onClick={() => void quickLogin("demander.local@oto.test", "LocalTest123!")}
              className="inline-flex min-h-[36px] items-center rounded-full border border-[var(--color-duo-blue)] bg-[var(--color-duo-blue-mist)] px-3 text-xs text-[var(--color-duo-blue-ink)]"
            >
              一键登录：测试用户 A（13000000001）
            </button>
            <button
              onClick={() => void quickLogin("provider.local@oto.test", "LocalTest456!")}
              className="inline-flex min-h-[36px] items-center rounded-full border border-[var(--color-duo-green)] bg-[var(--color-duo-polar)] px-3 text-xs text-[var(--color-duo-green-ink)]"
            >
              一键登录：测试用户 B（13000000002）
            </button>
            <button
              data-action="quick-login-admin"
              onClick={() => void quickLogin("admin.local@oto.test", "LocalAdmin123!")}
              className="inline-flex min-h-[36px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-3 text-xs text-[var(--color-duo-blue-ink)]"
            >
              <ShieldCheck className="mr-1 inline size-4" aria-hidden="true" />一键登录：测试管理员（13000000003）
            </button>
            {quickError && <span className="text-xs text-red-600">{quickError}</span>}
          </div>
        )}
      </header>
    );
    if (isHome && !guestProviderAttempt) {
      return (
        <>
          {guestHeader}
          <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
        </>
      );
    }
    if (guestProviderAttempt) {
      return (
        <>
          {guestHeader}
          <div className="mx-auto max-w-md px-4 py-20 text-center">
            <h1 className="text-xl font-bold text-[var(--color-duo-eel)]">接单大厅需要先登录</h1>
            <p className="mt-3 text-[var(--color-duo-wolf)]">登录后即可进入服务方大厅接单，刚才打开的页面会自动为你保留。</p>
            <button onClick={goLogin} className="mt-6 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] shadow-sm px-6 py-2.5 font-medium text-neutral-900 hover:brightness-105">
              登录 / 注册
            </button>
          </div>
        </>
      );
    }
    return (
      <div className="mx-auto max-w-md px-4 py-20 text-center">
        <h1 className="text-xl font-bold text-[var(--color-duo-eel)]">通用 OTO 智能交易平台</h1>
        <p className="mt-3 text-[var(--color-duo-wolf)]">AI 即时匹配并生成专属智能协议 · 资金全款平台担保 · 按阶段验收放款</p>
        <button onClick={goLogin} className="mt-6 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] shadow-sm px-6 py-2.5 font-medium text-neutral-900 hover:brightness-105">
          登录 / 注册
        </button>
        {mounted && process.env.NODE_ENV !== "production" && (
          <div className="mt-4 flex flex-col items-center gap-2">
            <p className="text-xs text-[var(--color-duo-hare)]">本地开发快捷登录（生产环境不显示）</p>
            <button
              onClick={() => void quickLogin("demander.local@oto.test", "LocalTest123!")}
              className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-[var(--color-duo-blue-mist)] px-4 py-1.5 text-sm text-[var(--color-duo-blue-ink)] hover:brightness-105"
            >
              一键登录：测试用户 A（13000000001）
            </button>
            <button
              onClick={() => void quickLogin("provider.local@oto.test", "LocalTest456!")}
              className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-green)] bg-[var(--color-duo-polar)] px-4 py-1.5 text-sm text-[var(--color-duo-green-ink)] hover:bg-[var(--color-duo-blue-mist)]"
            >
              一键登录：测试用户 B（13000000002）
            </button>
            <button
              data-action="quick-login-admin"
              onClick={() => void quickLogin("admin.local@oto.test", "LocalAdmin123!")}
              className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-4 py-1.5 text-sm text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)]"
            >
              <ShieldCheck className="mr-1 inline size-4" aria-hidden="true" />一键登录：测试管理员（13000000003）
            </button>
            {quickError && <p className="text-sm text-red-600">{quickError}</p>}
          </div>
        )}
      </div>
    );
  }

  return (
    <ViewContext.Provider value={{ view, setView: setViewAndUrl }}>
      <header className="sticky top-0 z-40 border-b border-[var(--color-duo-swan)]/70 bg-white/75 shadow-[0_1px_16px_rgba(15,23,42,0.04)] backdrop-blur-xl">
        <div className="mx-auto max-w-6xl px-4">
          <div className="flex flex-wrap items-center gap-2 py-2.5">
            <Link href="/" className="flex items-center gap-2 text-base font-bold text-[var(--color-duo-eel)]">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--color-duo-blue)] text-white">
                <Scroll className="size-4" />
              </span>
              通用 OTO 智能交易平台
            </Link>

            <span className="hidden font-medium text-[var(--color-duo-eel)] sm:inline">
              {profile?.name || user.name || user.email}
            </span>
            {/* 4B 移动胶囊：375px 下仍可见实名与信用（不再整组隐藏） */}
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-1 text-[11px] font-medium text-[var(--color-duo-blue-ink)]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${profile?.verification_status === "approved" ? "bg-[var(--color-duo-green)]" : "bg-[var(--color-duo-hare)]"}`}
              />
              {verificationLabel(profile?.verification_status)} · 信用 {profile?.credit_score ?? "—"}
            </span>

            <div className="ml-auto flex items-center gap-2 text-sm text-[var(--color-duo-wolf)]">

            {/* 5B：语音播报一键开关（状态本地持久化；关闭立即打断当前播报） */}
            <button
              onClick={toggleVoice}
              aria-pressed={voiceOn}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 py-1 text-sm text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"
            >
              <span aria-hidden>{voiceOn ? <Volume2 className="size-4" aria-hidden="true" /> : <VolumeX className="size-4" aria-hidden="true" />}</span>
              <span className="hidden sm:inline">语音播报</span>
              <span>{voiceOn ? "：开" : "：关"}</span>
            </button>

            {/* 批19A：一键长辈大字高对比模式（本地持久化，开启后全局放大字号并提高对比） */}
            <button
              onClick={toggleElder}
              aria-pressed={elderOn}
              data-testid="elder-mode-toggle"
              className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 py-1 text-sm text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"
            >
              <span aria-hidden><Glasses className="size-4" aria-hidden="true" /></span>
              <span className="hidden sm:inline">长辈大字模式</span>
              <span>：{elderOn ? "开" : "关"}</span>
            </button>

            <button
              onClick={toggleNotifAlert}
              aria-pressed={notifAlertOn}
              data-testid="notif-alert-toggle"
              className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 py-1 text-sm text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"
            >
              <span aria-hidden>{notifAlertOn ? <Bell className="size-4" aria-hidden="true" /> : <BellOff className="size-4" aria-hidden="true" />}</span>
              <span className="hidden sm:inline">新消息提醒</span>
              <span>：{notifAlertOn ? "开" : "关"}</span>
            </button>

            <div className="relative" ref={bellRef}>
              <button
                onClick={() => setBellOpen((v) => !v)}
                className="relative inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 py-1 hover:bg-[var(--color-duo-polar)]"
                aria-label="通知铃铛"
              >
                <Bell className="mr-1 inline size-4" aria-hidden="true" />通知
                {unread > 0 && (
                  <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-red-600 px-1 text-center text-[11px] font-bold text-white">
                    {unread}
                  </span>
                )}
              </button>
              {bellOpen && (
                <div className="absolute right-0 top-full z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--color-duo-swan)] bg-white shadow-xl">
                  <div className="flex items-center justify-between border-b border-[var(--color-duo-swan)] px-3 py-2">
                    <span className="text-sm font-medium">我的通知（真实数据库）</span>
                    <button onClick={() => void markAllRead()} className="text-xs text-[var(--color-duo-blue-ink)] hover:underline">
                      全部已读
                    </button>
                  </div>
                  {/* 模块6 分类筛选：全部 / 订单动态 / 聊天消息 / 安全与争议 */}
                  <div className="flex flex-wrap gap-1.5 border-b border-[var(--color-duo-swan)] px-3 py-2" role="tablist" aria-label="通知分类">
                    {([
                      ["all", "全部"],
                      ["order", "订单动态"],
                      ["chat", "聊天消息"],
                      ["security", "安全与争议"],
                    ] as Array<["all" | NotifCategory, string]>).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={bellCategory === key}
                        data-testid={`bell-cat-${key}`}
                        onClick={() => setBellCategory(key)}
                        className={`inline-flex min-h-[36px] items-center rounded-full px-3 text-xs font-bold ${bellCategory === key ? "bg-[var(--color-duo-eel)] text-white" : "bg-[var(--color-duo-polar)] text-[var(--color-duo-wolf)] hover:bg-white"}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="max-h-80 overflow-y-auto">
                    {notifs.length === 0 && <p className="px-3 py-4 text-sm text-[var(--color-duo-hare)]">暂无通知</p>}
                    {notifs.length > 0 && notifs.filter((n) => bellCategory === "all" || notifCategoryOf(n) === bellCategory).length === 0 && (
                      <p className="px-3 py-4 text-sm text-[var(--color-duo-hare)]">该分类下暂无通知</p>
                    )}
                    {notifs.filter((n) => bellCategory === "all" || notifCategoryOf(n) === bellCategory).map((n) => (
                      <button
                        key={n.id}
                        onClick={() => void openNotif(n)}
                        className={`block w-full border-b border-[var(--color-duo-swan)] px-3 py-2 text-left hover:bg-[var(--color-duo-polar)] ${n.is_read ? "opacity-60" : ""}`}
                      >
                        <span className="block text-sm font-medium text-[var(--color-duo-eel)]">
                          {!n.is_read && <span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-500" />}
                          {n.title}
                        </span>
                        <span className="block truncate text-xs text-[var(--color-duo-wolf)]">{n.content}</span>
                        <span className="block text-[11px] text-[var(--color-duo-hare)]">{new Date(n.created_at).toLocaleString()}</span>
                      </button>
                    ))}
                  </div>
                  {hasMoreNotifications && (
                    <button
                      type="button"
                      data-testid="bell-load-more"
                      onClick={() => void loadMoreNotifications()}
                      className="block w-full border-t border-[var(--color-duo-swan)] px-3 py-2.5 text-center text-xs font-bold text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-polar)]"
                    >
                      加载更多通知
                    </button>
                  )}
                </div>
              )}
            </div>
            </div>
          </div>

          {/* 双身份分段控件：窄屏全宽分段、桌面收拢；切换同步写回 ?view=（刷新/返回不丢视角） */}
          <div className="pb-1.5">
            <div className="flex w-full rounded-full border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-1 text-sm sm:w-auto" role="tablist" aria-label="身份视角切换">
              <button
                role="tab"
                aria-selected={view === "demander"}
                onClick={() => setViewAndUrl("demander")}
                className={`min-h-[44px] flex-1 rounded-full px-3 py-2 transition-colors sm:flex-none sm:px-4 ${view === "demander" ? "bg-[var(--color-duo-green)] font-medium text-neutral-900 shadow-sm" : "text-[var(--color-duo-wolf)] hover:bg-white"}`}
              >
                我是需求方（找人办事）
              </button>
              <button
                role="tab"
                aria-selected={view === "provider"}
                onClick={() => setViewAndUrl("provider")}
                className={`min-h-[44px] flex-1 rounded-full px-3 py-2 transition-colors sm:flex-none sm:px-4 ${view === "provider" ? "bg-[var(--color-duo-eel)] font-medium text-white shadow-sm" : "text-[var(--color-duo-wolf)] hover:bg-white"}`}
              >
                我是服务方（接单赚钱）
              </button>
            </div>
            <p className="pt-1 text-center text-[11px] leading-4 text-[var(--color-duo-wolf)] sm:text-left">同一账号 · 双工作区自由切换</p>
          </div>
        </div>
      </header>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 py-2">
        <Link href="/" className={quickBtn}>工作台大厅</Link>
        <Link href="/workspace/skills" className={quickBtn}>我的技能档案（AI 预审）</Link>
        <Link href="/workspace/wallet" className={quickBtn} data-testid="nav-wallet"><Wallet className="mr-1 inline size-4" aria-hidden="true" />我的钱包</Link>
        <Link href="/workspace/family" className={quickBtn} data-testid="nav-family"><House className="mr-1 inline size-4" aria-hidden="true" />家庭空间</Link>
        <Link href="/workspace/partners" className={quickBtn} data-testid="nav-partners"><Handshake className="mr-1 inline size-4" aria-hidden="true" />合作生态</Link>
        <Link href="/workspace/membership" className={quickBtn} data-testid="nav-membership"><Gem className="mr-1 inline size-4" aria-hidden="true" />安心护航会员</Link>
        <Link href="/workspace/disputes" className={quickBtn} data-testid="nav-disputes"><Scale className="mr-1 inline size-4" aria-hidden="true" />我的争议</Link>
        <Link href="/help" className={quickBtn} data-testid="nav-help">帮助中心</Link>
        {isAdminProfile(user) && (
          <Link href="/admin/dashboard" className={`${quickBtn} border-[var(--color-duo-blue)] text-[var(--color-duo-blue-ink)]`} data-testid="nav-admin">
            <ShieldCheck className="mr-1 inline size-4" aria-hidden="true" />管理后台
          </Link>
        )}
        <button onClick={() => void logout()} className={`${quickBtn} ml-auto`}>退出登录</button>
      </div>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </ViewContext.Provider>
  );
}
