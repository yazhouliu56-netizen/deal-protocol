"use client";
import type { LucideIcon } from "lucide-react";
import DuoButton from "@/components/ui/DuoButton";
import { CapybaraBadge, SleepyBeast } from "@/components/shared/MascotStates";

/**
 * 空态统一壳（批14 美学升级）：现代轻质感白卡——柔边圆角 + 矢量图标圆底（或吉祥物回落）
 * + 可选标题 + 描述 + 主行动键；data-testid 由调用方透传（e2e 零漂移）。
 * 兼容旧签名：不传 icon 时仍渲染吉祥物（mascot 默认 capy-sleepy）。
 */
export default function DuoEmpty({
  mascot = "capy-sleepy",
  icon: Icon,
  title,
  desc,
  action,
  onAction,
  testId,
  launchTestId,
}: {
  mascot?: "capy-sleepy" | "beast-empty";
  icon?: LucideIcon;
  title?: string;
  desc: string;
  action: string;
  onAction: () => void;
  testId: string;
  launchTestId: string;
}) {
  return (
    <div
      className="flex flex-col items-center gap-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 text-center shadow-sm"
      data-testid={testId}
    >
      {Icon ? (
        <span className="mb-1 inline-flex size-12 items-center justify-center rounded-full bg-[var(--color-duo-blue-mist)] text-[var(--color-duo-blue-ink)]" aria-hidden="true">
          <Icon className="size-6" strokeWidth={1.8} />
        </span>
      ) : mascot === "capy-sleepy" ? (
        <CapybaraBadge mood="sleepy" />
      ) : (
        <SleepyBeast mood="empty" interactive={false} />
      )}
      {title && (
        <p className="mt-1 text-sm font-extrabold text-[var(--color-duo-eel)]">{title}</p>
      )}
      <p className="mt-0.5 max-w-sm text-sm leading-6 text-[var(--color-duo-wolf)]">{desc}</p>
      <DuoButton variant="primary" size="sm" sound="click" onClick={onAction} data-testid={launchTestId}>
        {action}
      </DuoButton>
    </div>
  );
}
