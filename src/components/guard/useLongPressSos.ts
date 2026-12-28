"use client";

/**
 * 第 2 刀静默 SOS 长按 Hook：防 iOS 系统长按劫持（约 500ms 放大镜/收藏气泡顶断指针）。
 * - pointerdown 时 setPointerCapture 锁定指针：轻微手指抖动不触发 leave/中断，计时不误清；
 * - 不挂 onPointerLeave（抖动滑出元素边缘不再取消），真正松手 pointerup / pointercancel 才取消；
 * - contextmenu 恒 preventDefault；卸载自动清计时器。
 * 配合按钮类 SILENT_SOS_BUTTON_CLASS（touch-none + select-none + -webkit-touch-callout/user-select:none）。
 */
import { useCallback, useEffect, useRef } from "react";

export interface LongPressSosHandlers {
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onContextMenu: (e: React.SyntheticEvent) => void;
}

export function useLongPressSos(opts: {
  delayMs?: number;
  onTrigger: () => void;
}): LongPressSosHandlers {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef(opts.onTrigger);
  useEffect(() => { triggerRef.current = opts.onTrigger; }, [opts.onTrigger]);
  const delayMs = opts.delayMs ?? 3000;

  const cancel = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  useEffect(() => cancel, [cancel]);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    try {
      if (e.pointerId != null && typeof e.currentTarget.setPointerCapture === "function") {
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    } catch {
      /* 无捕获能力（老 WebView）仍靠 touch-none 计时，抖动不挂 leave 不误断 */
    }
    cancel();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      triggerRef.current();
    }, delayMs);
  }, [cancel, delayMs]);

  const onPointerUp = useCallback(() => cancel(), [cancel]);
  const onPointerCancel = useCallback(() => cancel(), [cancel]);
  const onContextMenu = useCallback((e: React.SyntheticEvent) => {
    e.preventDefault();
  }, []);

  return { onPointerDown, onPointerUp, onPointerCancel, onContextMenu };
}
