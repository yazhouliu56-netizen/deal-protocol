"use client";

import { useState } from "react";

/** 批19A 家人协助核对按钮（免登录调用公开留痕端点）。 */
export default function FamilyConfirmButton({ token, confirmedInitially }: { token: string; confirmedInitially: boolean }) {
  const [confirmed, setConfirmed] = useState(confirmedInitially);
  const [busy, setBusy] = useState(false);
  if (confirmed) {
    return (
      <p className="mt-4 rounded-2xl bg-emerald-50 px-4 py-3 text-lg font-bold text-emerald-800" data-testid="family-confirmed-note">
        ✅ 家人已协助核对放心（已留痕，谢谢家人把关）
      </p>
    );
  }
  return (
    <button
      type="button"
      data-testid="family-confirm-btn"
      disabled={busy}
      onClick={() => {
        void (async () => {
          setBusy(true);
          try {
            const r = await fetch(`/api/family/review/${token}/confirm`, { method: "POST" });
            if (r.ok) setConfirmed(true);
          } catch {
            /* 留痕失败保持按钮，下次重试 */
          } finally {
            setBusy(false);
          }
        })();
      }}
      className="mt-4 inline-flex min-h-[52px] w-full items-center justify-center rounded-full bg-[var(--color-duo-green)] px-6 text-lg font-bold text-neutral-900 shadow-sm disabled:opacity-50 active:scale-[0.98]"
    >
      {busy ? "记录中…" : "家人已协助核对放心"}
    </button>
  );
}
