"use client";

import { useEffect, type ReactNode } from "react";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  body?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * 站内二次确认弹窗（4A）：浅色 Duo 风，移动端底弹、桌面居中卡。
 * 替代一切 window.confirm/alert；不可逆动作（付款/放款/拒绝/取消/争议）统一走此门。
 */
export default function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel = "再想想",
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-end justify-center bg-[var(--color-duo-eel)]/45 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="confirm-dialog"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className={`text-base font-bold ${danger ? "text-red-700" : "text-[var(--color-duo-eel)]"}`}>{title}</h2>
        {body && <div className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]">{body}</div>}
        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            data-action="confirm-dialog-cancel"
            className="min-h-[44px] flex-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-4 py-2.5 text-sm text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)] disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            data-action="confirm-dialog-confirm"
            className={`min-h-[44px] flex-1 rounded-full px-4 py-2.5 text-sm font-medium disabled:opacity-50 ${
              danger ? "bg-red-600 text-white hover:bg-red-700" : "border-b-2 border-[var(--color-duo-green-dark)] bg-[var(--color-duo-green)] text-neutral-900 hover:brightness-105"
            }`}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
