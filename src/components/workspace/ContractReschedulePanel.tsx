"use client";

/**
 * 批13 拆分：合同页行前友好改期区（发起面板 + 待确认对比卡）。
 * 自 ContractWorkspace 的 IIFE 原位抽出，状态（开窗/时间/原因）收归本组件，
 * 提交与响应仍由父页经回调执行（文案、data-testid、二次确认口径逐字不变）。
 */
import { useState } from "react";
import { CalendarDays } from "lucide-react";

export interface RescheduleRequestLike {
  requestedBy?: string;
  newStartsAt?: string;
  reason?: string;
  requestedAt?: string;
  status?: string;
}

export default function ContractReschedulePanel(props: {
  rescheduleRequest: RescheduleRequestLike | null | undefined;
  rescheduleCount: number | null | undefined;
  serviceStage: number | null | undefined;
  startsAt: string | null | undefined;
  myUserId: string | null | undefined;
  busy: string;
  onSubmit: (atLocal: string, reason: string) => Promise<boolean>;
  onAgreeRequest: () => void;
  onRejectRequest: () => void;
}) {
  const { rescheduleRequest: rr, rescheduleCount, serviceStage, startsAt, myUserId, busy, onSubmit, onAgreeRequest, onRejectRequest } = props;
  const [reschedOpen, setReschedOpen] = useState(false);
  const [reschedAt, setReschedAt] = useState("");
  const [reschedReason, setReschedReason] = useState("");

  const pending = rr && rr.status === "pending" ? rr : null;
  const stage = serviceStage ?? 0;
  const count = rescheduleCount ?? 0;
  const mine = pending && myUserId && pending.requestedBy === myUserId;

  if (pending) {
    return (
      <div className="rounded-xl bg-[var(--color-duo-blue-mist)] px-4 py-3 text-sm leading-6 text-[var(--color-duo-blue-ink)]" data-testid="reschedule-pending-card">
        <p className="flex items-center gap-1.5 font-bold"><CalendarDays className="size-4" aria-hidden="true" />改期申请待确认</p>
        <p className="mt-1">
          原约定时间：<b>{startsAt ? new Date(startsAt).toLocaleString("zh-CN", { hour12: false }) : "未约定"}</b>
          {" → "}
          申请改为：<b>{pending.newStartsAt ? new Date(pending.newStartsAt).toLocaleString("zh-CN", { hour12: false }) : "—"}</b>
        </p>
        {pending.reason && <p className="mt-0.5">原因：{pending.reason}</p>}
        {mine ? (
          <p className="mt-1 text-xs">已发送给对方，等待确认；对方同意后将免违约金同步更新。</p>
        ) : (
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="reschedule-agree-btn"
              disabled={!!busy}
              onClick={onAgreeRequest}
              className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-50"
            >
              同意改期
            </button>
            <button
              type="button"
              data-testid="reschedule-reject-btn"
              disabled={!!busy}
              onClick={onRejectRequest}
              className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-eel)] disabled:opacity-50"
            >
              保持原时间
            </button>
          </div>
        )}
      </div>
    );
  }
  if (stage > 1 || count >= 2) return null;
  return (
    <div data-testid="reschedule-entry">
      {!reschedOpen ? (
        <button
          type="button"
          data-testid="reschedule-open-btn"
          onClick={() => setReschedOpen(true)}
          className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-[var(--color-duo-blue-mist)] px-4 text-sm font-bold text-[var(--color-duo-blue-ink)]"
        >
          <CalendarDays className="mr-1 inline size-4" aria-hidden="true" />协商改期（行前友好通道{count > 0 ? ` · 已改期 ${count}/2 次` : ""}）
        </button>
      ) : (
        <div className="space-y-2 rounded-xl bg-[var(--color-duo-polar)] p-3" data-testid="reschedule-panel">
          <p className="text-sm font-bold text-[var(--color-duo-eel)]">申请改到新时间（对方同意后免违约金生效）</p>
          <input
            type="datetime-local"
            aria-label="新约定时间"
            data-testid="reschedule-at-input"
            value={reschedAt}
            onChange={(e) => setReschedAt(e.target.value)}
            className="min-h-[44px] w-full max-w-sm rounded-xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
          />
          <input
            aria-label="改期原因"
            data-testid="reschedule-reason-input"
            value={reschedReason}
            onChange={(e) => setReschedReason(e.target.value)}
            placeholder="改期原因（如：航班延误，上午到不了）"
            className="min-h-[44px] w-full rounded-xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="reschedule-submit-btn"
              disabled={busy === "reschedule"}
              onClick={() => {
                void (async () => {
                  const ok = await onSubmit(reschedAt, reschedReason);
                  if (ok) {
                    setReschedOpen(false);
                    setReschedReason("");
                  }
                })();
              }}
              className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-50"
            >
              {busy === "reschedule" ? "提交中…" : "发送改期申请"}
            </button>
            <button type="button" onClick={() => setReschedOpen(false)} className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-wolf)]">
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
