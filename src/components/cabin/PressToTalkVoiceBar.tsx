"use client";

/**
 * 按住发语音条（第 4 刀方案 B）：移动端/粗指针默认「按住说话 → 实时音量反馈 → 松开转文字发出，
 * 上滑取消」；桌面细指针降级为点击切换（无障碍）。按钮带 select-none / touch-none /
 * -webkit-touch-callout:none 防 iOS 长按弹窗与选区打断手势。
 * 本组件只负责手势状态机与呈现，录音/识别/取消语义由父级经回调驱动 useVoiceConversation。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Mic } from "lucide-react";

export interface PressToTalkVoiceBarProps {
  listening: boolean;
  /** 实时音量 0~1（录音路径）；原生识别路径为 0，条体仍以听音态呈现。 */
  level?: number;
  disabled?: boolean;
  onPressStart: () => void;
  /** commit=true 松开发出；false 上滑取消/手势中断（丢弃不转写）。 */
  onPressEnd: (commit: boolean) => void;
  /** 桌面细指针点击切换（含键盘回车/空格触发的 click）。 */
  onToggle: () => void;
}

const CANCEL_DY = 56;

export default function PressToTalkVoiceBar({
  listening,
  level = 0,
  disabled = false,
  onPressStart,
  onPressEnd,
  onToggle,
}: PressToTalkVoiceBarProps) {
  // 默认粗指针（移动端）按住模式；挂载后按真实指针类型切桌面点击模式（避免水合分叉）。
  const [finePointer, setFinePointer] = useState(false);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [pressedUi, setPressedUi] = useState(false);
  const pressedRef = useRef(false);
  const startYRef = useRef(0);
  const handledClickAtRef = useRef(0);

  useEffect(() => {
    const mq = window.matchMedia?.("(pointer: fine)");
    if (!mq) return;
    const apply = () => setFinePointer(mq.matches);
    apply();
    mq.addEventListener?.("change", apply);
    return () => mq.removeEventListener?.("change", apply);
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (disabled || finePointer) return;
      pressedRef.current = true;
      setPressedUi(true);
      handledClickAtRef.current = Date.now();
      startYRef.current = e.clientY;
      setCancelArmed(false);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* jsdom/旧浏览器无捕获能力时降级为普通按下-抬起 */
      }
      onPressStart();
    },
    [disabled, finePointer, onPressStart],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (!pressedRef.current || finePointer) return;
      setCancelArmed(startYRef.current - e.clientY > CANCEL_DY);
    },
    [finePointer],
  );

  const finishPress = useCallback(
    (commit: boolean) => {
      if (!pressedRef.current) return;
      pressedRef.current = false;
      setPressedUi(false);
      setCancelArmed(false);
      onPressEnd(commit);
    },
    [onPressEnd],
  );

  const handlePointerUp = useCallback(() => {
    if (finePointer) return;
    finishPress(!cancelArmed);
  }, [cancelArmed, finePointer, finishPress]);

  const handlePointerCancel = useCallback(() => {
    if (finePointer) return;
    finishPress(false);
  }, [finePointer, finishPress]);

  const handleClick = useCallback(() => {
    if (disabled) return;
    // 粗指针按住手势结束后的合成 click 不再重复触发切换（键盘 click 无前置按下，会正常切换）。
    if (!finePointer && Date.now() - handledClickAtRef.current < 600) return;
    onToggle();
  }, [disabled, finePointer, onToggle]);

  const label = cancelArmed
    ? "松开取消"
    : listening && pressedUi
      ? "松开发出 · 上滑取消"
      : listening
        ? "正在听…点我结束"
        : "按住说话";

  return (
    <button
      type="button"
      data-testid="press-to-talk"
      aria-label={label}
      aria-pressed={listening}
      disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onClick={handleClick}
      onContextMenu={(e) => e.preventDefault()}
      className={`relative inline-flex min-h-[44px] shrink-0 items-center gap-1 overflow-hidden rounded-full px-3.5 text-sm font-medium transition select-none touch-none [-webkit-touch-callout:none] disabled:opacity-50 ${
        listening
          ? "voice-listening bg-[var(--color-duo-green)] text-neutral-900"
          : "bg-[var(--color-duo-blue-mist)] text-[var(--color-duo-blue-ink)] hover:brightness-105"
      }`}
    >
      <Mic className="size-4" aria-hidden="true" />
      <span>{label}</span>
      {listening && (
        <span
          aria-hidden="true"
          data-testid="press-level"
          className="absolute bottom-1 left-3 right-3 h-1 rounded-full bg-black/15"
        >
          <span
            className="block h-full rounded-full bg-current"
            style={{ width: `${Math.max(4, Math.min(100, Math.round(level * 100)))}%` }}
          />
        </span>
      )}
    </button>
  );
}
