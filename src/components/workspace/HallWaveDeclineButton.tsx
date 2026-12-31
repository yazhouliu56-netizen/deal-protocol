"use client";

/**
 * 第1B刀：大厅首波优先派单标记 +「暂不接」拒单钮。
 * 仅当服务端标记 isWave1Candidate（本人在 wave1_ids 且波次未过）时渲染；
 * 点击 POST /api/demands/{id}/decline（服务端幂等：重复拒单同样回 ok），
 * 成功切换为「已跳过」回显，失败给温和中文提示且按钮恢复可点。
 */
import { useState } from "react";

export default function HallWaveDeclineButton({
  demandId,
  isWave1Candidate = false,
  hasDeclinedWave1 = false,
}: {
  demandId: string;
  isWave1Candidate?: boolean;
  hasDeclinedWave1?: boolean;
}) {
  const [declined, setDeclined] = useState(hasDeclinedWave1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isWave1Candidate && !declined) return null;

  const onDecline = async () => {
    if (busy || declined) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/demands/${demandId}/decline`, { method: "POST" });
      const j = (await r.json().catch(() => null)) as { ok?: boolean } | null;
      if (r.ok && j?.ok) {
        setDeclined(true);
      } else {
        setError("暂不接失败，请稍后再试");
      }
    } catch {
      setError("暂不接失败，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  if (declined) {
    return (
      <span
        className="inline-flex min-h-[36px] items-center rounded-full bg-[var(--color-duo-polar)] px-3 py-1 text-xs font-bold text-[var(--color-duo-wolf)]"
        data-testid="hall-wave-declined"
      >
        已跳过，已推给下一批接单人
      </span>
    );
  }

  return (
    <span className="flex flex-col items-stretch gap-1.5">
      <span className="flex items-center gap-1.5">
        <span
          className="inline-flex items-center rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[11px] font-bold text-[var(--color-duo-blue-ink)]"
          data-testid="hall-wave1-badge"
        >
          优先派单
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void onDecline()}
          data-testid="hall-wave-decline-btn"
          className="inline-flex min-h-[36px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 py-1 text-xs font-bold text-[var(--color-duo-wolf)] shadow-sm hover:border-[var(--color-duo-blue)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? "提交中…" : "暂不接"}
        </button>
      </span>
      {error && (
        <span className="text-[11px] font-bold text-red-700" role="alert" data-testid="hall-wave-decline-error">
          {error}
        </span>
      )}
    </span>
  );
}
