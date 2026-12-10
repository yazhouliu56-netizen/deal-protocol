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
import { useRouter } from "next/navigation";
import { useSession } from "@/components/SessionProvider";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { verificationLabel } from "./status-labels";

export type WorkspaceView = "demander" | "provider";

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
}

const quickBtn =
  "rounded-full border border-slate-300 bg-white px-3 py-1 text-sm text-slate-700 hover:bg-slate-100";

export default function WorkspaceShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { user, loading } = useSession();
  const [view, setView] = useState<WorkspaceView>("demander");
  const [profile, setProfile] = useState<ProfileBrief | null>(null);
  const [notifs, setNotifs] = useState<NotifRow[]>([]);
  const [bellOpen, setBellOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement>(null);

  // ?view=provider 深链初始化（铃铛匹配通知跳转用）：rAF 回调内落状态
  useEffect(() => {
    let raf = 0;
    try {
      const v = new URLSearchParams(window.location.search).get("view");
      if (v === "provider" || v === "demander") {
        raf = requestAnimationFrame(() => setView(v));
      }
    } catch { /* ignore */ }
    return () => cancelAnimationFrame(raf);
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

  const loadNotifs = useCallback(async () => {
    const sb = getBrowserSupabase();
    if (!sb || !user) return;
    const { data } = await sb
      .from("notifications")
      .select("id, title, content, type, is_read, created_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(20);
    if (data) setNotifs(data as NotifRow[]);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    void (async () => {
      await loadProfile();
      await loadNotifs();
    })();
    const t = setInterval(() => void loadNotifs(), 20_000);
    return () => clearInterval(t);
  }, [user, loadProfile, loadNotifs]);

  useEffect(() => {
    if (!bellOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) setBellOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [bellOpen]);

  const unread = notifs.filter((n) => !n.is_read).length;

  const markAllRead = async () => {
    try {
      await fetch("/api/notifications/mark-read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ all: true }),
      });
    } catch { /* 读失败不阻断跳转 */ }
    setNotifs((prev) => prev.map((n) => ({ ...n, is_read: true })));
  };

  const openNotif = async (n: NotifRow) => {
    setBellOpen(false);
    if (!n.is_read) {
      try {
        await fetch("/api/notifications/mark-read", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ notificationId: n.id }),
        });
      } catch { /* ignore */ }
      setNotifs((prev) => prev.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
    }
    if (n.type === "demand_match") {
      setView("provider");
      router.push("/workspace?view=provider");
    } else {
      router.push("/workspace");
    }
    void loadProfile();
  };

  const goLogin = () => {
    try {
      window.localStorage.setItem("oto:workspace-next", "/workspace");
    } catch { /* ignore */ }
    window.location.href = "/?auth=open";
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

  if (loading) {
    return <div className="mx-auto max-w-5xl px-4 py-16 text-center text-slate-500">正在确认登录状态…</div>;
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-md px-4 py-20 text-center">
        <h1 className="text-xl font-bold text-slate-800">真实交易工作台</h1>
        <p className="mt-3 text-slate-600">这里是真数据库、真合同、真托管的联调区。请先登录（双窗口可用两个测试账号同时在线）。</p>
        <button onClick={goLogin} className="mt-6 rounded-full bg-blue-600 px-6 py-2.5 font-medium text-white hover:bg-blue-700">
          去登录
        </button>
        {process.env.NODE_ENV !== "production" && (
          <div className="mt-4 flex flex-col items-center gap-2">
            <p className="text-xs text-slate-400">本地开发快捷登录（生产环境不显示）</p>
            <button
              onClick={() => void quickLogin("demander.local@oto.test", "LocalTest123!")}
              className="rounded-full border border-blue-300 bg-blue-50 px-4 py-1.5 text-sm text-blue-800 hover:bg-blue-100"
            >
              一键登录：测试用户 A（13000000001）
            </button>
            <button
              onClick={() => void quickLogin("provider.local@oto.test", "LocalTest456!")}
              className="rounded-full border border-emerald-300 bg-emerald-50 px-4 py-1.5 text-sm text-emerald-800 hover:bg-emerald-100"
            >
              一键登录：测试用户 B（13000000002）
            </button>
            {quickError && <p className="text-sm text-red-600">{quickError}</p>}
          </div>
        )}
      </div>
    );
  }

  return (
    <ViewContext.Provider value={{ view, setView }}>
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-3">
          <Link href="/workspace" className="text-base font-bold text-slate-900">
            真实交易工作台
          </Link>

          <div className="flex overflow-hidden rounded-full border border-slate-300 text-sm" role="tablist" aria-label="身份视角切换">
            <button
              role="tab"
              aria-selected={view === "demander"}
              onClick={() => setView("demander")}
              className={`px-4 py-1.5 ${view === "demander" ? "bg-blue-600 font-medium text-white" : "bg-white text-slate-700 hover:bg-slate-100"}`}
            >
              我是需求方（找人办事）
            </button>
            <button
              role="tab"
              aria-selected={view === "provider"}
              onClick={() => setView("provider")}
              className={`px-4 py-1.5 ${view === "provider" ? "bg-emerald-600 font-medium text-white" : "bg-white text-slate-700 hover:bg-slate-100"}`}
            >
              我是服务方（接单赚钱）
            </button>
          </div>

          <div className="ml-auto flex items-center gap-2 text-sm text-slate-700">
            <span className="hidden sm:inline">
              <span className="font-medium text-slate-900">{profile?.name || user.name || user.email}</span>
              <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">
                {verificationLabel(profile?.verification_status)}
              </span>
              <span className="ml-2 text-slate-500">信用分</span>
              <span className="font-bold text-slate-900">{profile?.credit_score ?? "—"}</span>
            </span>

            <div className="relative" ref={bellRef}>
              <button
                onClick={() => { setBellOpen((v) => !v); void loadNotifs(); }}
                className="relative rounded-full border border-slate-300 bg-white px-3 py-1 hover:bg-slate-100"
                aria-label="通知铃铛"
              >
                🔔 通知
                {unread > 0 && (
                  <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-red-600 px-1 text-center text-[11px] font-bold text-white">
                    {unread}
                  </span>
                )}
              </button>
              {bellOpen && (
                <div className="absolute right-0 top-full z-50 mt-2 w-80 rounded-xl border border-slate-200 bg-white shadow-xl">
                  <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
                    <span className="text-sm font-medium">我的通知（真实数据库）</span>
                    <button onClick={() => void markAllRead()} className="text-xs text-blue-600 hover:underline">
                      全部已读
                    </button>
                  </div>
                  <div className="max-h-80 overflow-y-auto">
                    {notifs.length === 0 && <p className="px-3 py-4 text-sm text-slate-400">暂无通知</p>}
                    {notifs.map((n) => (
                      <button
                        key={n.id}
                        onClick={() => void openNotif(n)}
                        className={`block w-full border-b border-slate-50 px-3 py-2 text-left hover:bg-slate-50 ${n.is_read ? "opacity-60" : ""}`}
                      >
                        <span className="block text-sm font-medium text-slate-800">
                          {!n.is_read && <span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-500" />}
                          {n.title}
                        </span>
                        <span className="block truncate text-xs text-slate-500">{n.content}</span>
                        <span className="block text-[11px] text-slate-400">{new Date(n.created_at).toLocaleString()}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 pb-3">
          <Link href="/workspace" className={quickBtn}>工作台大厅</Link>
          <Link href="/workspace/skills" className={quickBtn}>我的技能档案（AI 预审）</Link>
          <Link href="/" className={quickBtn}>返回首页演示</Link>
          <button onClick={() => void logout()} className={`${quickBtn} ml-auto`}>退出登录</button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </ViewContext.Provider>
  );
}
