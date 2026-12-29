"use client";

/**
 * 第 2 刀家庭代付横幅（独立子组件，ContractWorkspace 零膨胀挂载）：
 * 家庭户主/代付管理员进入长辈合同页时，经 GET /api/contracts/[id]/proxy-pay 资格预读后展示；
 * 非代付资格/本人/已平台暂存恒自隐（return null）。付款真实拦截与审计在 POST /api/payment/create。
 * 金额恒以合同库为准（不接受前端传金额）；成功后回调父页 loadAll 刷新并提示长辈已收到通知。
 */
import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";

/** 与 ContractWorkspace.doPay 同源通道口径：显式通道优先，非生产缺省 mock。 */
export function resolveProxyPayChannel(env: Record<string, string | undefined>): string {
  return env.NEXT_PUBLIC_PAYMENT_CHANNEL || (env.NODE_ENV !== "production" ? "mock" : "");
}

interface ProxyPayEligibility {
  eligible?: boolean;
  reason?: string;
  amount?: number | null;
}

export default function FamilyProxyPayBanner({
  contractId,
  amountLabel,
  isMockPay,
  payConfigMissing,
  onPaid,
}: {
  contractId: string;
  amountLabel: string;
  isMockPay: boolean;
  payConfigMissing: boolean;
  onPaid?: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/contracts/${contractId}/proxy-pay`)
      .then((r) => (r.ok ? (r.json() as Promise<ProxyPayEligibility>) : null))
      .then((j) => { if (!cancelled && j?.eligible) setVisible(true); })
      .catch(() => { /* 预读失败按不可代付自隐，不误导 */ });
    return () => { cancelled = true; };
  }, [contractId]);

  if (!visible) return null;

  const submit = async () => {
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/payment/create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contractId, channel: resolveProxyPayChannel(process.env) }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) { setError(j.message || j.error || "代付失败，请稍后再试。"); return; }
      setDone(true); setConfirming(false); onPaid?.();
    } catch {
      setError("网络异常，代付未完成，请重试。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-3 rounded-2xl border border-[var(--color-duo-blue)] bg-[var(--color-duo-blue-mist)] p-4" data-testid="family-proxy-pay-banner">
      <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
        <ShieldCheck className="size-4" aria-hidden="true" /> 这是家人的订单，你可以替家人完成付款到平台暂存
      </p>
      <p className="mt-1 text-sm leading-6 text-[var(--color-duo-blue-ink)]">
        合同全款 ¥{amountLabel} 将按合同金额进入平台保障暂存（金额以合同为准，不会多扣）；付款后长辈会收到「家人已代付完成」通知。
        {isMockPay && "（当前为本地测试通道，模拟付款到平台暂存不会真实扣款。）"}
        {payConfigMissing && "（正式支付通道尚未配置，请联系平台完成配置后再付款。）"}
      </p>
      {done ? (
        <p className="mt-2 text-sm font-bold text-[var(--color-duo-green-ink)]" data-testid="family-proxy-pay-done">已替家人完成付款到平台暂存，长辈已收到通知。</p>
      ) : confirming ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void submit()} disabled={busy} className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 py-1.5 text-sm font-bold text-neutral-900 disabled:opacity-50" data-testid="family-proxy-pay-confirm">
            {busy ? "付款中…" : `确认替家人付款 ¥${amountLabel}`}
          </button>
          <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 py-1.5 text-sm font-medium text-[var(--color-duo-blue-ink)] disabled:opacity-50">
            再想想
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => setConfirming(true)} className="mt-2 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 py-1.5 text-sm font-bold text-neutral-900" data-testid="family-proxy-pay-btn">
          替家人付款到平台暂存
        </button>
      )}
      {error && <p className="mt-2 text-sm text-red-700" role="alert" data-testid="family-proxy-pay-error">{error}</p>}
    </section>
  );
}
