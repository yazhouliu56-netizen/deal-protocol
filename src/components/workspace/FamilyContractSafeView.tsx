"use client";

/**
 * 第2-1A刀家属安心视图（同家庭户主/代付子女专用干净页）：
 * 数据恒来自 GET /api/contracts/[id]/family-view 白名单读口——无私密聊天、无精确门牌、无对方联系方式。
 * 仅展示进度、资金暂存状态、健康初态互认卡、待确认/待付款增项（直连既有响应与代付支付路由）与代取消。
 */
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import EldercareArrivalHealthCard, { type ArrivalHealthAck } from "./EldercareArrivalHealthCard";
import SafetyBriefingCard, { type SafetyBriefingData } from "./SafetyBriefingCard";
import PreVisitConfirmCard from "./PreVisitConfirmCard";
import DigitalIdBadge, { type DigitalIdData } from "./DigitalIdBadge";
import { resolveProxyPayChannel } from "./FamilyProxyPayBanner";

export interface FamilyAddendumSummary {
  id: string;
  totalExtraYuan: number;
  status: string;
  createdAt: string | null;
}

export interface FamilyViewData {
  contract: {
    id: string;
    amount: number | null;
    fundStatus: string | null;
    negotiationStatus: string | null;
    pausedAt: string | null;
    serviceStage: number | null;
    demandId: string | null;
  };
  demand: { id: string | null; status: string | null };
  eldercareArrivalHealth: { confirmed: boolean; confirmedAt: string | null; by: string | null } | null;
  arrivalHealthAck: ArrivalHealthAck | null;
  safetyBriefing?: SafetyBriefingData | null;
  /** 第2-2B刀：行前确认时间与防伪工牌摘要（白名单零 PII）。 */
  preVisitConfirmedAt?: string | null;
  digitalIdSummary?: DigitalIdData | null;
  addendums: { pending: FamilyAddendumSummary[]; acceptedUnpaid: FamilyAddendumSummary[] };
  canCancel: boolean;
  canRespondAddendum: boolean;
  viewerRole: string;
}

const STATUS_STEPS = [
  { key: "ASSIGNED", label: "已接单" },
  { key: "DEPARTED", label: "已出发" },
  { key: "ARRIVED", label: "已到达" },
  { key: "STARTED", label: "服务中" },
  { key: "COMPLETED", label: "已完成" },
];

function fundLabel(fund: string | null): string {
  switch ((fund ?? "").toUpperCase()) {
    case "HELD": return "款项已进入平台保障暂存，服务完成验收后才放款";
    case "PENDING_HELD":
    case "PENDING": return "等待付款到平台暂存";
    case "SETTLED": return "已结算完结";
    case "CANCELLED": return "已取消";
    default: return "状态同步中，请稍后刷新查看";
  }
}

export default function FamilyContractSafeView({ contractId, view }: { contractId: string; view: FamilyViewData }) {
  const [pending, setPending] = useState(view.addendums.pending);
  const [accepted, setAccepted] = useState(view.addendums.acceptedUnpaid);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [cancelStage, setCancelStage] = useState<"idle" | "confirm" | "done">("idle");

  const stepIdx = STATUS_STEPS.findIndex((s) => s.key === view.demand.status);
  const progressPct = view.demand.status === "CANCELLED" ? 100 : stepIdx >= 0 ? Math.round(((stepIdx + 1) / STATUS_STEPS.length) * 100) : 8;

  const callApi = async (url: string, body: Record<string, unknown>): Promise<boolean> => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!res.ok) {
      setNotice(j.message || j.error || "操作未完成，请稍后再试。");
      return false;
    }
    return true;
  };

  const respondAddendum = async (id: string, action: "accept" | "reject") => {
    if (busyId) return;
    setBusyId(id); setNotice("");
    try {
      if (await callApi(`/api/contracts/${contractId}/addendums/${id}/respond`, { action })) {
        setPending((prev) => prev.filter((a) => a.id !== id));
        setNotice(action === "accept" ? "已确认这笔补充费用，请按下方提示完成付款。" : "已拒绝这笔补充费用，服务方将收到通知。");
      }
    } catch {
      setNotice("网络异常，操作未完成，请重试。");
    } finally {
      setBusyId(null);
    }
  };

  const payAddendum = async (id: string) => {
    if (busyId) return;
    setBusyId(id); setNotice("");
    try {
      const ok = await callApi("/api/payment/create", {
        contractId,
        addendumId: id,
        channel: resolveProxyPayChannel(process.env),
      });
      if (ok) {
        setAccepted((prev) => prev.filter((a) => a.id !== id));
        setNotice("补充费用已付款到平台暂存，服务方将继续履约。");
      }
    } catch {
      setNotice("网络异常，付款未完成，请重试。");
    } finally {
      setBusyId(null);
    }
  };

  const confirmCancel = async () => {
    if (!view.demand.id || busyId) return;
    setBusyId("cancel"); setNotice("");
    try {
      if (await callApi(`/api/demands/${view.demand.id}/cancel`, {})) {
        setCancelStage("done");
      }
    } catch {
      setNotice("网络异常，取消未完成，请重试。");
    } finally {
      setBusyId(null);
    }
  };

  const health = view.eldercareArrivalHealth
    ? { confirmed: view.eldercareArrivalHealth.confirmed, confirmedAt: view.eldercareArrivalHealth.confirmedAt ?? "", by: view.eldercareArrivalHealth.by ?? "" }
    : null;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4" data-testid="family-safe-view">
      <section className="rounded-2xl border border-[var(--color-duo-blue)] bg-white p-4">
        <p className="flex items-center gap-1.5 text-base font-bold">
          <ShieldCheck className="size-5" aria-hidden="true" /> 家属安心视图
        </p>
        <p className="mt-1 text-sm leading-6 text-neutral-600" data-testid="family-safe-privacy-note">
          基于隐私保护，家属视图不展示私密聊天与精确门牌；这里只同步订单进度、资金状态与安全互认信息。
        </p>
        {view.contract.pausedAt && (
          <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800" data-testid="family-safe-paused">
            该订单履约已暂停，平台正在跟进处理，最新进展会同步通知家属。
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm font-bold">订单进度</p>
          <p className="text-sm text-neutral-600">
            合同金额 ¥{view.contract.amount ?? 0} · {fundLabel(view.contract.fundStatus)}
          </p>
        </div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-[var(--color-duo-swan)]" role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full bg-[var(--color-duo-blue)] transition-all" style={{ width: `${progressPct}%` }} />
        </div>
        <ol className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-neutral-600">
          {STATUS_STEPS.map((s, i) => (
            <li key={s.key} className={i <= stepIdx ? "font-bold text-[var(--color-duo-blue-ink)]" : ""}>{s.label}</li>
          ))}
        </ol>
        {view.demand.status === "CANCELLED" && <p className="mt-2 text-sm text-neutral-600">该订单已取消，退款将按原支付路径退回。</p>}
      </section>

      <EldercareArrivalHealthCard contractId={contractId} health={health} canAck initialAck={view.arrivalHealthAck} />

      {/* 第2-1B刀：服务方《今日安心简报》（脱敏文本+隐患提示，不含私密照片） */}
      <SafetyBriefingCard briefing={view.safetyBriefing ?? null} />

      {/* 第2-2B刀：行前确认回执与防伪工牌摘要（家属只读） */}
      <PreVisitConfirmCard contractId={contractId} isProvider={false} initialConfirmedAt={view.preVisitConfirmedAt ?? null} />
      <DigitalIdBadge digitalId={view.digitalIdSummary ?? null} />

      <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4">
        <p className="text-sm font-bold">补充费用</p>
        {pending.length === 0 && accepted.length === 0 && (
          <p className="mt-1 text-sm text-neutral-600">目前没有待确认或待付款的补充费用。</p>
        )}
        {pending.map((a) => (
          <div key={a.id} className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--color-duo-blue-mist)] px-3 py-2">
            <p className="text-sm">服务方申请补充费用 ¥{a.totalExtraYuan}，等待确认</p>
            {view.canRespondAddendum && (
              <span className="flex gap-2">
                <button type="button" disabled={busyId === a.id} onClick={() => void respondAddendum(a.id, "accept")} className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 py-1.5 text-sm font-bold text-neutral-900 disabled:opacity-50" data-testid={`family-addendum-accept-${a.id}`}>
                  同意
                </button>
                <button type="button" disabled={busyId === a.id} onClick={() => void respondAddendum(a.id, "reject")} className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 py-1.5 text-sm font-medium disabled:opacity-50" data-testid={`family-addendum-reject-${a.id}`}>
                  拒绝
                </button>
              </span>
            )}
          </div>
        ))}
        {accepted.map((a) => (
          <div key={a.id} className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--color-duo-blue-mist)] px-3 py-2">
            <p className="text-sm">已确认补充费用 ¥{a.totalExtraYuan}，等待付款到平台暂存</p>
            {view.canRespondAddendum && (
              <button type="button" disabled={busyId === a.id} onClick={() => void payAddendum(a.id)} className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 py-1.5 text-sm font-bold text-neutral-900 disabled:opacity-50" data-testid={`family-addendum-pay-${a.id}`}>
                代付这笔费用
              </button>
            )}
          </div>
        ))}
      </section>

      {view.canCancel && view.demand.id && (
        <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4">
          <p className="text-sm font-bold">取消订单</p>
          {cancelStage === "done" ? (
            <p className="mt-1 text-sm text-neutral-700" data-testid="family-cancel-done">已取消，退款与补偿将按平台原规则处理，进展会同步通知。</p>
          ) : cancelStage === "confirm" ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" disabled={busyId === "cancel"} onClick={() => void confirmCancel()} className="inline-flex min-h-[44px] items-center rounded-full bg-red-600 px-4 py-1.5 text-sm font-bold text-white disabled:opacity-50" data-testid="family-cancel-confirm">
                确认取消订单
              </button>
              <button type="button" onClick={() => setCancelStage("idle")} className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 py-1.5 text-sm font-medium">
                再想想（不取消）
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setCancelStage("confirm")} className="mt-2 inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 py-1.5 text-sm font-medium text-red-700" data-testid="family-cancel-btn">
              代家人取消订单
            </button>
          )}
        </section>
      )}

      {notice && <p className="rounded-xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-sm" role="status" data-testid="family-safe-notice">{notice}</p>}
    </div>
  );
}
