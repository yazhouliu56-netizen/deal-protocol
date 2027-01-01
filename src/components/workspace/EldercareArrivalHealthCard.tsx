"use client";

/**
 * 第2-1A刀到场健康初态互认卡（只读初态 + 家属安心回执）：
 * - 展示服务方到场互认的真实非侵入指标（意识清醒/行动平稳）与互认时间（terms.eldercareArrivalHealth）；
 * - 买家或同家庭户主/代付人点「我已知晓并安心确认」→ POST arrival-health-ack 幂等落回执；
 * - initialAck 未传时经 family-view 预读最新回执（当事方视角不依赖父级额外拉取）。
 */
import { useEffect, useRef, useState } from "react";
import { HeartHandshake, ShieldCheck } from "lucide-react";

export interface ArrivalHealthSummary {
  confirmed: boolean;
  confirmedAt: string;
  by: string;
  photoUrl?: string | null;
}

export interface ArrivalHealthAck {
  ack_by: string;
  ack_role: string;
  ack_at: string | null;
}

const ACK_ROLE_LABELS: Record<string, string> = {
  customer: "买家本人",
  owner: "家庭户主",
  payer_admin: "代付子女",
};

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return new Date(t).toLocaleString("zh-CN", { hour12: false });
}

export default function EldercareArrivalHealthCard({
  contractId,
  health,
  canAck,
  initialAck,
}: {
  contractId: string;
  health: ArrivalHealthSummary | null;
  canAck: boolean;
  initialAck?: ArrivalHealthAck | null;
}) {
  const [ack, setAck] = useState<ArrivalHealthAck | null>(initialAck ?? null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (initialAck !== undefined || !health) return;
    let cancelled = false;
    void fetch(`/api/contracts/${contractId}/family-view`)
      .then((r) => (r.ok ? (r.json() as Promise<{ view?: { arrivalHealthAck?: ArrivalHealthAck | null } }>) : null))
      .then((j) => { if (!cancelled && j?.view?.arrivalHealthAck) setAck(j.view.arrivalHealthAck); })
      .catch(() => { /* 预读失败按未确认展示，不阻断主链 */ });
    return () => { cancelled = true; };
  }, [contractId, health, initialAck]);

  if (!health) return null;

  const submitAck = async () => {
    if (busyRef.current || ack) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/contracts/${contractId}/arrival-health-ack`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const j = (await res.json().catch(() => ({}))) as { ack?: ArrivalHealthAck; error?: string; message?: string };
      if (!res.ok || !j.ack) {
        setError(j.message || j.error || "确认失败，请稍后再试。");
        return;
      }
      setAck(j.ack);
    } catch {
      setError("网络异常，确认未完成，请重试。");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[var(--color-duo-green)] bg-[var(--color-duo-green-mist)] p-4" data-testid="eldercare-health-card">
      <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-green-ink)]">
        <HeartHandshake className="size-4" aria-hidden="true" /> 到场健康初态已由服务人员当面互认
      </p>
      <ul className="mt-2 space-y-1 text-sm leading-6 text-[var(--color-duo-green-ink)]">
        <li>意识清醒：{health.confirmed ? "已当面确认" : "尚未记录"}</li>
        <li>行动平稳：{health.confirmed ? "已当面确认" : "尚未记录"}</li>
        <li>互认时间：{formatTime(health.confirmedAt)}</li>
      </ul>
      <p className="mt-1 text-xs leading-5 text-[var(--color-duo-green-ink)]">
        以上为非侵入性健康初态观察，不是医疗诊断；如发现异常请及时联系平台与家人。
      </p>
      {ack ? (
        <p className="mt-2 flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-green-ink)]" data-testid="eldercare-health-acked">
          <ShieldCheck className="size-4" aria-hidden="true" />
          已确认安心：由{ACK_ROLE_LABELS[ack.ack_role] ?? "家属"}确认{ack.ack_at ? ` · ${formatTime(ack.ack_at)}` : ""}
        </p>
      ) : canAck ? (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => void submitAck()}
            disabled={busy}
            className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 py-1.5 text-sm font-bold text-neutral-900 disabled:opacity-50"
            data-testid="eldercare-health-ack-btn"
          >
            {busy ? "确认中…" : "我已知晓并安心确认"}
          </button>
          {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
        </div>
      ) : null}
    </section>
  );
}
