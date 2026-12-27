"use client";

/**
 * 批20 家庭安心护航会员页（双身份通用）：一人开通全家继承（≤5 人）、固定熟人锁档、
 * 双倍保障与质保 +30 天、4 张改期/违约豁免卡、比例免服务费券与已省统计。
 * 开通走本地测试通道模拟（mock 记账不真实收款）。
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CalendarClock, Crown, Gem, House, ShieldCheck, Star, Ticket } from "lucide-react";
import { useSession } from "@/components/SessionProvider";

interface VoucherView {
  id: string;
  voucher_type: string;
  amount_yuan: number | null;
  discount_pct?: number | null;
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
  service_fee_waiver: "比例免服务费券",
  reschedule_waiver: "改期/违约豁免卡",
};

function voucherText(v: VoucherView): string {
  if (v.voucher_type === "service_fee_waiver") {
    return `比例免服务费券 · 结算时免 ${v.discount_pct ?? 0}% 平台服务费（月底过期）`;
  }
  if (v.voucher_type === "reschedule_waiver") {
    return "突发改期/违约豁免卡 · 超 2 次改期或取消违约金时免除（12 个月有效）";
  }
  return `${VOUCHER_LABELS[v.voucher_type] ?? v.voucher_type} ¥${v.amount_yuan ?? 0}`;
}

export default function MembershipPage() {
  const { user, loading } = useSession();
  const [data, setData] = useState<MembershipBody | null>(null);
  const [householdName, setHouseholdName] = useState<string | null>(null);
  const [householdId, setHouseholdId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/membership", { cache: "no-store" });
      if (r.ok) setData((await r.json()) as MembershipBody);
    } catch {
      /* 加载失败保持空态 */
    }
    try {
      const r = await fetch("/api/household", { cache: "no-store" });
      if (r.ok) {
        const j = (await r.json().catch(() => null)) as {
          households?: Array<{ group: { id: string; name?: string | null } }>;
        } | null;
        const first = j?.households?.[0];
        if (first) {
          setHouseholdId(first.group.id);
          setHouseholdName(first.group.name?.trim() || "我的家庭");
        }
      }
    } catch {
      /* 无家庭时仅个人开通 */
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    queueMicrotask(() => {
      void load();
    });
  }, [user, load]);

  const activate = async (family: boolean) => {
    setBusy(true);
    setNote("");
    try {
      const r = family && householdId
        ? await fetch("/api/household/membership", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ accountGroupId: householdId }),
          })
        : await fetch("/api/membership", { method: "POST" });
      if (r.ok) {
        const j = (await r.json().catch(() => null)) as { rescheduleCardsGranted?: number } | null;
        setNote(
          family
            ? `家庭护航会员已开通，全家同步生效；本次发放豁免卡 ${j?.rescheduleCardsGranted ?? 4} 张。`
            : `超级会员已开通（30天有效），礼包豁免卡 ${j?.rescheduleCardsGranted ?? 0} 张已入账。`,
        );
        await load();
      } else {
        setNote("开通失败，请稍后再试。");
      }
    } catch {
      setNote("开通失败，请检查网络。");
    } finally {
      setBusy(false);
    }
  };

  if (loading) return null;
  if (!user) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10">
        <p className="rounded-2xl bg-white p-5 text-base text-[var(--color-duo-eel)] shadow-sm">请先登录后查看安心护航会员。</p>
      </div>
    );
  }

  const m = data?.membership ?? null;
  const feeWaivers = (data?.vouchers ?? []).filter((v) => v.voucher_type === "service_fee_waiver");
  const waiverCards = (data?.vouchers ?? []).filter((v) => v.voucher_type === "reschedule_waiver");

  return (
    <div className="mx-auto max-w-2xl space-y-4 px-4 py-8" data-testid="membership-page">
      <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="membership-card">
        <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--color-duo-eel)]">
          <Crown className="size-6 text-amber-500" aria-hidden="true" /> <Gem className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /> 安心护航会员（双身份通用）
        </h1>
        <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]">
          买方：每周免费发单 10 次 · 搭子免费 8 次/周 · Live 每日 20 次；卖方：抽佣减免 −2.5%（月封顶 ¥150）。
          额度均有硬上限、绝不无限；命中互刷风控将自动熔断跳过减免与券补贴。
        </p>

        <div className="mt-3 rounded-2xl bg-[var(--color-duo-blue-mist)] px-4 py-3 text-sm leading-6 text-[var(--color-duo-blue-ink)]" data-testid="membership-family-perks">
          <p className="flex items-center gap-1.5 font-bold"><House className="size-4" aria-hidden="true" />一人开通、全家继承</p>
          <p className="mt-1">
            任一家庭成员开通后，最多 5 位家人自动继承双身份特权（买方高配额 + 卖方抽佣减免），无需重复购买。
          </p>
          <p className="mt-1 flex items-center gap-1.5">
            <Star className="size-4 shrink-0 text-amber-500" aria-hidden="true" />
            严选固定熟人优先锁档：家庭发单可优先选择固定师傅并预留档期。
          </p>
          <p className="mt-1 flex items-center gap-1.5">
            <ShieldCheck className="size-4 shrink-0 text-[var(--color-duo-green-ink)]" aria-hidden="true" />
            双倍意外与财产保障升级 · 质保期免费延长 +30 天（以家庭名义发单的合同自动快照）。
          </p>
          <p className="mt-1 flex items-center gap-1.5">
            <CalendarClock className="size-4 shrink-0 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
            开通即发 4 张突发免费改期/违约豁免卡（12 个月有效）：行前改期超常规 2 次、临近时段改期、取消违约金均可豁免。
          </p>
        </div>

        {m?.active ? (
          <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm font-bold text-amber-900" data-testid="membership-active-note">
            会员生效中 · 到期 {m.expiresAt ? new Date(m.expiresAt).toLocaleDateString("zh-CN") : "—"} · 本月已省 ¥{m.monthlyCommissionSavedYuan}（抽佣减免累计）
            {feeWaivers.length > 0 && ` · 可用免服务费券 ${feeWaivers.length} 张（最高 ${Math.max(...feeWaivers.map((v) => v.discount_pct ?? 0))}%）`}
            {waiverCards.length > 0 && ` · 可用豁免卡 ${waiverCards.length} 张`}
          </p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="membership-activate-btn"
              disabled={busy}
              onClick={() => void activate(false)}
              className="inline-flex min-h-[44px] items-center rounded-full bg-amber-400 px-5 text-sm font-bold text-neutral-900 shadow-sm active:scale-[0.98]"
            >
              {busy ? "开通中…" : "开通超级会员"}
            </button>
            {householdId && (
              <button
                type="button"
                data-testid="membership-family-activate-btn"
                disabled={busy}
                onClick={() => void activate(true)}
                className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue)] px-5 text-sm font-bold text-white shadow-sm active:scale-[0.98]"
              >
                为「{householdName}」开通家庭护航（全家继承）
              </button>
            )}
          </div>
        )}
        {note && <p className="mt-2 text-sm text-[var(--color-duo-wolf)]" role="status">{note}</p>}
        <p className="mt-2 text-xs leading-5 text-[var(--color-duo-hare)]" data-testid="membership-saved-note">
          年度已省以钱包流水为准：本月抽佣减免 ¥{m?.monthlyCommissionSavedYuan ?? 0}；比例免服务费券在结算时自动抵扣（开通当月 100%、其后每月 50%，月底过期不累加）。
        </p>
      </section>

      <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="vouchers-card">
        <h2 className="flex items-center gap-2 text-base font-bold text-[var(--color-duo-eel)]">
          <Ticket className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /> 🎟️ 我的抵扣券与豁免卡（平台买单，不扣师傅工钱）
        </h2>
        {(data?.vouchers ?? []).length === 0 ? (
          <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="vouchers-empty">
            暂无可用券——开通会员得豁免卡与当月免服务费券；结案自动得复购券、邀新成交得解锁券、服务方爽约/无理拒保得安抚券，都会出现在这里。
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {(data?.vouchers ?? []).map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--color-duo-polar)] px-4 py-3 text-sm text-[var(--color-duo-eel)]" data-testid={`voucher-row-${v.id}`}>
                <span className="min-w-0">{voucherText(v)}</span>
                <span className="shrink-0 text-xs text-[var(--color-duo-hare)]">有效至 {new Date(v.expires_at).toLocaleDateString("zh-CN")}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs leading-5 text-[var(--color-duo-hare)]">
          比例免服务费券结算时自动抵扣平台服务费（绝不扣师傅工钱）；豁免卡在超限改期/临近改期与取消违约金时由系统自动消耗免除。
        </p>
        <Link href="/workspace/wallet" className="mt-2 inline-block text-sm font-medium text-[var(--color-duo-blue-ink)] underline">
          查看钱包与流水 →
        </Link>
      </section>
    </div>
  );
}
