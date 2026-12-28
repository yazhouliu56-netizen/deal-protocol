"use client";

/**
 * Gemini Live 懒桥（第 6 刀）：本模块静态导入 @google/genai（经 useGeminiLiveSession），
 * 因此只能由 AiDemandCabin 以 next/dynamic 按需加载——用户真正点「通话」且
 * NEXT_PUBLIC_GEMINI_LIVE_ENABLED=true 时才进浏览器，默认国内用户首屏零加载 SDK。
 * - 会话状态机自持，挂载即 connect（Cabin 侧停播/清错在点击时已完成）；
 * - 通话进入 closed 后回调 onClose 由 Cabin 卸载本桥（SDK 随之可被回收）；
 * - 草案/气泡等业务状态仍由 Cabin 经 handlers 回调持有，桥只做会话与 Dock 呈现。
 */
import { useEffect, useRef } from "react";
import {
  useGeminiLiveSession,
  type GeminiLiveSessionHandlers,
  type GeminiLiveSessionOptions,
} from "@/lib/live/useGeminiLiveSession";
import LiveCallDock from "@/components/workspace/LiveCallDock";

export interface LiveVoiceBridgeHandlers extends GeminiLiveSessionHandlers {
  getDraftSnapshot?: GeminiLiveSessionOptions["getDraftSnapshot"];
}

export interface LiveVoiceBridgeProps extends LiveVoiceBridgeHandlers {
  /** 会话终局（closed）时通知 Cabin 卸载本桥。 */
  onClose: () => void;
  /** 挂断时 Cabin 侧副作用（落气泡/清建议），桥随后断开并卸载。 */
  onHangupRequest: () => void;
  onFreezeFrame: (dataUrl: string, auto: boolean) => void;
  showCamera?: boolean;
  cameraSuggestReason?: string | null;
  lastLine?: string | null;
  error?: string | null;
}

export default function LiveVoiceBridge(props: LiveVoiceBridgeProps) {
  const live = useGeminiLiveSession({
    mode: "demander",
    getDraftSnapshot: props.getDraftSnapshot,
    onPatch: props.onPatch,
    onWidgets: props.onWidgets,
    onCameraSuggest: props.onCameraSuggest,
    onInputTranscript: props.onInputTranscript,
    onOutputTranscript: props.onOutputTranscript,
    onTurnComplete: props.onTurnComplete,
    onError: props.onError,
    onSessionLimitReached: props.onSessionLimitReached,
    onIdleTimeout: props.onIdleTimeout,
  });

  const startedRef = useRef(false);
  const disconnectRef = useRef(live.disconnect);
  useEffect(() => {
    disconnectRef.current = live.disconnect;
  });
  const onCloseRef = useRef(props.onClose);
  useEffect(() => {
    onCloseRef.current = props.onClose;
  });

  // 挂载即连接（StrictMode 双运行由 startedRef + cleanup 复位兜底）。
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void live.connect().catch(() => {});
  }, [live]);

  // 卸载即断开（Cabin 重置/关舱/桥自身终局卸载三路共用）。
  useEffect(
    () => () => {
      disconnectRef.current();
      startedRef.current = false;
    },
    [],
  );

  const active = live.state !== "idle" && live.state !== "closed";

  // 终局收口：已启动且状态落 closed → 通知 Cabin 卸载（防僵尸挂载挡住再次通话入口）。
  useEffect(() => {
    if (startedRef.current && live.state === "closed") onCloseRef.current();
  }, [live.state]);

  if (!active) return null;

  const liveConnected =
    live.state === "connected" || live.state === "listening" || live.state === "speaking";

  return (
    <>
      <LiveCallDock
        state={live.state}
        muted={live.muted}
        liveConnected={liveConnected}
        onToggleMute={() => live.setMuted(!live.muted)}
        onInterrupt={() => live.interrupt()}
        onHangup={() => {
          props.onHangupRequest();
          disconnectRef.current();
        }}
        onSendFrame={(dataUrl) => live.sendImageFrame(dataUrl)}
        onFreezeFrame={props.onFreezeFrame}
        showCamera={props.showCamera}
        cameraSuggestReason={props.cameraSuggestReason}
        lastLine={props.lastLine}
        error={props.error}
      />
      <p className="-mt-1 mb-2 text-xs text-[var(--color-duo-wolf)]">
        通话中也可以打字发送，草案以你最后改动的内容为准（手改不会被 AI 覆盖）。
      </p>
    </>
  );
}
