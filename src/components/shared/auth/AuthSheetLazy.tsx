"use client";

/**
 * AuthSheet 按需分片（第 6 刀）：登录抽屉本体不进首屏 JS，仅在首次呼出（oto:auth-open
 * 事件或 ?auth=open 直达）时才动态挂载；挂载窗口内周期补投打开事件，直到抽屉真正
 * 渲染（data-testid=auth-sheet 出现）后停投——避免事件在挂载前丢失与重复打开叠加。
 * 事件名字面量与 AuthSheet.AUTH_OPEN_EVENT 同步（静态导入会把整模块拉回首屏）。
 */
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";

const AuthSheetInner = dynamic(() => import("./AuthSheet"), { ssr: false });

const AUTH_OPEN_EVENT = "oto:auth-open";

export default function AuthSheetLazy() {
  const [mounted, setMounted] = useState(false);
  const timerRef = useRef<number | null>(null);

  // 唤醒监听：任意位置呼出登录（事件）或 ?auth=open 直达链接。
  useEffect(() => {
    const wake = () => setMounted(true);
    window.addEventListener(AUTH_OPEN_EVENT, wake);
    try {
      if (new URLSearchParams(window.location.search).get("auth") === "open") {
        queueMicrotask(() => setMounted(true));
      }
    } catch {
      /* URL 不可读时仅靠事件唤醒 */
    }
    return () => window.removeEventListener(AUTH_OPEN_EVENT, wake);
  }, []);

  // 挂载窗口内补投打开事件（抽屉在自身 effect 中监听，首个事件可能早于其挂载）。
  useEffect(() => {
    if (!mounted) return;
    let stopped = false;
    const tick = () => {
      if (stopped) return;
      if (document.querySelector('[data-testid="auth-sheet"]')) {
        stopped = true;
        return;
      }
      window.dispatchEvent(new Event(AUTH_OPEN_EVENT));
    };
    tick();
    timerRef.current = window.setInterval(tick, 150);
    const stopTimer = window.setTimeout(() => {
      stopped = true;
      if (timerRef.current) window.clearInterval(timerRef.current);
    }, 3000);
    return () => {
      stopped = true;
      if (timerRef.current) window.clearInterval(timerRef.current);
      window.clearTimeout(stopTimer);
    };
  }, [mounted]);

  if (!mounted) return null;
  return <AuthSheetInner />;
}
