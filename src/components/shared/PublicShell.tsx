"use client";

/**
 * 22B 统一公开页轻外壳（P5）：品牌头（卷轴 Logo + 一键回首页）+ 统一宽度容器，
 * 收编 services / u / boost / safety / family-review / help / legal / rights；
 * profile 与 verification 因自身布局差异收编 PublicShellHeader（同款页眉）。
 * 纯展示外壳，不承载业务状态（宪法收敛：条文 #2）。
 */
import Link from "next/link";
import { House, ScrollText } from "lucide-react";
import type { ReactNode } from "react";

export function PublicShellHeader({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center justify-between gap-3 ${className}`}>
      <Link href="/" className="inline-flex min-h-[44px] items-center gap-2" data-testid="public-shell-brand">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--color-duo-blue)] text-white">
          <ScrollText className="size-4" aria-hidden="true" />
        </span>
        <span className="text-sm font-black text-[var(--color-duo-eel)]">Deal Protocol</span>
      </Link>
      <Link
        href="/"
        data-testid="public-shell-home"
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
      >
        <House className="size-4" aria-hidden="true" />
        返回首页
      </Link>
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
