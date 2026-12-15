"use client";

/**
 * 批14 统一弹窗基元（ModalShell / LightboxShell）：
 * - 半透明遮罩 + 轻毛玻璃、淡入 + 微缩放入场（globals duo-modal-*，尊重 reduced-motion）；
 * - ESC 关闭（busy 时 ModalShell 可锁定）、点击遮罩关闭、面板内点击不冒泡；
 * - 92dvh 高度上限 + 移动端底部弹层安全区（pb env safe-area 经 p-4/p-0 布局不变）。
 * ConfirmDialog / TrustProfileModal / 各图片灯箱 / 报价抽屉统一收编于此。
 */
import { useEffect, type ReactNode } from "react";

export function ModalShell(props: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
  testId?: string;
  panelClassName?: string;
  lockOnBusy?: boolean;
}) {
  const { open, onClose, label, children, testId, panelClassName, lockOnBusy = false } = props;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !lockOnBusy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, lockOnBusy]);

  if (!open) return null;
  return (
    <div
      className="duo-modal-backdrop fixed inset-0 z-[90] flex items-end justify-center bg-[var(--color-duo-eel)]/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-testid={testId}
      onClick={() => {
        if (!lockOnBusy) onClose();
      }}
    >
      <div
        className={`duo-modal-panel max-h-[92dvh] w-full overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl ${panelClassName ?? ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

export function LightboxShell(props: {
  open: boolean;
  onClose: () => void;
  label?: string;
  children: ReactNode;
  testId?: string;
}) {
  const { open, onClose, label = "图片预览", children, testId } = props;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="duo-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-testid={testId}
      onClick={onClose}
    >
      <div className="duo-modal-panel max-h-[92dvh] overflow-auto" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}
