"use client";

/**
 * 批19C 超级会员页（双身份通用）：查看会员态/额度/券，开通走本地测试通道模拟（mock 记账不真实收款）。
 * 终端用户界面无区域切换（区域开关仅服务端配置）。
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Crown, Ticket } from "lucide-react";
import { useSession } from "@/components/SessionProvider";

interface VoucherView {
  id: string;
  voucher_type: string;
  amount_yuan: number;
  expires_at: string;
}

interface MembershipBody {
  membership?: {
    active: boolean;
    expiresAt: string | null;
    monthlyCommissionSavedYuan: number;
    monthlyFreePostsUsed: number;
    monthlyBuddyFreeUsed: number;
  } | null;
  vouchers?: VoucherView[];
}

const VOUCHER_LABELS: Record<string, string> = {
  referral_unlock: "老带新解锁券",
  repurchase_14d: "14天复购券",
  service_recovery: "安抚券",
};

export default function MembershipPage() {
  const { user, loading } = useSession();
  const [data, setData] = useState<MembershipBody | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/membership", { cache: "no-store" });
      if (r.ok) setData((await r.json()) as MembershipBody);
    } catch {
      /* 加载失败保持空态 */
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    queueMicrotask(() => {
      void load();
    });
  }, [user, load]);

  if (loading) return null;
  if (!user) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-10">
        <p className="rounded-2xl bg-white p-5 text-base text-[var(--color-duo-eel)] shadow-sm">请先登录后查看超级会员。</p>
      </main>
    );
  }

  const m = data?.membership ?? null;
  return (
    <main className="mx-auto max-w-2xl space-y-4 px-4 py-8">
      <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="membership-card">
        <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--color-duo-eel)]">
          <Crown className="size-6 text-amber-500" aria-hidden="true" /> 💎 超级会员（双身份通用）
        </h1>
        <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]">
          买方：每周免费发单 10 次 · 搭子免费 8 次/周 · Live 每日 20 次；卖方：抽佣减免 −2.5%（月封顶 ¥150）。额度均有硬上限、绝不无限；命中互刷风控将自动熔断跳过减免与券补贴。
        </p>
        {m?.active ? (
          <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm font-bold text-amber-900" data-testid="membership-active-note">
            会员生效中 · 到期 {m.expiresAt ? new Date(m.expiresAt).toLocaleDateString("zh-CN") : "—"} · 本月已享抽佣减免 ¥{m.monthlyCommissionSavedYuan}
          </p>
        ) : (
          <button
            type="button"
            data-testid="membership-activate-btn"
            disabled={busy}
            onClick={() => {
              void (async () => {
                setBusy(true);
                setNote("");
                try {
                  const r = await fetch("/api/membership", { method: "POST" });
                  if (r.ok) {
                    setNote("超级会员已开通（本地测试通道，30天）。");
                    await load();
                  } else {
                    setNote("开通失败，请稍后再试。");
                  }
                } catch {
                  setNote("开通失败，请检查网络。");
                } finally {
                  setBusy(false);
                }
              })();
            }}
            className="mt-3 inline-flex min-h-[44px] items-center rounded-full bg-amber-400 px-5 text-sm font-bold text-neutral-900 shadow-sm active:scale-[0.98]"
          >
            {busy ? "开通中…" : "开通超级会员（测试通道模拟）"}
          </button>
        )}
        {note && <p className="mt-2 text-sm text-[var(--color-duo-wolf)]" role="status">{note}</p>}
      </section>

      <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="vouchers-card">
        <h2 className="flex items-center gap-2 text-base font-bold text-[var(--color-duo-eel)]">
          <Ticket className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /> 🎟️ 我的抵扣券（平台买单，不扣师傅工钱）
        </h2>
        {(data?.vouchers ?? []).length === 0 ? (
          <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="vouchers-empty">
            暂无可用券——结案自动得复购券、邀新成交得解锁券、服务方爽约/无理拒保得安抚券，都会出现在这里。
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {(data?.vouchers ?? []).map((v) => (
              <li key={v.id} className="flex items-center justify-between rounded-2xl bg-[var(--color-duo-polar)] px-4 py-3 text-sm text-[var(--color-duo-eel)]" data-testid={`voucher-row-${v.id}`}>
                <span>{VOUCHER_LABELS[v.voucher_type] ?? v.voucher_type} ¥{v.amount_yuan}</span>
                <span className="text-xs text-[var(--color-duo-hare)]">有效至 {new Date(v.expires_at).toLocaleDateString("zh-CN")}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs leading-5 text-[var(--color-duo-hare)]">
          收银台托管时可选用 1 张券：实付 = 合同额 − 券额，平台单独补贴记账，师傅仍按完整合同额结算。
        </p>
        <Link href="/workspace/wallet" className="mt-2 inline-block text-sm font-medium text-[var(--color-duo-blue-ink)] underline">
          查看钱包与流水 →
        </Link>
      </section>
    </main>
  );
}
