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
import { Bell, BellOff, ChevronDown, ClipboardList, Gem, Glasses, Handshake, House, Scale, Scroll, ShieldCheck, Sparkles, Volume2, VolumeX, Wallet } from "lucide-react";
import { applyElderModeClass, readElderModePref, writeElderModePref } from "@/lib/elder-mode"; import { usePlatformFeatures } from "./usePlatformFeatures";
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

export default function WorkspaceShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, loading } = useSession();
  const [view, setView] = useState<WorkspaceView>("demander"); const features = usePlatformFeatures();
  const [profile, setProfile] = useState<ProfileBrief | null>(null);
  // notifs 由 NotificationProvider 上下文提供（见下方 useNotifications 解构）。
  const [bellOpen, setBellOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement>(null);
  // 22A 头像下拉菜单：低频入口与三开关统一收纳，菜单常挂 DOM（关闭时 hidden）保文本检索
  const [avatarOpen, setAvatarOpen] = useState(false);
  const avatarRef = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    if (!avatarOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (avatarRef.current && !avatarRef.current.contains(e.target as Node)) setAvatarOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [avatarOpen]);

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
    // 模块1 拆墙：游客在首页 /（下单人）可完整体验对话舱；/?view=provider 与一切子路由仍登录守卫。
    // 第 1 切片：/concierge 管家工作台同口径放行游客体验（发布/家庭同步时再走登录鉴权）。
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
    if ((isHome && !guestProviderAttempt) || pathname === "/concierge") {
      return (
        <>
          {guestHeader}
          <div className="mx-auto max-w-6xl px-4 py-6">{children}</div>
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
        <p className="mt-3 text-[var(--color-duo-wolf)]">AI 即时匹配并生成专属智能协议 · 全款由平台保障 · 按阶段验收放款</p>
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

  const displayName = profile?.name || user.name || user.email || "我";
  const avatarInitial = displayName.trim().charAt(0) || "我";
  const mainTabCls = (active: boolean) =>
    `inline-flex min-h-[44px] items-center rounded-full px-3.5 text-sm font-bold ${active ? "bg-[var(--color-duo-green)] text-neutral-900 shadow-sm" : "text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"}`;
  const avatarItemCls =
    "flex min-h-[44px] items-center gap-2 rounded-xl px-3 text-sm text-[var(--color-duo-eel)] hover:bg-[var(--color-duo-polar)]";

  return (
    <ViewContext.Provider value={{ view, setView: setViewAndUrl }}>
      {/* 22A 单层 60px 玻璃顶栏：Logo + 角色分段 + 三主 Tab + 铃铛 + 头像菜单（低频入口全收纳） */}
      <header className="sticky top-0 z-40 border-b border-[var(--color-duo-swan)]/70 bg-white/80 backdrop-blur-xl">
        <div className="mx-auto flex min-h-[60px] max-w-6xl items-center gap-2 px-3 py-1.5 sm:px-4">
          <Link href="/" className="flex shrink-0 items-center gap-2 text-base font-bold text-[var(--color-duo-eel)]">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--color-duo-blue)] text-white">
              <Scroll className="size-4" />
            </span>
            <span className="hidden sm:inline">通用 OTO 智能交易平台</span>
            <span className="sm:hidden">通用 OTO</span>
          </Link>

          <div className="flex shrink-0 rounded-full border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-1 text-xs sm:text-sm" role="tablist" aria-label="身份视角切换">
            <button
              role="tab"
              aria-selected={view === "demander"}
              onClick={() => setViewAndUrl("demander")}
              className={`min-h-[36px] rounded-full px-2.5 py-1 transition-colors sm:px-3.5 ${view === "demander" ? "bg-[var(--color-duo-green)] font-bold text-neutral-900 shadow-sm" : "text-[var(--color-duo-wolf)] hover:bg-white"}`}
            >
              下单人
            </button>
            <button
              role="tab"
              aria-selected={view === "provider"}
              onClick={() => setViewAndUrl("provider")}
              className={`min-h-[36px] rounded-full px-2.5 py-1 transition-colors sm:px-3.5 ${view === "provider" ? "bg-[var(--color-duo-eel)] font-bold text-white shadow-sm" : "text-[var(--color-duo-wolf)] hover:bg-white"}`}
            >
              服务方
            </button>
          </div>

          <nav className="ml-1 hidden items-center gap-1 md:flex" aria-label="主导航">
            <Link
              href="/?view=demander"
              onClick={() => setViewAndUrl("demander")}
              data-testid="nav-tab-ai"
              className={mainTabCls(pathname === "/" && view === "demander")}
            >
              AI 发单
            </Link>
            <Link href="/workspace/orders" data-testid="nav-tab-orders" className={mainTabCls(pathname.startsWith("/workspace/orders"))}>
              我的订单
            </Link>
            <Link href="/workspace/wallet" data-testid="nav-wallet" className={mainTabCls(pathname.startsWith("/workspace/wallet"))}>
              我的钱包
            </Link>
          </nav>

          <div className="ml-auto flex items-center gap-1.5">
            <div className="relative" ref={bellRef}>
              <button
                onClick={() => setBellOpen((v) => !v)}
                className="relative inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-[var(--color-duo-swan)] bg-white px-2 hover:bg-[var(--color-duo-polar)]"
                aria-label="通知铃铛"
              >
                <Bell className="size-5" aria-hidden="true" />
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

            <div className="relative" ref={avatarRef}>
              <button
                type="button"
                data-testid="workspace-avatar-btn"
                aria-haspopup="menu"
                aria-expanded={avatarOpen}
                aria-label="个人菜单"
                onClick={() => setAvatarOpen((v) => !v)}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white py-1 pl-1 pr-2 hover:bg-[var(--color-duo-polar)]"
              >
                <span className="flex size-8 items-center justify-center rounded-full bg-[var(--color-duo-blue-mist)] text-sm font-black text-[var(--color-duo-blue-ink)]" aria-hidden="true">
                  {avatarInitial}
                </span>
                <ChevronDown className="size-4 text-[var(--color-duo-wolf)]" aria-hidden="true" />
              </button>
              <div
                role="menu"
                aria-label="个人菜单"
                className={`${avatarOpen ? "block" : "hidden"} absolute right-0 top-full z-50 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--color-duo-swan)] bg-white p-2 shadow-xl`}
              >
                <div className="border-b border-[var(--color-duo-swan)] px-3 py-2">
                  <p className="truncate text-sm font-bold text-[var(--color-duo-eel)]">{displayName}</p>
                  <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--color-duo-wolf)]">
                    <span className={`h-1.5 w-1.5 rounded-full ${profile?.verification_status === "approved" ? "bg-[var(--color-duo-green)]" : "bg-[var(--color-duo-hare)]"}`} />
                    {verificationLabel(profile?.verification_status)} · 信用 {profile?.credit_score ?? "—"}
                  </p>
                </div>
                <nav className="py-1" aria-label="个人功能">
                  <Link href="/profile" className={avatarItemCls} role="menuitem">个人中心</Link>
                  <Link href="/workspace/skills" className={avatarItemCls} role="menuitem">我的技能档案</Link>
                  <Link href="/workspace/family" data-testid="nav-family" className={avatarItemCls} role="menuitem">
                    <House className="size-4" aria-hidden="true" />家庭空间
                  </Link>
                  {features.partnersEntry && (<Link href="/workspace/partners" data-testid="nav-partners" className={avatarItemCls} role="menuitem">
                    <Handshake className="size-4" aria-hidden="true" />合作生态
                  </Link>)}
                  {features.membershipEntry && (<Link href="/workspace/membership" data-testid="nav-membership" className={avatarItemCls} role="menuitem">
                    <Gem className="size-4" aria-hidden="true" />安心护航会员
                  </Link>)}
                  <Link href="/workspace/disputes" data-testid="nav-disputes" className={avatarItemCls} role="menuitem">
                    <Scale className="size-4" aria-hidden="true" />我的争议
                  </Link>
                  <Link href="/help" data-testid="nav-help" className={avatarItemCls} role="menuitem">帮助中心</Link>
                  {isAdminProfile(user) && (
                    <Link href="/admin/dashboard" data-testid="nav-admin" className={`${avatarItemCls} font-bold text-[var(--color-duo-blue-ink)]`} role="menuitem">
                      <ShieldCheck className="size-4" aria-hidden="true" />管理后台
                    </Link>
                  )}
                </nav>
                <div className="space-y-1 border-t border-[var(--color-duo-swan)] py-1">
                  <button
                    type="button"
                    onClick={toggleElder}
                    aria-pressed={elderOn}
                    data-testid="elder-mode-toggle"
                    className={`${avatarItemCls} w-full text-left`}
                  >
                    <Glasses className="size-4 shrink-0" aria-hidden="true" />
                    <span className="flex-1">长辈大字模式</span>
                    <span className="text-xs font-bold text-[var(--color-duo-wolf)]">{elderOn ? "开" : "关"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={toggleVoice}
                    aria-pressed={voiceOn}
                    data-testid="voice-broadcast-toggle"
                    className={`${avatarItemCls} w-full text-left`}
                  >
                    <span aria-hidden>{voiceOn ? <Volume2 className="size-4" aria-hidden="true" /> : <VolumeX className="size-4" aria-hidden="true" />}</span>
                    <span className="flex-1">语音播报</span>
                    <span className="text-xs font-bold text-[var(--color-duo-wolf)]">{voiceOn ? "开" : "关"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={toggleNotifAlert}
                    aria-pressed={notifAlertOn}
                    data-testid="notif-alert-toggle"
                    className={`${avatarItemCls} w-full text-left`}
                  >
                    <span aria-hidden>{notifAlertOn ? <Bell className="size-4" aria-hidden="true" /> : <BellOff className="size-4" aria-hidden="true" />}</span>
                    <span className="flex-1">新消息提醒</span>
                    <span className="text-xs font-bold text-[var(--color-duo-wolf)]">{notifAlertOn ? "开" : "关"}</span>
                  </button>
                </div>
                <div className="border-t border-[var(--color-duo-swan)] py-1">
                  <button type="button" role="menuitem" onClick={() => void logout()} className={`${avatarItemCls} w-full text-left text-red-700`}>
                    退出登录
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-6xl px-4 py-6 pb-24 md:pb-6">{children}</div>
      {/* 22A 移动端底部主导航（375px 顶栏只留 Logo + 角色 + 铃铛 + 头像） */}
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--color-duo-swan)] bg-white/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden" aria-label="移动主导航">
        <div className="flex">
          <Link
            href="/?view=demander"
            onClick={() => setViewAndUrl("demander")}
            data-testid="nav-tab-ai-m"
            className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-xs font-bold ${pathname === "/" && view === "demander" ? "text-[var(--color-duo-blue-ink)]" : "text-[var(--color-duo-wolf)]"}`}
          >
            <Sparkles className="size-5" aria-hidden="true" />AI 发单
          </Link>
          <Link
            href="/workspace/orders"
            data-testid="nav-tab-orders-m"
            className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-xs font-bold ${pathname.startsWith("/workspace/orders") ? "text-[var(--color-duo-blue-ink)]" : "text-[var(--color-duo-wolf)]"}`}
          >
            <ClipboardList className="size-5" aria-hidden="true" />我的订单
          </Link>
          <Link
            href="/workspace/wallet"
            data-testid="nav-wallet-m"
            className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-xs font-bold ${pathname.startsWith("/workspace/wallet") ? "text-[var(--color-duo-blue-ink)]" : "text-[var(--color-duo-wolf)]"}`}
          >
            <Wallet className="size-5" aria-hidden="true" />我的钱包
          </Link>
        </div>
      </nav>
    </ViewContext.Provider>
  );
}
