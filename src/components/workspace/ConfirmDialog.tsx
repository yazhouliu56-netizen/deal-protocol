"use client";

import type { ReactNode } from "react";
import { ModalShell } from "@/components/shared/ModalShell";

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
  // 批14：外壳收编 ModalShell（统一遮罩/入场/ESC/92dvh），本组件只负责标题与双钮契约
  return (
    <ModalShell open={open} onClose={onCancel} label={title} testId="confirm-dialog" lockOnBusy={busy} panelClassName="max-w-md p-5">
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
              danger ? "bg-red-600 text-white hover:bg-red-700" : "shadow-sm bg-[var(--color-duo-green)] text-neutral-900 hover:brightness-105"
            }`}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
    </ModalShell>
  );
}
