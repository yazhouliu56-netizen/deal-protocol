"use client";

/**
 * 第2-2B刀 防伪电子工牌（大字版，供老人开门交叉比对）：
 * 仅展示公开名片白名单信息（公开展示名/实名核验状态）+ 合同短编号 + 4 位到场核销码；
 * 数据未传时经 pre-visit-confirm 只读口自取（零 PII：无真名全文/身份证/手机号）。
 */
import { useEffect, useState } from "react";
import { BadgeCheck, IdCard } from "lucide-react";

export interface DigitalIdData {
  displayName: string;
  verified: boolean;
  verifiedLabel?: string;
  contractShortCode: string;
  arrivalCode: string | null;
}

export default function DigitalIdBadge({
  contractId,
  digitalId,
}: {
  contractId?: string;
  digitalId?: DigitalIdData | null;
}) {
  const [fetched, setFetched] = useState<DigitalIdData | null>(null);

  useEffect(() => {
    if (digitalId !== undefined || !contractId) return;
    let cancelled = false;
    void fetch(`/api/contracts/${contractId}/pre-visit-confirm`)
      .then((r) => (r.ok ? (r.json() as Promise<{ digitalId?: DigitalIdData | null }>) : null))
      .then((j) => { if (!cancelled && j?.digitalId) setFetched(j.digitalId); })
      .catch(() => { /* 工牌预读失败按无工牌展示，不阻断合同页 */ });
    return () => { cancelled = true; };
  }, [contractId, digitalId]);

  const data = digitalId !== undefined ? digitalId : fetched;
  if (!data) return null;

  return (
    <section className="rounded-2xl border-2 border-[var(--color-duo-blue)] bg-white p-4" data-testid="digital-id-badge">
      <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
        <IdCard className="size-5" aria-hidden="true" /> 防伪电子工牌
      </p>
      <p className="mt-2 text-2xl font-black leading-8 text-[var(--color-duo-eel)]">{data.displayName}</p>
      <p className="mt-1 flex items-center gap-1.5 text-base font-bold">
        <BadgeCheck className="size-5 text-[var(--color-duo-green-ink)]" aria-hidden="true" />
        <span className={data.verified ? "text-[var(--color-duo-green-ink)]" : "text-[var(--color-duo-wolf)]"}>
          {data.verified ? (data.verifiedLabel ?? "实名已核验") : "未完成实名核验"}
        </span>
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-[var(--color-duo-blue-mist)] px-3 py-2">
          <p className="text-xs font-medium text-[var(--color-duo-wolf)]">订单短编号</p>
          <p className="mt-0.5 text-xl font-black tracking-wider text-[var(--color-duo-blue-ink)]">{data.contractShortCode}</p>
        </div>
        <div className="rounded-xl bg-[var(--color-duo-blue-mist)] px-3 py-2">
          <p className="text-xs font-medium text-[var(--color-duo-wolf)]">到场核销码</p>
          <p className="mt-0.5 text-xl font-black tracking-widest text-[var(--color-duo-blue-ink)]" data-testid="digital-id-arrival-code">
            {data.arrivalCode ?? "尚未生成"}
          </p>
        </div>
      </div>
      <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]">
        仅供今日订单核验：开门前请核对姓名与核销码与订单页面是否一致，不一致请勿开门并联系平台。
      </p>
    </section>
  );
}
