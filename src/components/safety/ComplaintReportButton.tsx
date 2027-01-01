"use client";

/**
 * 第3A刀投诉举报按钮+轻量弹窗（独立子组件，守宿主棘轮行数）：
 * 提交走 POST /api/complaints；严重类别选 harassment_safety/solicitation_loan 时提示先封规则。
 * 目标用户缺席零渲染，不破坏宿主既有按钮与 data-testid。
 */
import { useState } from "react";
import { Flag } from "lucide-react";

const CATEGORIES: Array<{ value: string; label: string; high?: boolean }> = [
  { value: "harassment_safety", label: "骚扰与人身安全", high: true },
  { value: "solicitation_loan", label: "诱导借贷/诈骗", high: true },
  { value: "property_damage", label: "财物损坏与侵占" },
  { value: "off_platform_fee", label: "诱导站外收费" },
  { value: "service_breach", label: "未按约履约" },
  { value: "other", label: "其他" },
];

export default function ComplaintReportButton({
  targetUserId,
  contractId,
  demandId,
  protocolId,
  testId = "complaint-report-btn",
}: {
  targetUserId?: string | null;
  contractId?: string | null;
  demandId?: string | null;
  protocolId?: string | null;
  /** 同页多挂载时由宿主覆写以避免 testid 重复（缺省 complaint-report-btn）。 */
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState("other");
  const [reason, setReason] = useState("");
  const [evidenceText, setEvidenceText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  if (!targetUserId) return null;
  const isHigh = CATEGORIES.find((c) => c.value === category)?.high === true;

  const close = () => {
    if (busy) return;
    setOpen(false);
    setError("");
    setSuccess("");
  };

  const submit = async () => {
    const text = reason.trim();
    if (busy) return;
    if (text.length < 4) {
      setError("请填写至少 4 字的事实说明，便于平台核查。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/complaints", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetUserId,
          category,
          reason: text,
          evidenceText: evidenceText.trim() || undefined,
          contractId: contractId || undefined,
          demandId: demandId || undefined,
          protocolId: protocolId || undefined,
        }),
      });
      const j = (await r.json().catch(() => null)) as {
        error?: string;
        reason?: string;
        autoFrozen?: boolean;
      } | null;
      if (!r.ok) {
        setError(j?.error ?? j?.reason ?? "投诉提交失败，请稍后重试。");
        return;
      }
      setSuccess(
        j?.autoFrozen
          ? "投诉已提交。系统已暂停对方接单并隔离双方，等待平台核查，处理结果会通知您。"
          : "投诉已提交，平台将核查处理，处理结果会通知您。",
      );
      setReason("");
      setEvidenceText("");
    } catch {
      setError("投诉提交失败，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        data-testid={testId}
        onClick={() => {
          setOpen(true);
          setError("");
          setSuccess("");
        }}
        className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm active:scale-[0.98]"
      >
        <Flag className="size-4" aria-hidden="true" />
        投诉举报
      </button>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="投诉举报"
          data-testid="complaint-dialog"
        >
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-xl">
            <h3 className="text-base font-bold text-[var(--color-duo-eel)]">投诉举报</h3>
            <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
              请如实填写事实说明，平台会结合订单与证据核查。请勿填写身份证、银行卡等敏感号码原文。
            </p>
            <label className="mt-3 block text-sm font-bold text-[var(--color-duo-eel)]" htmlFor="complaint-category">
              举报类别
            </label>
            <select
              id="complaint-category"
              data-testid="complaint-category-select"
              value={category}
              disabled={busy}
              onChange={(e) => setCategory(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-base outline-none focus:border-[var(--color-duo-blue)] disabled:opacity-50"
            >
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            {isHigh && (
              <p
                className="mt-2 rounded-2xl bg-red-50 px-3 py-2 text-xs leading-5 text-red-700"
                data-testid="complaint-high-warning"
                role="status"
              >
                经核实存在交易/同家庭关系的严重安全投诉提交后，系统将立即暂停对方接单并隔离双方等待核查。
              </p>
            )}
            <label className="mt-3 block text-sm font-bold text-[var(--color-duo-eel)]" htmlFor="complaint-reason">
              事实说明（至少 4 字）
            </label>
            <textarea
              id="complaint-reason"
              data-testid="complaint-reason-input"
              value={reason}
              disabled={busy}
              onChange={(e) => setReason(e.target.value)}
              rows={4}
              maxLength={1000}
              placeholder="请写清时间、经过与影响，例如：服务中多次言语骚扰并纠缠，拒绝停止。"
              className="mt-1 w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base outline-none focus:border-[var(--color-duo-blue)] disabled:opacity-50"
            />
            <label className="mt-3 block text-sm font-bold text-[var(--color-duo-eel)]" htmlFor="complaint-evidence">
              补充证据说明（可选）
            </label>
            <textarea
              id="complaint-evidence"
              data-testid="complaint-evidence-input"
              value={evidenceText}
              disabled={busy}
              onChange={(e) => setEvidenceText(e.target.value)}
              rows={2}
              maxLength={1000}
              placeholder="可补充聊天、照片等证据线索位置（请勿粘贴敏感号码原文）"
              className="mt-1 w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base outline-none focus:border-[var(--color-duo-blue)] disabled:opacity-50"
            />
            {error && (
              <p className="mt-2 rounded-2xl bg-red-50 px-3 py-2 text-sm text-red-700" role="alert" data-testid="complaint-form-error">
                {error}
              </p>
            )}
            {success && (
              <p
                className="mt-2 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-sm text-[var(--color-duo-blue-ink)]"
                role="status"
                data-testid="complaint-success"
              >
                {success}
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="complaint-submit-btn"
                disabled={busy}
                onClick={() => void submit()}
                className="inline-flex min-h-[44px] items-center rounded-full bg-red-600 px-4 text-sm font-bold text-white shadow-sm disabled:opacity-50 active:scale-[0.98]"
              >
                {busy ? "提交中…" : "提交举报"}
              </button>
              <button
                type="button"
                data-testid="complaint-close-btn"
                disabled={busy}
                onClick={close}
                className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm disabled:opacity-50"
              >
                {success ? "知道了" : "取消"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
