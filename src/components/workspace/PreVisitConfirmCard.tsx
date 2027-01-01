"use client";

/**
 * 第2-2B刀 行前确认与破冰边界卡（大字版）：
 * 展示预约时段、居家禁忌与破冰边界红线；服务方一键确认「已核对红线」（防连点，幂等落痕），
 * 确认后切已确认回执；买家/家属只读展示确认状态。仅留痕展示，绝不硬拦出发（DEPARTED 不依赖本卡）。
 * data 未传且 initialConfirmedAt 未传时经 pre-visit-confirm 只读口自取。
 */
import { useEffect, useRef, useState } from "react";
import { CalendarClock, ShieldCheck } from "lucide-react";

export interface PreVisitData {
  preVisitConfirm: { confirmedAt: string | null; ackBoundaries: boolean } | null;
  appointment: { startAt: string | null; endAt: string | null } | null;
  tabooSummary: string | null;
}

const BOUNDARY_LINES = [
  "不垫资：不替买家垫付购物、医药或其他费用，费用走平台线上确认。",
  "服务限定：不含洗浴扶抱类服务，不私自触碰药物，提醒吃药可以、喂药不行。",
  "跌倒先打 120：发现长辈跌倒或身体不适，先拨打 120 并立即联系家属，不擅自搬动。",
];

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return new Date(t).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function PreVisitConfirmCard({
  contractId,
  isProvider,
  data,
  initialConfirmedAt,
}: {
  contractId: string;
  isProvider: boolean;
  data?: PreVisitData | null;
  initialConfirmedAt?: string | null;
}) {
  const [fetched, setFetched] = useState<PreVisitData | null>(null);
  const [confirmedAt, setConfirmedAt] = useState<string | null>(
    data?.preVisitConfirm?.confirmedAt ?? initialConfirmedAt ?? null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const busyRef = useRef(false);

  useEffect(() => {
    if (data !== undefined || initialConfirmedAt !== undefined) return;
    let cancelled = false;
    void fetch(`/api/contracts/${contractId}/pre-visit-confirm`)
      .then((r) => (r.ok ? (r.json() as Promise<{ preVisitConfirm?: PreVisitData["preVisitConfirm"]; appointment?: PreVisitData["appointment"]; tabooSummary?: string | null }>) : null))
      .then((j) => {
        if (cancelled || !j) return;
        setFetched({
          preVisitConfirm: j.preVisitConfirm ?? null,
          appointment: j.appointment ?? null,
          tabooSummary: j.tabooSummary ?? null,
        });
        if (j.preVisitConfirm?.confirmedAt) setConfirmedAt(j.preVisitConfirm.confirmedAt);
      })
      .catch(() => { /* 预读失败按未确认展示，不阻断履约主链 */ });
    return () => { cancelled = true; };
  }, [contractId, data, initialConfirmedAt]);

  const view: PreVisitData | null = data !== undefined ? data : fetched;
  const appointment = view?.appointment ?? null;
  const tabooSummary = view?.tabooSummary ?? null;

  const submit = async () => {
    if (busyRef.current || confirmedAt) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/contracts/${contractId}/pre-visit-confirm`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const j = (await res.json().catch(() => ({}))) as {
        preVisitConfirm?: { confirmedAt: string | null }; error?: string; message?: string;
      };
      if (!res.ok || !j.preVisitConfirm) {
        setError(j.message || j.error || "确认失败，请稍后再试。");
        return;
      }
      setConfirmedAt(j.preVisitConfirm.confirmedAt ?? new Date().toISOString());
    } catch {
      setError("网络异常，确认未完成，请重试。");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4" data-testid="previsit-confirm-card">
      <p className="flex items-center gap-1.5 text-base font-bold text-[var(--color-duo-eel)]">
        <CalendarClock className="size-5" aria-hidden="true" /> 行前确认与破冰边界
      </p>
      {appointment?.startAt && (
        <p className="mt-2 text-base leading-7 text-[var(--color-duo-eel)]" data-testid="previsit-appointment">
          预约时段：{formatTime(appointment.startAt)}{appointment.endAt ? ` ～ ${formatTime(appointment.endAt)}` : ""}
        </p>
      )}
      <ul className="mt-2 space-y-1.5 text-sm leading-6 text-[var(--color-duo-wolf)]">
        {BOUNDARY_LINES.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {tabooSummary && (
        <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm leading-6 text-amber-900" data-testid="previsit-taboo">
          居家禁忌提醒：{tabooSummary}
        </p>
      )}
      {confirmedAt ? (
        <p className="mt-3 flex items-center gap-1.5 text-base font-bold text-[var(--color-duo-green-ink)]" data-testid="previsit-confirmed">
          <ShieldCheck className="size-5" aria-hidden="true" /> 已确认按时赴约并核对红线 · {formatTime(confirmedAt)}
        </p>
      ) : isProvider ? (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 py-1.5 text-base font-bold text-neutral-900 disabled:opacity-50"
            data-testid="previsit-confirm-btn"
          >
            {busy ? "确认中…" : "我已确认按时赴约并核对红线"}
          </button>
          {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
        </div>
      ) : (
        <p className="mt-3 text-sm text-[var(--color-duo-wolf)]" data-testid="previsit-pending">尚未完成行前确认，服务者出发前将完成核对。</p>
      )}
    </section>
  );
}
