"use client";
import { useEffect, useRef, useState } from "react";
import DarkSheetShell from "@/components/ui/DarkSheetShell";
import { useDragToDismiss } from "@/adapters/ui/useDragToDismiss";
import { lockEdgeGesture } from "@/components/shared/edgeGestureLock";
import { toast } from "@/base/platform/toast";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { resolveAuthNext } from "@/lib/auth-next";
import { Briefcase, ShieldCheck, Sparkles, Target, Zap, type LucideIcon } from "lucide-react";

/** 4A 登录回跳消费：URL ?next= 优先，其次 oto:workspace-next 存储标记；成功跳转返回 true。 */
function consumeAuthNextAndNavigate(): boolean {
  try {
    const stored = window.localStorage.getItem("oto:workspace-next");
    const next = resolveAuthNext(window.location.search, stored);
    if (next) {
      window.localStorage.removeItem("oto:workspace-next");
      window.location.href = next;
      return true;
    }
  } catch { /* 存储/URL 不可用时走常规收起 */ }
  return false;
}

/**
 * OTO 前庭登录抽屉（Step 2 真并轨后）。
 * - 单通道：手机号真实短信（POST /api/auth/sms/send+verify），成功即写
 *   服务端 Session Cookie，全站 Supabase 真实身份源。
 * - 游客浏览态：未登录不阻断前台，仅功能入口引导登录。
 * - 身份桥（read/refresh/clearAuthAccount + oto:auth-changed）：Supabase
 *   Session 的同步投影，供 ProfilePage 等消费方即时刷新。
 * - 演示沙盒账号与 Web3 假钱包已下线（Phase 2.2）。
 */

/**
 * 历史种子键（不再写入，仅保留导出供旧测试/旧种子识别）。
 * @deprecated Phase 2.2 起身份唯一真相源为 Supabase Session。
 */
export const AUTH_ACCOUNT_KEY = "oto-auth-account";

export type AuthRole = "employer" | "provider" | "host";
export type AuthMethod = "phone" | "session";

export interface AuthAccount {
  nickname: string;
  emoji: string;
  role: AuthRole;
  method: AuthMethod;
  at: number;
  uid?: string;
  phone?: string;
}

export const AUTH_OPEN_EVENT = "oto:auth-open";
export const AUTH_CHANGED_EVENT = "oto:auth-changed";

const ROLE_LABEL: Record<AuthRole, string> = {
  employer: "需求方 · 雇主",
  provider: "响应者 · 服务者",
  host: "组局主理人",
};

const ROLE_ICON: Record<AuthRole, LucideIcon> = {
  employer: Briefcase,
  provider: Sparkles,
  host: Target,
};

/**
 * 服务端 role → OTO 展示 role（核准映射）。
 * admin 归雇主侧展示（管理后台另有入口）；未知值一律雇主兜底。
 */
export function mapServerRoleToOto(role: string | null | undefined): AuthRole {
  if (role === "provider" || role === "both") return "provider";
  return "employer";
}

/**
 * OTO role → 服务端 role（核准映射，users 表 CHECK 合法）。
 * 严禁写出 user/client/roles。
 */
export function mapOtoRoleToServer(role: AuthRole): "demander" | "provider" {
  return role === "employer" ? "demander" : "provider";
}

export function maskPhoneDisplay(phone: string): string {
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

let cachedAccount: AuthAccount | null = null;

function setCachedAccount(account: AuthAccount | null) {
  cachedAccount = account;
  window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
}

/** 同步投影：返回最近一次 refresh 的结果（未刷新过为 null）。 */
export function readAuthAccount(): AuthAccount | null {
  return cachedAccount;
}

/**
 * 真实 Session 拉取：Supabase getSession → /api/profile 角色校准 →
 * 写入同步投影并广播。无会话则清投影。网络异常时保持旧投影不变。
 */
export async function refreshAuthAccount(): Promise<AuthAccount | null> {
  try {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      setCachedAccount(null);
      return null;
    }
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session) {
      setCachedAccount(null);
      return null;
    }
    const meta = (session.user.user_metadata ?? {}) as Record<string, unknown>;
    let role = typeof meta.role === "string" ? meta.role : null;
    let phone = typeof meta.phone === "string" ? meta.phone : null;
    let name = typeof meta.name === "string" ? meta.name : null;
    try {
      const res = await fetch("/api/profile");
      if (res.ok) {
        const data = (await res.json()) as {
          user?: { role?: string; phone?: string; name?: string } | null;
        };
        if (data.user) {
          role = data.user.role ?? role;
          phone = data.user.phone ?? phone;
          name = data.user.name ?? name;
        }
      }
    } catch {
      /* profile  enrichment 失败：退回 metadata */
    }
    const otoRole = mapServerRoleToOto(role);
    const account: AuthAccount = {
      nickname: name || (phone ? maskPhoneDisplay(phone) : (session.user.email?.split("@")[0] ?? "用户")),
      // 22B：emoji 字段仅存量兼容（不再写象形字符，渲染走 ROLE_ICON 矢量图标）
      emoji: "",
      role: otoRole,
      method: "session",
      at: Date.now(),
      uid: session.user.id,
      phone: phone ?? undefined,
    };
    setCachedAccount(account);
    return account;
  } catch {
    return cachedAccount;
  }
}

export async function clearAuthAccount() {
  try {
    await getBrowserSupabase()?.auth.signOut();
  } catch {
    /* 登出失败也清本地投影 */
  }
  setCachedAccount(null);
}

/** 前台任意位置呼出登录抽屉（无整页跳转）。 */
export function openAuthSheet() {
  window.dispatchEvent(new Event(AUTH_OPEN_EVENT));
}

/* 4B 浅色 Duo 信任风：白底面板 + Duo 语义 Token（绿主行动/蓝辅助），与 /dp/login 完全同语言；
 * 类名/结构与旧暗色版一致（含 /demo 挂载时同一外观），仅换肤。输入 16px 防 iOS 聚焦缩放，面板 92dvh + 安全区留白。 */
const AUTH_SHEET_CSS = `
.auth-sheet{
  background:#ffffff;
  border-radius:26px 26px 0 0;border:1px solid var(--color-duo-swan,#e5e5e5);border-bottom:none;
  box-shadow:0 -12px 40px -12px rgba(15,23,42,.25);
  max-height:92dvh;overflow-y:auto;padding:10px 18px calc(env(safe-area-inset-bottom,0px) + 22px);
  color:var(--color-duo-eel,#4b4b4b);font-size:14px}
.auth-title{display:flex;justify-content:space-between;align-items:center}
.auth-title h3{margin:0;font-size:16px;font-weight:800;color:var(--color-duo-eel,#4b4b4b)}
.auth-close{border:1px solid var(--color-duo-swan,#e5e5e5);background:var(--color-duo-polar,#f7f7f7);
  color:var(--color-duo-wolf,#767676);border-radius:12px;
  min-width:48px;min-height:48px;font-size:12px;cursor:pointer;transition:background .2s}
.auth-close:hover{background:#ffffff}
.auth-tabs{display:flex;gap:6px;margin-top:14px;background:var(--color-duo-polar,#f7f7f7);
  border:1px solid var(--color-duo-swan,#e5e5e5);border-radius:16px;padding:4px}
.auth-tab{flex:1;min-width:0;min-height:48px;border:none;border-radius:12px;cursor:pointer;
  font-size:12px;font-weight:700;color:var(--color-duo-wolf,#767676);background:transparent;
  transition:all .2s}
.auth-tab-active{background:#ffffff;color:var(--color-duo-blue-ink,#0a6ea8);
  box-shadow:0 1px 6px rgba(15,23,42,.12)}
.auth-body{margin-top:14px}
.auth-phone-row{display:flex;gap:8px}
.auth-input{flex:1;min-width:0;min-height:48px;border-radius:14px;background:#ffffff;
  border:1px solid var(--color-duo-swan,#e5e5e5);padding:0 14px;font-size:16px;
  color:var(--color-duo-eel,#4b4b4b);outline:none;transition:border-color .2s}
.auth-input:focus{border-color:var(--color-duo-blue,#1cb0f6)}
.auth-input::placeholder{color:var(--color-duo-hare,#afafaf)}
.auth-primary{min-height:48px;border:none;border-radius:14px;cursor:pointer;font-weight:800;
  font-size:14px;color:#1c1c1c;padding:0 16px;background:var(--color-duo-green,#58cc02);
  box-shadow:inset 0 -2px 0 var(--color-duo-green-dark,#58a700);transition:filter .2s,transform .15s}
.auth-primary:disabled{opacity:.45;cursor:not-allowed}
.auth-primary:not(:disabled):active{transform:scale(.985)}
.auth-hint{font-size:12px;color:var(--color-duo-wolf,#767676);margin-top:8px;line-height:1.6}
.auth-demo-grid{display:flex;flex-direction:column;gap:8px}
.auth-demo-item{display:flex;align-items:center;gap:12px;min-height:56px;padding:8px 12px;
  border-radius:16px;border:1px solid var(--color-duo-swan,#e5e5e5);cursor:pointer;text-align:left;
  background:#ffffff;transition:border-color .2s,background .2s}
.auth-demo-item:hover{border-color:var(--color-duo-blue,#1cb0f6);background:var(--color-duo-blue-mist,#ddf4ff)}
.auth-demo-item:active{transform:scale(.985)}
.auth-demo-emoji{width:36px;height:36px;border-radius:12px;display:flex;align-items:center;
  justify-content:center;font-size:18px;background:var(--color-duo-blue-mist,#ddf4ff);
  border:1px solid var(--color-duo-swan,#e5e5e5)}
.auth-demo-label{font-size:13px;font-weight:700;color:var(--color-duo-eel,#4b4b4b)}
.auth-demo-role{font-size:11px;color:var(--color-duo-wolf,#767676);margin-top:1px}
.auth-wallet-box{display:flex;flex-direction:column;align-items:center;gap:10px;
  padding:20px 14px;border-radius:18px;border:1px dashed var(--color-duo-blue,#1cb0f6);
  background:var(--color-duo-blue-mist,#ddf4ff)}
.auth-wallet-id{font-size:11px;color:var(--color-duo-blue-ink,#0a6ea8);font-family:ui-monospace,monospace;
  word-break:break-all;text-align:center}
.auth-signed-in{display:flex;align-items:center;gap:10px;padding:12px;border-radius:16px;
  background:var(--color-duo-polar,#f7f7f7);
  border:1px solid var(--color-duo-green,#58cc02)}
.auth-signed-in-name{font-size:13px;font-weight:800;color:var(--color-duo-green-ink,#357a00)}
.auth-quit{background:#ffffff;border:1px solid var(--color-duo-swan,#e5e5e5);
  box-shadow:none;color:#b91c1c}
.auth-sheet .dsheet-grip{background:#cbd5e1}
`;

/** 登录抽屉（半屏毛玻璃 · 真实短信单通道 · 下拉手势收起）。 */
export default function AuthSheet() {
  const [open, setOpen] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [account, setAccount] = useState<AuthAccount | null>(null);
  const [phone, setPhone] = useState("");
  const [smsSent, setSmsSent] = useState(false);
  const [smsCode, setSmsCode] = useState("");
  const [countdown, setCountdown] = useState(0);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // 模块1 一站式：登录/注册双态 + 协议同意 + 忘记密码 + 注册引导态
  const [mode, setMode] = useState<"login" | "register">("login");
  const [agreed, setAgreedState] = useState(() => {
    try { return window.localStorage.getItem("oto:agreed-terms") === "1"; } catch { return false; }
  });
  const setAgreed = (v: boolean) => {
    setAgreedState(v);
    try { window.localStorage.setItem("oto:agreed-terms", v ? "1" : "0"); } catch { /* 存储不可用则仅本次会话生效 */ }
  };
  const [forgotOpen, setForgotOpen] = useState(false);
  const [resetEmail, setResetEmail] = useState("");
  const [resetMsg, setResetMsg] = useState<string | null>(null);
  const [regName, setRegName] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [regBusy, setRegBusy] = useState(false);
  const [needsConfirm, setNeedsConfirm] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const { dragRef: gripDragRef } = useDragToDismiss({
    onDismiss: () => {
      if (dismissing) return;
      beginDismiss();
    },
    enabled: open,
  });

  // 景深微缩：抽屉打开期间锁定边缘手势并驱动底层视口 scale/brightness
  useEffect(() => {
    lockEdgeGesture(open);
    return () => lockEdgeGesture(false);
  }, [open]);

  const dismissTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (dismissTimerRef.current != null) window.clearTimeout(dismissTimerRef.current);
    };
  }, []);

  function beginDismiss() {
    if (dismissing) return;
    setDismissing(true);
    if (dismissTimerRef.current != null) window.clearTimeout(dismissTimerRef.current);
    dismissTimerRef.current = window.setTimeout(() => {
      setDismissing(false);
      setOpen(false);
    }, 220);
  }

  // 全局呼出（oto:auth-open）与登录态变更（oto:auth-changed）。
  // 打开即从真实 Session 刷新投影，保证卡面与服务端一致。
  useEffect(() => {
    const onOpen = () => {
      setAccount(readAuthAccount());
      setOpen(true);
      void refreshAuthAccount().then((fresh) => {
        if (fresh) setAccount(fresh);
      });
    };
    const onChanged = () => setAccount(readAuthAccount());
    window.addEventListener(AUTH_OPEN_EVENT, onOpen);
    window.addEventListener(AUTH_CHANGED_EVENT, onChanged);
    return () => {
      window.removeEventListener(AUTH_OPEN_EVENT, onOpen);
      window.removeEventListener(AUTH_CHANGED_EVENT, onChanged);
    };
  }, []);

  // 验证码倒计时：单一定时器，tick 内自停。
  useEffect(() => {
    timerRef.current = setInterval(() => {
      setCountdown((c) => (c > 0 ? c - 1 : 0));
    }, 1000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  const phoneValid = /^1[3-9]\d{9}$/.test(phone);

  async function handleSendSms() {
    if (!phoneValid || sending || countdown > 0) return;
    setSending(true);
    setFormError(null);
    try {
      const res = await fetch("/api/auth/sms/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        error?: string;
        message?: string;
      } | null;
      if (!res.ok || !data?.success) {
        throw new Error(data?.error === "SMS_GATEWAY_NOT_CONFIGURED" || data?.error === "SMS_SEND_FAILED"
          ? (data.message ?? "短信发送失败")
          : (data?.error ?? "发送失败，请稍后重试"));
      }
      setSmsSent(true);
      setCountdown(60);
      toast("验证码已发送", "success");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "发送失败，请稍后重试");
    } finally {
      setSending(false);
    }
  }

  async function handlePhoneLogin() {
    if (!phoneValid || smsCode.length !== 6 || verifying) return;
    setVerifying(true);
    setFormError(null);
    try {
      const res = await fetch("/api/auth/sms/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, code: smsCode }),
      });
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        error?: string;
        isNewUser?: boolean;
      } | null;
      if (!res.ok || !data?.success) {
        throw new Error(data?.error ?? "验证失败，请检查验证码");
      }
      const fresh = await refreshAuthAccount();
      if (fresh) setAccount(fresh);
      // 模块1 新人一步指引：短信建号首次登录给温柔欢迎（isNewUser 只在建号那次为 true）
      if (data.isNewUser) {
        toast("欢迎加入 OTO！可以先去体验发需求，或完善实名认证与技能档案。", "success");
      } else {
        toast(`✅ 已登录 · ${fresh?.nickname ?? phone}（真实身份）`, "success");
      }
      if (!consumeAuthNextAndNavigate()) beginDismiss();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "验证失败");
    } finally {
      setVerifying(false);
    }
  }

  async function handleEmailLogin(emailAddr: string, pwd: string) {
    if (emailBusy) return;
    setEmailBusy(true);
    setFormError(null);
    try {
      const supabase = getBrowserSupabase();
      if (!supabase) throw new Error("登录服务不可用，请稍后重试");
      const { error } = await supabase.auth.signInWithPassword({ email: emailAddr, password: pwd });
      if (error) {
        throw new Error(
          error.message.includes("Invalid login credentials")
            ? "邮箱或密码不对，请检查后重试"
            : error.message,
        );
      }
      const fresh = await refreshAuthAccount();
      if (fresh) setAccount(fresh);
      toast(`✅ 已登录 · ${fresh?.nickname ?? emailAddr}（真实身份）`, "success");
      if (!consumeAuthNextAndNavigate()) beginDismiss();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "登录失败");
    } finally {
      setEmailBusy(false);
    }
  }

  /** 模块1 忘记密码：发重置邮件，链接落 /auth/reset-password 回调页设新密码。 */
  async function handleForgot() {
    const em = (resetEmail.trim() || email.trim());
    setResetMsg(null);
    if (!em) {
      setResetMsg("请先填写邮箱");
      return;
    }
    const supabase = getBrowserSupabase();
    if (!supabase) {
      setResetMsg("登录服务不可用，请稍后重试");
      return;
    }
    const { error } = await supabase.auth.resetPasswordForEmail(em, {
      redirectTo: `${window.location.origin}/auth/reset-password`,
    });
    if (error) {
      setResetMsg(error.message.includes("rate") ? "发送太频繁，请稍后再试" : error.message);
      return;
    }
    setResetMsg("重置邮件已发送，请查收邮箱并点击链接设置新密码。");
  }

  /** 模块1 新用户注册：接现成 POST /api/register；本地确认关闭直接签入，开启时给查收邮件引导态。 */
  async function handleRegister() {
    if (regBusy) return;
    if (!agreed) {
      setFormError("请先勾选并同意《平台服务协议与隐私政策》");
      return;
    }
    setRegBusy(true);
    setFormError(null);
    setNeedsConfirm(false);
    try {
      const res = await fetch("/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 批14：分享链接 ?ref=<邀请人id> 透传归因（服务端三重校验后落 referrer_id）
        body: JSON.stringify({
          name: regName.trim(),
          email: regEmail.trim(),
          password: regPassword,
          role: "demander",
          referrerId: (() => {
            try {
              const ref = new URLSearchParams(window.location.search).get("ref");
              return ref && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref) ? ref : undefined;
            } catch {
              return undefined;
            }
          })(),
          // 批20：合作组织推广码透传（?partner_promo= 优先，其次 ?ref= 非 UUID 时按推广码）
          partnerPromoCode: (() => {
            try {
              const q = new URLSearchParams(window.location.search);
              const promo = q.get("partner_promo") ?? q.get("partnerPromo");
              if (promo && /^[A-Za-z0-9]{4,16}$/.test(promo.trim())) return promo.trim().toUpperCase();
              const ref = q.get("ref");
              if (ref && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref) && /^[A-Za-z0-9]{4,16}$/.test(ref.trim())) {
                return ref.trim().toUpperCase();
              }
              return undefined;
            } catch {
              return undefined;
            }
          })(),
        }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
      if (res.status === 409) {
        setFormError("该邮箱已注册，请切换到「登录」用密码登录，或点「忘记密码？」重置。");
        return;
      }
      if (!res.ok) {
        throw new Error(data?.message || "注册失败，请检查邮箱与密码后重试");
      }
      const supabase = getBrowserSupabase();
      if (!supabase) throw new Error("登录服务不可用，请稍后重试");
      const { error: signErr } = await supabase.auth.signInWithPassword({ email: regEmail.trim(), password: regPassword });
      if (signErr) {
        // 线上开启邮箱确认时：账号已建但需先验邮，给明确引导而非死胡同报错。
        setNeedsConfirm(true);
        return;
      }
      const fresh = await refreshAuthAccount();
      if (fresh) setAccount(fresh);
      toast(`欢迎加入 OTO，${regName.trim()}！可以先去发一条需求，或完善实名认证。`, "success");
      if (!consumeAuthNextAndNavigate()) beginDismiss();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "注册失败，请稍后重试");
    } finally {
      setRegBusy(false);
    }
  }

  async function handleLogout() {
    await clearAuthAccount();
    setAccount(null);
    setPhone("");
    setSmsSent(false);
    setSmsCode("");
    setFormError(null);
    toast("已退出登录 · 回到访客浏览", "success");
    beginDismiss();
  }

  function handleOpenChange(next: boolean) {
    if (!next) beginDismiss();
  }

  if (!open) return null;

  return (
    <div data-testid="auth-sheet">
      <style>{AUTH_SHEET_CSS}</style>
      <DarkSheetShell
        onClose={() => handleOpenChange(false)}
        maskZ={90}
        panelZ={91}
        panelClass="auth-sheet"
        dismissing={dismissing}
        gripRef={gripDragRef as React.Ref<HTMLDivElement>}
        ariaLabel="登录"
      >

        <div className="auth-title">
          <h3 data-testid="auth-title">
            {account ? "切换 / 退出账号" : "登录 OTO 空间"}
          </h3>
          <button type="button" className="auth-close" data-action="close" onClick={() => handleOpenChange(false)}>
            ✕ 收起
          </button>
        </div>

        {account ? (
          <>
            <div className="auth-signed-in" data-testid="signed-in">
              <span className="text-[var(--color-duo-blue-ink)]">{(() => { const RoleIcon = ROLE_ICON[account.role] ?? Briefcase; return <RoleIcon className="size-6" aria-hidden="true" />; })()}</span>
              <div className="min-w-0">
                <div className="auth-signed-in-name">{account.nickname}</div>
                <div className="text-[11px] text-[var(--color-duo-wolf)] mt-px">
                  {ROLE_LABEL[account.role]} · 真实身份
                </div>
              </div>
            </div>
            <div className="flex gap-2 mt-3">
              <button type="button" className="auth-primary auth-quit flex-1" data-action="logout" onClick={handleLogout}>
                退出登录
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="auth-tabs" role="tablist" aria-label="登录或注册切换">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "login"}
                data-action="tab-login"
                data-testid="auth-tab-login"
                className={`auth-tab ${mode === "login" ? "auth-tab-active" : ""}`}
                onClick={() => { setMode("login"); setFormError(null); }}
              >
                登录
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "register"}
                data-action="tab-register"
                data-testid="auth-tab-register"
                className={`auth-tab ${mode === "register" ? "auth-tab-active" : ""}`}
                onClick={() => { setMode("register"); setFormError(null); }}
              >
                新用户注册
              </button>
            </div>
            <div className="auth-body">
            {mode === "login" ? (
              <>
              {/* 邮箱+密码优先入口（3C：工作台/种子账号直登，不再被纯短信截胡） */}
              <div data-testid="tab-email">
                <input
                  className="auth-input"
                  name="auth-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="邮箱（如 demander.local@oto.test）"
                  aria-label="邮箱"
                  data-testid="email-input"
                />
                <input
                  className="auth-input mt-2"
                  name="auth-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && email.trim() && password) void handleEmailLogin(email.trim(), password);
                  }}
                  placeholder="密码"
                  aria-label="密码"
                  data-testid="password-input"
                />
                <button
                  type="button"
                  className="auth-primary"
                  style={{ width: "100%", marginTop: 12 }}
                  disabled={emailBusy || !email.trim() || !password}
                  data-action="email-login"
                  onClick={() => void handleEmailLogin(email.trim(), password)}
                >
                  {emailBusy ? "登录中…" : "邮箱密码登录"}
                </button>
                <div className="mt-2 text-right">
                  <button
                    type="button"
                    data-testid="forgot-password-toggle"
                    className="text-xs font-bold text-[var(--color-duo-blue-ink)] underline"
                    onClick={() => setForgotOpen((v) => !v)}
                  >
                    忘记密码？
                  </button>
                </div>
                {forgotOpen && (
                  <div className="mt-2" data-testid="forgot-box">
                    <input
                      className="auth-input"
                      type="email"
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      placeholder="输入注册邮箱，用于接收重置链接"
                      aria-label="重置邮箱"
                      data-testid="reset-email-input"
                    />
                    <button
                      type="button"
                      className="auth-primary"
                      style={{ width: "100%", marginTop: 8 }}
                      data-action="send-reset"
                      data-testid="reset-send-btn"
                      onClick={() => void handleForgot()}
                    >
                      发送重置邮件
                    </button>
                    {resetMsg && <p className="auth-hint" role="status">{resetMsg}</p>}
                  </div>
                )}
                {process.env.NODE_ENV !== "production" && (
                  <div className="mt-3 flex flex-col gap-2">
                    <button
                      type="button"
                      className="auth-demo-item"
                      data-action="quick-login-a"
                      disabled={emailBusy}
                      onClick={() => void handleEmailLogin("demander.local@oto.test", "LocalTest123!")}
                    >
                      <span className="auth-demo-emoji"><Zap className="size-5" aria-hidden="true" /></span>
                      <span>
                        <span className="auth-demo-label">一键登录：测试用户 A（13000000001）</span>
                        <span className="auth-demo-role block">本地开发快捷登录 · 需求方账号</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="auth-demo-item"
                      data-action="quick-login-b"
                      disabled={emailBusy}
                      onClick={() => void handleEmailLogin("provider.local@oto.test", "LocalTest456!")}
                    >
                      <span className="auth-demo-emoji"><Zap className="size-5" aria-hidden="true" /></span>
                      <span>
                        <span className="auth-demo-label">一键登录：测试用户 B（13000000002）</span>
                        <span className="auth-demo-role block">本地开发快捷登录 · 服务方账号</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="auth-demo-item"
                      data-action="quick-login-admin"
                      disabled={emailBusy}
                      onClick={() => void handleEmailLogin("admin.local@oto.test", "LocalAdmin123!")}
                    >
                      <span className="auth-demo-emoji"><ShieldCheck className="size-5" aria-hidden="true" /></span>
                      <span>
                        <span className="auth-demo-label">一键登录：测试管理员（13000000003）</span>
                        <span className="auth-demo-role block">本地开发快捷登录 · 管理员账号</span>
                      </span>
                    </button>
                  </div>
                )}
              </div>
              <p className="auth-hint" style={{ textAlign: "center", marginTop: 14 }}>— 或使用短信验证码登录 —</p>
              <div data-testid="tab-phone">
                <div className="auth-phone-row">
                  <input
                    className="auth-input"
                    name="auth-phone"
                    type="tel"
                    inputMode="numeric"
                    maxLength={11}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))}
                    placeholder="11 位手机号"
                    aria-label="手机号"
                    data-testid="phone-input"
                  />
                  <button
                    type="button"
                    className="auth-primary"
                    disabled={!phoneValid || sending || countdown > 0}
                    data-action="send-sms"
                    onClick={handleSendSms}
                  >
                    {countdown > 0 ? `${countdown}s 后重发` : sending ? "发送中…" : smsSent ? "重新发送" : "发送验证码"}
                  </button>
                </div>
                {smsSent && (
                  <input
                    className="auth-input mt-2"
                    name="auth-sms-code"
                    inputMode="numeric"
                    maxLength={6}
                    value={smsCode}
                    onChange={(e) => setSmsCode(e.target.value.replace(/\D/g, ""))}
                    placeholder="6 位短信验证码"
                    aria-label="验证码"
                    data-testid="sms-input"
                  />
                )}
                <label className="auth-hint" style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                  <input
                    type="checkbox"
                    data-testid="auth-agree"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0"
                  />
                  <span>
                    我已阅读并同意
                    <a href="/legal" target="_blank" rel="noreferrer" className="font-bold underline">《平台服务协议与隐私政策》</a>
                  </span>
                </label>
                <button
                  type="button"
                  className="auth-primary"
                  style={{ width: "100%", marginTop: 12 }}
                  disabled={!smsSent || smsCode.length !== 6 || verifying || !agreed}
                  data-action="phone-login"
                  onClick={handlePhoneLogin}
                >
                  {verifying ? "验证中…" : smsSent ? "验证并登录" : "先发送验证码"}
                </button>
                {formError && (
                  <p className="auth-hint text-red-600" data-testid="auth-error">
                    {formError}
                  </p>
                )}
                <p className="auth-hint">
                  真实短信验证，登录态全站通用。未登录可继续游客浏览。
                </p>
              </div>
              </>
            ) : (
              <div data-testid="tab-register">
                <input
                  className="auth-input"
                  type="text"
                  autoComplete="name"
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder="昵称（展示在个人名片上）"
                  aria-label="昵称"
                  data-testid="register-name-input"
                />
                <input
                  className="auth-input mt-2"
                  type="email"
                  autoComplete="email"
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder="邮箱（如 you@example.com）"
                  aria-label="注册邮箱"
                  data-testid="register-email-input"
                />
                <input
                  className="auth-input mt-2"
                  type="password"
                  autoComplete="new-password"
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && agreed && regName.trim() && regEmail.trim() && regPassword) void handleRegister();
                  }}
                  placeholder="设置登录密码"
                  aria-label="注册密码"
                  data-testid="register-password-input"
                />
                <label className="auth-hint" style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                  <input
                    type="checkbox"
                    data-testid="auth-agree"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0"
                  />
                  <span>
                    我已阅读并同意
                    <a href="/legal" target="_blank" rel="noreferrer" className="font-bold underline">《平台服务协议与隐私政策》</a>
                    ，自愿注册账号。
                  </span>
                </label>
                <button
                  type="button"
                  className="auth-primary"
                  style={{ width: "100%", marginTop: 12 }}
                  disabled={regBusy || !agreed || !regName.trim() || !regEmail.trim() || !regPassword}
                  data-action="register"
                  data-testid="register-submit"
                  onClick={() => void handleRegister()}
                >
                  {regBusy ? "注册中…" : "注册并登录"}
                </button>
                {needsConfirm && (
                  <p className="auth-hint" role="status" data-testid="register-confirm-hint">
                    注册成功！验证邮件已发送到邮箱，请查收并点击链接完成确认，再用邮箱密码登录。
                  </p>
                )}
                {formError && (
                  <p className="auth-hint text-red-600" data-testid="auth-error">
                    {formError}
                  </p>
                )}
                <p className="auth-hint">注册即创建账号，登录后可直接发单体验；发布前需完成实名认证。</p>
              </div>
            )}
            </div>
          </>
        )}
      </DarkSheetShell>
    </div>
  );
}