"use client";

/**
 * 22B 统一公开页轻外壳（P5）：品牌头（卷轴 Logo + 一键回首页）+ 统一宽度容器，
 * 收编 services / u / boost / safety / family-review / help / legal / rights；
 * profile 与 verification 因自身布局差异收编 PublicShellHeader（同款页眉）。
 * 纯展示外壳，不承载业务状态（宪法收敛：条文 #2）。
 */
import Link from "next/link";
import { useSyncExternalStore } from "react";
import { Glasses, House, ScrollText } from "lucide-react";
import type { ReactNode } from "react";
import { applyElderModeClass, readElderModePref, writeElderModePref } from "@/lib/elder-mode";

/** UI 第 4 刀：公开页长辈大字开关（与工作台 WorkspaceNav 同一持久化口径，免登录页可一键切换并跨页保留）。
 *  用 useSyncExternalStore 订阅本地偏好：服务端快照恒 false 与水合首帧一致，挂载后切客户端值，
 *  不触发 set-state-in-effect；storage 事件同步其他标签页的切换。 */
const elderListeners = new Set<() => void>();
function subscribeElder(cb: () => void): () => void {
  elderListeners.add(cb);
  window.addEventListener("storage", cb);
  return () => { elderListeners.delete(cb); window.removeEventListener("storage", cb); };
}
function ElderModeToggle() {
  const on = useSyncExternalStore(subscribeElder, readElderModePref, () => false);
  return (
    <button
      type="button"
      aria-pressed={on}
      data-testid="elder-mode-toggle-public"
      onClick={() => {
        const next = !readElderModePref();
        writeElderModePref(next);
        applyElderModeClass(next);
        elderListeners.forEach((l) => l());
      }}
      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
    >
      <Glasses className="size-4" aria-hidden="true" />
      大字版{on ? "开" : "关"}
    </button>
  );
}

export function PublicShellHeader({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center justify-between gap-3 ${className}`}>
      <Link href="/" className="inline-flex min-h-[44px] items-center gap-2" data-testid="public-shell-brand">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--color-duo-blue)] text-white">
          <ScrollText className="size-4" aria-hidden="true" />
        </span>
        <span className="text-sm font-black text-[var(--color-duo-eel)]">Deal Protocol</span>
      </Link>
      <span className="flex items-center gap-2">
        <ElderModeToggle />
        <Link
          href="/"
          data-testid="public-shell-home"
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
        >
          <House className="size-4" aria-hidden="true" />
          返回首页
        </Link>
      </span>
    </div>
  );
}

export default function PublicShell({
  children,
  maxWidth = "max-w-3xl",
  testId,
}: {
  children: ReactNode;
  maxWidth?: string;
  testId?: string;
}) {
  return (
    <div className="min-h-screen bg-[var(--color-duo-polar)]" data-testid={testId}>
      <div className={`mx-auto w-full ${maxWidth} px-4 pt-5`}>
        <PublicShellHeader />
      </div>
      <div className={`mx-auto w-full ${maxWidth} px-4 pb-12 pt-6`}>{children}</div>
    </div>
  );
}
