"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getBrowserSupabase } from "@/lib/supabase-browser";

/**
 * 模块1 密码重置回调页：resetPasswordForEmail 跳转落点。
 * Supabase 浏览器客户端会自动消费 URL hash 中的恢复会话，随后用 updateUser 设新密码。
 */
export default function ResetPasswordPage() {
  const router = useRouter();
  const [hasSession, setHasSession] = useState<boolean | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(async () => {
      const sb = getBrowserSupabase();
      if (!sb) {
        if (!cancelled) setHasSession(false);
        return;
      }
      // hash 中的恢复令牌需要一点时间被客户端解析进会话。
      await new Promise((r) => setTimeout(r, 600));
      const { data } = await sb.auth.getSession();
      if (!cancelled) setHasSession(!!data.session);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = async () => {
    setMsg("");
    if (newPassword.length < 6) {
      setMsg("新密码长度至少为 6 位");
      return;
    }
    if (newPassword !== confirmPassword) {
      setMsg("两次输入的新密码不一致");
      return;
    }
    const sb = getBrowserSupabase();
    if (!sb) {
      setMsg("登录服务不可用，请稍后重试");
      return;
    }
    setBusy(true);
    try {
      const { error } = await sb.auth.updateUser({ password: newPassword });
      if (error) {
        setMsg(error.message);
        return;
      }
      setMsg("密码已重置，正在进入工作台…");
      setTimeout(() => router.push("/"), 700);
    } catch {
      setMsg("网络异常，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-[70vh] w-full max-w-md flex-col items-center justify-center px-4 py-10">
      <div className="w-full rounded-3xl border border-[var(--color-duo-swan)] bg-white p-6 shadow-sm">
        <h1 className="text-xl font-black text-[var(--color-duo-eel)]">重置登录密码</h1>
        <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">通过邮件链接进入后在此设置新密码。</p>

        {hasSession === false && (
          <p className="mt-4 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
            重置链接已过期或无效，请回到登录抽屉重新申请。
          </p>
        )}

        <div className="mt-4 space-y-3">
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="新密码（至少 6 位）"
            aria-label="新密码"
            data-testid="reset-new-password"
            className="min-h-[48px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-4 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
          />
          <input
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="再次输入新密码"
            aria-label="确认新密码"
            data-testid="reset-confirm-password"
            className="min-h-[48px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-4 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
          />
          {msg && (
            <p className="rounded-xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-sm text-[var(--color-duo-blue-ink)]" role="status">
              {msg}
            </p>
          )}
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || hasSession !== true}
            data-testid="reset-submit"
            className="min-h-[48px] w-full rounded-2xl bg-[var(--color-duo-green)] text-sm font-bold text-neutral-900 shadow-sm hover:brightness-105 disabled:opacity-40"
          >
            {busy ? "提交中…" : "设置新密码并进入"}
          </button>
        </div>
      </div>
    </main>
  );
}
