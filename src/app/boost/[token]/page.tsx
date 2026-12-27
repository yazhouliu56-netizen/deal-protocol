"use client";

/**
 * 批21 助力分享页 /boost/[token]：展示本单助力剩余与全站回馈水位；
 * 登录亲友点击即预锁助力（后端同源计算水位阀/衰减/暴击）；余量见底自动暂停并明示恢复口径。
 */
import { use, useEffect, useState } from "react";
import PublicShell from "@/components/shared/PublicShell";

interface BoostSummary {
  targetYuan: number;
  remainingYuan: number;
  consumedYuan: number;
  expiresAt: string;
  status: string;
  paused: boolean;
  valveLevel: string;
  balanceYuan: number;
  message: string | null;
}

export default function BoostPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [summary, setSummary] = useState<BoostSummary | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void fetch(`/api/boost/${token}`)
      .then(async (r) => {
        const j = (await r.json().catch(() => null)) as BoostSummary & { error?: string };
        if (!r.ok) throw new Error(j?.error ?? "助力链接已失效");
        return j;
      })
      .then((j) => {
        if (alive) setSummary(j);
      })
      .catch((e: unknown) => {
        if (alive) setErr(e instanceof Error ? e.message : "助力链接已失效");
      });
    return () => {
      alive = false;
    };
  }, [token]);

  const assist = async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/boost/${token}/assist`, { method: "POST" });
      const j = (await r.json().catch(() => null)) as {
        error?: string; amountYuan?: number; critKind?: string; remainingYuan?: number;
      } | null;
      if (!r.ok || !j) {
        setMsg(j?.error ?? "助力失败，请登录后重试");
        if (r.status === 401) setMsg("请先登录再为本单助力");
        return;
      }
      const critText =
        j.critKind === "free" ? "全单免单礼遇已触发！" : j.critKind === "double" ? "暴击翻倍已触发！" : "";
      setMsg(`已为本单助力立减 ¥${j.amountYuan} ${critText}`.trim());
      setSummary((prev) => (prev ? { ...prev, remainingYuan: Number(j.remainingYuan ?? prev.remainingYuan) } : prev));
    } catch {
      setMsg("网络异常，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <PublicShell maxWidth="max-w-xl">
      <h1 className="text-xl font-black text-[var(--color-duo-eel)]">为这单服务助力立减</h1>
      {err && <p className="rounded-2xl bg-[var(--color-duo-blue-mist)] px-4 py-3 text-sm font-bold">{err}</p>}
      {summary && (
        <section className="space-y-3 rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <p className="text-sm leading-6 text-[var(--color-duo-eel)]" data-testid="boost-remaining">
            本单助力目标 ¥{summary.targetYuan} · 已攒 ¥{summary.consumedYuan} · 还差{" "}
            <b>¥{summary.remainingYuan}</b> 攒满
          </p>
          <p className="text-xs leading-5 text-[var(--color-duo-wolf)]">
            72 小时助力窗至 {new Date(summary.expiresAt).toLocaleString("zh-CN")} · 当前全站守信回馈余量 ¥{summary.balanceYuan}（水位{summary.valveLevel}）
          </p>
          {summary.paused ? (
            <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm font-bold text-amber-800" data-testid="boost-paused-note">
              当前补贴余量已兑完，全网每成交新单实时注入恢复
            </p>
          ) : (
            <button
              type="button"
              className="rounded-full bg-[var(--color-duo-blue-ink)] px-5 py-2.5 text-sm font-bold text-white disabled:opacity-60"
              data-testid="boost-assist-btn"
              disabled={busy || summary.remainingYuan <= 0}
              onClick={() => void assist()}
            >
              为 TA 助力一刀
            </button>
          )}
          {msg && <p className="text-sm font-bold text-[var(--color-duo-blue-ink)]">{msg}</p>}
        </section>
      )}
    </PublicShell>
  );
}
