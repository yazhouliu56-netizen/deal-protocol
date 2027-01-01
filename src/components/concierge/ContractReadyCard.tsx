"use client";

/**
 * 待托管合同卡（第 2 切片）：合同已建（PENDING_HELD）时推入主线，
 * 三段步骤条（服务者已锁定 → 待托管付款 → 履约保障中）+ 金额/截止 + 直达合同页付款。
 * 付款本身仍走合同页既有托管链，本卡不直接收款。
 */
import Link from "next/link";
import { ArrowRight, Check, CircleDollarSign, FileSignature } from "lucide-react";
import type { ContractReadyPayload } from "@/lib/concierge/types";

const STEPS = ["服务者已锁定", "待托管付款", "履约保障中"] as const;

function formatDeadline(iso: string | null | undefined): string {
  if (!iso) return "请在合同页确认付款截止时间";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `请在 ${d.toLocaleString()} 前完成托管付款`;
}

export default function ContractReadyCard({ payload }: { payload: ContractReadyPayload }) {
  return (
    <section
      data-testid="concierge-contract-card"
      className="w-full max-w-[560px] rounded-3xl border-2 border-[var(--color-duo-green)] bg-white p-3 shadow-sm sm:ml-11"
      aria-label="待托管付款合同卡"
    >
      <p className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
        <FileSignature className="size-5 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
        合同已生成，就差托管付款
      </p>
      <ol className="mt-2.5 flex items-center gap-1" aria-label="合同进度步骤">
        {STEPS.map((label, idx) => {
          const done = idx === 0;
          const active = idx === 1;
          return (
            <li key={label} className="flex min-w-0 flex-1 items-center gap-1">
              <span
                aria-hidden="true"
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-black ${
                  done
                    ? "bg-[var(--color-duo-green)] text-[var(--color-duo-eel)]"
                    : active
                      ? "bg-[var(--color-duo-yellow)] text-[var(--color-duo-eel)]"
                      : "bg-[var(--color-duo-swan)] text-[var(--color-duo-wolf)]"
                }`}
              >
                {done ? <Check className="size-3.5" aria-hidden="true" /> : idx + 1}
              </span>
              <span className={`truncate text-xs ${active ? "font-black text-[var(--color-duo-eel)]" : "font-bold text-[var(--color-duo-wolf)]"}`}>
                {label}
              </span>
              {idx < STEPS.length - 1 && <span aria-hidden="true" className="h-0.5 min-w-2 flex-1 rounded-full bg-[var(--color-duo-swan)]" />}
            </li>
          );
        })}
      </ol>

      <dl className="mt-2.5 space-y-1.5 text-sm">
        <div className="flex gap-2">
          <dt className="w-20 shrink-0 font-bold text-[var(--color-duo-wolf)]">委托事项</dt>
          <dd className="min-w-0 flex-1 font-bold text-[var(--color-duo-eel)]">{payload.demandTitle}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-20 shrink-0 font-bold text-[var(--color-duo-wolf)]">服务者</dt>
          <dd className="min-w-0 flex-1 text-[var(--color-duo-eel)]">{payload.counterpartyName}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-20 shrink-0 font-bold text-[var(--color-duo-wolf)]">合同金额</dt>
          <dd className="flex min-w-0 flex-1 items-center gap-1 font-bold text-[var(--color-duo-eel)]">
            <CircleDollarSign className="size-4 text-[var(--color-duo-green-dark)]" aria-hidden="true" />¥{payload.amountYuan}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-20 shrink-0 font-bold text-[var(--color-duo-wolf)]">付款提示</dt>
          <dd className="min-w-0 flex-1 text-[var(--color-duo-orange-ink)]">{formatDeadline(payload.paymentDeadline)}</dd>
        </div>
      </dl>

      <Link
        href={`/workspace/contracts/${payload.contractId}`}
        data-testid="concierge-contract-pay-link"
        className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-black text-[var(--color-duo-eel)]"
      >
        打开合同并托管付款
        <ArrowRight className="size-4" aria-hidden="true" />
      </Link>
    </section>
  );
}
