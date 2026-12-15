"use client";

/**
 * 批13 拆分：已结算区两小面板（托管电子凭证 + 收藏/复约动作行），自 ContractWorkspace 原位抽出。
 * 收藏切换状态收归本组件；文案、data-testid、请求口径逐字不变。
 */
import { useEffect, useState } from "react";
import { fireDuoConfetti } from "@/lib/duo-confetti";
import { formatYuan } from "@/lib/format";
import { Ban, RefreshCw, Star } from "lucide-react";

export interface EscrowReceiptLike {
  channel: string | null;
  amount: number | null;
  provider_payment_id: string | null;
  created_at: string;
}

/** 《平台资金担保电子凭证》卡（HELD 且有台账时渲染，显隐由父页控制）。 */
export function ContractEscrowReceipt({ receipt }: { receipt: EscrowReceiptLike }) {
  // 批14 克制庆祝：全款托管刚生效（凭证 2 分钟内新鲜）且同会话未庆祝过 → 轻盈彩带一次
  useEffect(() => {
    try {
      const freshMs = Date.now() - Date.parse(receipt.created_at);
      const key = `duo-confetti-escrow-${receipt.provider_payment_id ?? receipt.created_at}`;
      if (Number.isFinite(freshMs) && freshMs >= 0 && freshMs < 120_000 && !sessionStorage.getItem(key)) {
        fireDuoConfetti();
        sessionStorage.setItem(key, "1");
      }
    } catch {
      /* 庆祝失败不打扰主流程 */
    }
  }, [receipt.created_at, receipt.provider_payment_id]);
  return (
    <section className="rounded-3xl border border-[var(--color-duo-green)]/40 bg-[var(--color-duo-green)]/5 p-5 shadow-sm" data-testid="escrow-receipt">
      <h2 className="font-bold text-[var(--color-duo-eel)]">《平台资金担保电子凭证》</h2>
      <div className="mt-2 grid gap-1.5 text-sm leading-6 sm:grid-cols-2">
        <p><span className="font-medium text-[var(--color-duo-wolf)]">托管流水号：</span>{receipt.provider_payment_id ?? "—"}</p>
        <p><span className="font-medium text-[var(--color-duo-wolf)]">实付金额：</span><b className="text-[var(--color-duo-eel)]">{formatYuan(Number(receipt.amount ?? 0))}</b>（与合同全款一致）</p>
        <p><span className="font-medium text-[var(--color-duo-wolf)]">支付渠道：</span>{receipt.channel === "mock" ? "本地测试通道（模拟托管）" : (receipt.channel ?? "—")}</p>
        <p><span className="font-medium text-[var(--color-duo-wolf)]">托管时间：</span>{receipt.created_at ? new Date(receipt.created_at).toLocaleString("zh-CN", { hour12: false }) : "—"}</p>
      </div>
      <p className="mt-1.5 text-[11px] text-[var(--color-duo-hare)]">本凭证由平台支付台账生成，流水号可在「我的钱包 · 消费与退款账单」中核对。</p>
    </section>
  );
}

/** 结算后留存动作行：收藏信赖对方 + 一键复约老熟人（买家复约带上次协议预填）。 */
export function ContractSettledActions(props: {
  contractId: string;
  customerId: string | null | undefined;
  providerId: string | null | undefined;
  isCustomer: boolean;
  /** 批15 拉黑对方（父页二次确认后执行） */
  onBlockOther?: () => void;
  blockedOther?: boolean;
}) {
  const { contractId, customerId, providerId, isCustomer, onBlockOther, blockedOther } = props;
  const [favBusy, setFavBusy] = useState(false);
  const [favDone, setFavDone] = useState(false);

  const toggleContractFav = async () => {
    const otherId = isCustomer ? providerId : customerId;
    if (!otherId || favBusy) return;
    setFavBusy(true);
    try {
      if (favDone) {
        const r = await fetch(`/api/favorites?providerId=${encodeURIComponent(otherId)}`, { method: "DELETE" });
        if (r.ok) setFavDone(false);
      } else {
        const r = await fetch("/api/favorites", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ providerId: otherId, lastContractId: contractId }),
        });
        if (r.ok) setFavDone(true);
      }
    } catch {
      /* 收藏失败保持原状 */
    } finally {
      setFavBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap gap-2" data-testid="settled-retention-actions">
      <button
        type="button"
        data-testid="contract-favorite-btn"
        disabled={favBusy}
        onClick={() => void toggleContractFav()}
        className={`inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-bold shadow-sm disabled:opacity-50 ${favDone ? "bg-amber-400 text-neutral-900" : "bg-white text-[var(--color-duo-blue-ink)]"}`}
      >
        {favDone ? (<span className="inline-flex items-center gap-1"><Star className="size-4" aria-hidden="true" />已收藏 TA</span>) : (<span className="inline-flex items-center gap-1"><Star className="size-4" aria-hidden="true" />收藏 TA</span>)}
      </button>
      {isCustomer && providerId && (
        <button
          type="button"
          data-testid="contract-rebook-btn"
          onClick={() => { window.location.href = `/?rebook=${contractId}`; }}
          className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm"
        >
          <RefreshCw className="mr-1 inline size-4" aria-hidden="true" />再次约 TA（沿用上次协议）
        </button>
      )}
      {onBlockOther && (
        blockedOther ? (
          <span className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-zinc-100 px-4 text-sm font-bold text-zinc-500" data-testid="contract-blocked-state">
            <Ban className="size-4" aria-hidden="true" />已拉黑 · 不再匹配
          </span>
        ) : (
          <button
            type="button"
            data-testid="contract-block-btn"
            onClick={onBlockOther}
            className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-red-300 bg-white px-4 text-sm font-bold text-red-700 shadow-sm active:scale-[0.98]"
          >
            <Ban className="size-4" aria-hidden="true" />拉黑 TA / 不再匹配
          </button>
        )
      )}
    </div>
  );
}
