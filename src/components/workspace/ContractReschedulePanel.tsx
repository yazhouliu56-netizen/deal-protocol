"use client";

/**
 * 批13 拆分：合同页行前友好改期区（发起面板 + 待确认对比卡）。
 * 自 ContractWorkspace 的 IIFE 原位抽出，状态（开窗/时间/原因）收归本组件，
 * 提交与响应仍由父页经回调执行（文案、data-testid、二次确认口径逐字不变）。
 */
import { useEffect, useState } from "react";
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
  /** 批20：返回 true=已消耗豁免卡放行（超 2 次上限或临近时段）；onSubmit 第三参为是否愿意使用豁免卡。 */
  onSubmit: (atLocal: string, reason: string, useWaiverCard?: boolean) => Promise<boolean>;
  /** 批20：本人/同家庭是否有可用豁免卡（控制勾选区展示）。 */
  waiverCardAvailable?: boolean;
  onAgreeRequest: () => void;
  onRejectRequest: () => void;
}) {
  const { rescheduleRequest: rr, rescheduleCount, serviceStage, startsAt, myUserId, busy, onSubmit, onAgreeRequest, onRejectRequest, waiverCardAvailable } = props;
  const [reschedOpen, setReschedOpen] = useState(false);
  const [reschedAt, setReschedAt] = useState("");
  const [reschedReason, setReschedReason] = useState("");
  const [useWaiver, setUseWaiver] = useState(true);
  // 批20：临近时段判定走挂载后计算（渲染期禁直调 Date.now，水合安全）
  const [nearStart, setNearStart] = useState(false);
  useEffect(() => {
    queueMicrotask(() => {
      const ms = startsAt ? Date.parse(startsAt) : Number.NaN;
      setNearStart(Number.isFinite(ms) && ms - Date.now() < 24 * 3600_000);
    });
  }, [startsAt]);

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
  if (stage > 1) return null;
  // 批20：已改满 2 次时，若有可用豁免卡仍可发起（勾选后由服务端消耗 1 张放行）；无卡沿旧口径隐藏。
  const overLimit = count >= 2;
  if (overLimit && !waiverCardAvailable) return null;
  const waiverRelevant = waiverCardAvailable === true && (overLimit || nearStart);
  return (
    <div data-testid="reschedule-entry">
      {!reschedOpen ? (
        <button
          type="button"
          data-testid="reschedule-open-btn"
          onClick={() => setReschedOpen(true)}
          className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-[var(--color-duo-blue-mist)] px-4 text-sm font-bold text-[var(--color-duo-blue-ink)]"
        >
          <CalendarDays className="mr-1 inline size-4" aria-hidden="true" />协商改期（行前友好通道{count > 0 ? ` · 已改期 ${count}/2 次` : ""}{overLimit ? " · 已超常规上限，可用豁免卡" : ""}）
        </button>
      ) : (
        <div className="space-y-2 rounded-xl bg-[var(--color-duo-polar)] p-3" data-testid="reschedule-panel">
          <p className="text-sm font-bold text-[var(--color-duo-eel)]">申请改到新时间（对方同意后免违约金生效）</p>
          {waiverRelevant && (
            <label className="flex min-h-[44px] items-center gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900" data-testid="reschedule-waiver-row">
              <input
                type="checkbox"
                data-testid="reschedule-waiver-checkbox"
                className="size-5 shrink-0 accent-amber-500"
                checked={useWaiver}
                onChange={(e) => setUseWaiver(e.target.checked)}
              />
              使用 1 张改期/违约豁免卡{overLimit ? "（突破常规 2 次上限）" : "（临近约定时间）"}，免除本次违约金
            </label>
          )}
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
                  const ok = await onSubmit(reschedAt, reschedReason, waiverRelevant ? useWaiver : undefined);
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
