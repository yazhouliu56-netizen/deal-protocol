"use client";

/**
 * 第2-4B刀 服务者安全撤离卡（仅服务方）：默认折叠为克制按钮，展开选类别填说明后上报留证。
 * 提交后服务端顺序执行留证→冻结→双向隔离→通知；本卡只负责发起与回执（防连点、无 window.alert）。
 */
import { useRef, useState } from "react";
import { ShieldAlert } from "lucide-react";

const CATEGORIES = [
  { value: "hoarding_hazard", label: "囤积杂物/环境危险" },
  { value: "harassment_threat", label: "言语威胁或肢体危险" },
  { value: "pet_danger", label: "未牵绳宠物扑咬风险" },
  { value: "other_safety", label: "其他安全顾虑" },
] as const;

export default function SafetyAbortCard({ contractId }: { contractId: string }) {
  const [open, setOpen] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [category, setCategory] = useState<string>(CATEGORIES[1].value);
  const [reason, setReason] = useState("");
  const [evidenceText, setEvidenceText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const busyRef = useRef(false);

  const submit = async () => {
    if (busyRef.current || submitted) return;
    const text = reason.trim();
    if (text.length < 4) { setError("请至少填写 4 字的现场情况说明，便于平台核查。"); return; }
    busyRef.current = true; setBusy(true); setError("");
    try {
      const res = await fetch(`/api/contracts/${contractId}/safety-abort`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ category, reason: text, evidenceText: evidenceText.trim() }),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || j.ok !== true) { setError(j.error ?? "上报失败，请稍后再试。"); return; }
      setSubmitted(true);
    } catch { setError("网络异常，上报未完成，请重试。"); }
    finally { busyRef.current = false; setBusy(false); }
  };

  if (submitted) {
    return (
      <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4" data-testid="safety-abort-card">
        <p className="text-base font-bold text-[var(--color-duo-green-ink)]" data-testid="safety-abort-success">
          已上报安全撤离，平台将尽快核实；核实期间不扣除您的信用分。
        </p>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-red-200 bg-red-50 p-4" data-testid="safety-abort-card">
      {!open ? (
        <button
          type="button" onClick={() => setOpen(true)}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-red-300 bg-white px-4 text-sm font-bold text-red-800"
          data-testid="safety-abort-toggle"
        >
          <ShieldAlert className="size-5" aria-hidden="true" /> 感到危险？上报安全撤离
        </button>
      ) : (
        <div>
          <p className="flex items-center gap-1.5 text-base font-bold text-red-900">
            <ShieldAlert className="size-5" aria-hidden="true" /> 安全撤离上报
          </p>
          <p className="mt-1 text-sm leading-6 text-red-900">
            上报留证后将立刻暂停本单并双向隔离双方，核实期间不扣除您的信用分。请如实填写现场情况，平台将第一时间核查。
          </p>
          <label className="mt-3 block text-sm font-medium text-red-900" htmlFor="safety-abort-category">危险类别</label>
          <select
            id="safety-abort-category" value={category} onChange={(e) => setCategory(e.target.value)}
            className="mt-1 w-full rounded-xl border border-red-200 bg-white px-3 py-2 text-base focus:border-red-400 focus:outline-none"
            data-testid="safety-abort-category"
          >
            {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
          <label className="mt-3 block text-sm font-medium text-red-900" htmlFor="safety-abort-reason">现场情况说明（至少 4 字）</label>
          <textarea
            id="safety-abort-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500}
            placeholder="请简单说明发生了什么危险情况…"
            className="mt-1 w-full rounded-xl border border-red-200 bg-white px-3 py-2 text-base leading-6 focus:border-red-400 focus:outline-none"
            data-testid="safety-abort-reason"
          />
          <label className="mt-3 block text-sm font-medium text-red-900" htmlFor="safety-abort-evidence">补充证据说明（可选）</label>
          <textarea
            id="safety-abort-evidence" value={evidenceText} onChange={(e) => setEvidenceText(e.target.value)} rows={2} maxLength={500}
            placeholder="如录音、照片或在场人员等情况（可选填）"
            className="mt-1 w-full rounded-xl border border-red-200 bg-white px-3 py-2 text-base leading-6 focus:border-red-400 focus:outline-none"
            data-testid="safety-abort-evidence"
          />
          {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
          <button
            type="button" onClick={() => void submit()} disabled={busy}
            className="mt-3 inline-flex min-h-[44px] items-center rounded-full bg-red-700 px-4 py-1.5 text-base font-bold text-white disabled:opacity-50"
            data-testid="safety-abort-submit"
          >
            {busy ? "上报中…" : "确认上报并撤离"}
          </button>
        </div>
      )}
    </section>
  );
}
