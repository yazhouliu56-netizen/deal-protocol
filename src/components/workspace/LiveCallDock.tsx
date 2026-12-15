"use client";

/**
 * 实时通话状态条 + 省流摄像头窗（7B）：呼吸声波、静音/打断/挂断、按需相机（20 秒自动停）。
 * 摄像头铁律：用户显式点击才开预览；每 1.2 秒一帧压缩 JPEG 送 Live 会话；
 * 倒计时到点、手动关闭、通话结束、组件卸载四路都会严格停掉全部 MediaStreamTrack。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveSessionState } from "@/lib/live/useGeminiLiveSession";
import { canvasToJpegDataUrl } from "@/lib/photo";

export interface LiveCallDockProps {
  state: LiveSessionState;
  muted: boolean;
  liveConnected: boolean;
  onToggleMute: () => void;
  onInterrupt: () => void;
  onHangup: () => void;
  /** 每帧压缩 JPEG dataURL 回调（cabin 转发到 live.sendImageFrame）。 */
  onSendFrame?: (dataUrl: string) => void;
  /** 模块8 定格留存：手动定格或离镜自动定格最后一帧（dataUrl, 是否自动）。 */
  onFreezeFrame?: (dataUrl: string, auto: boolean) => void;
  /** AI 触发的看现场建议原因（有值时温和高亮提示）。 */
  cameraSuggestReason?: string | null;
  showCamera?: boolean;
  lastLine?: string | null;
  error?: string | null;
}

const CAMERA_AUTO_STOP_SEC = 20;
const FRAME_INTERVAL_MS = 1200;
const MAX_FRAME_WIDTH = 640;

const btnBase =
  "inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1 rounded-full px-3.5 py-1.5 text-xs font-medium shadow-sm transition disabled:cursor-not-allowed disabled:opacity-40";

export default function LiveCallDock({
  state,
  muted,
  liveConnected,
  onToggleMute,
  onInterrupt,
  onHangup,
  onSendFrame,
  onFreezeFrame,
  cameraSuggestReason,
  showCamera = true,
  lastLine,
  error,
}: LiveCallDockProps) {
  const [cameraRequested, setCameraRequested] = useState(false);
  const [remainSec, setRemainSec] = useState(CAMERA_AUTO_STOP_SEC);
  const [cameraError, setCameraError] = useState("");
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sendFrameRef = useRef(onSendFrame);
  useEffect(() => {
    sendFrameRef.current = onSendFrame;
  });
  // 模块8 定格留存：保留最后一帧；手动定格或离镜自动定格（每开镜会话至多自动留 1 张）
  const lastFrameRef = useRef<string | null>(null);
  const frozenThisSessionRef = useRef(false);
  const [frozenThisSession, setFrozenThisSession] = useState(false);
  const freezeFrameRef = useRef(onFreezeFrame);
  useEffect(() => {
    freezeFrameRef.current = onFreezeFrame;
  });
  const freezeCurrentFrame = useCallback((auto: boolean) => {
    if (frozenThisSessionRef.current) return;
    const url = lastFrameRef.current;
    if (!url) return;
    frozenThisSessionRef.current = true;
    setFrozenThisSession(true);
    try {
      freezeFrameRef.current?.(url, auto);
    } catch {
      /* 留存失败不打扰通话 */
    }
  }, []);

  const cameraOpen = cameraRequested && liveConnected;

  const captureFrame = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) return;
    try {
      const scale = Math.min(1, MAX_FRAME_WIDTH / video.videoWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const cctx = canvas.getContext("2d");
      if (!cctx) return;
      cctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvasToJpegDataUrl(canvas, 0.7);
      lastFrameRef.current = dataUrl;
      sendFrameRef.current?.(dataUrl);
    } catch {
      /* 单帧失败忽略，下一帧重试 */
    }
  }, []);

  // 摄像头生命周期即订阅：请求开启且通话在线时取流+双定时器；任一条件落下/卸载时
  //effect 清理只释放外部资源（轨道/定时器），状态由回调路径置位——lint 与水合双合规。
  useEffect(() => {
    if (!cameraRequested || !liveConnected) return;
    let cancelled = false;
    let frameTimer: ReturnType<typeof setInterval> | null = null;
    let countTimer: ReturnType<typeof setInterval> | null = null;
    let remain = CAMERA_AUTO_STOP_SEC;
    void (async () => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        if (!cancelled) setCameraError("当前浏览器不支持摄像头");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: MAX_FRAME_WIDTH } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
        frameTimer = setInterval(captureFrame, FRAME_INTERVAL_MS);
        countTimer = setInterval(() => {
          remain -= 1;
          setRemainSec(remain);
          if (remain <= 0) {
            freezeCurrentFrame(true); // 倒计时结束自动定格留存最后一帧
            setCameraRequested(false);
          }
        }, 1000);
      } catch {
        if (!cancelled) setCameraError("摄像头授权被拒绝或不可用，可继续用语音描述现场");
      }
    })();
    return () => {
      cancelled = true;
      freezeCurrentFrame(true); // 离镜（手动关闭/挂断/卸载）自动留存最后一帧
      if (frameTimer) clearInterval(frameTimer);
      if (countTimer) clearInterval(countTimer);
      try {
        streamRef.current?.getTracks().forEach((t) => t.stop());
      } catch {
        /* ignore */
      }
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [cameraRequested, liveConnected, captureFrame, freezeCurrentFrame]);

  const openCamera = useCallback(() => {
    frozenThisSessionRef.current = false;
    setFrozenThisSession(false);
    lastFrameRef.current = null;
    setRemainSec(CAMERA_AUTO_STOP_SEC);
    setCameraError("");
    setCameraRequested(true);
  }, []);

  const stopCamera = useCallback(() => {
    freezeCurrentFrame(true);
    setCameraRequested(false);
  }, [freezeCurrentFrame]);

  if (state === "idle") return null;

  const statusText =
    state === "connecting"
      ? "正在接通实时通话…"
      : state === "error"
        ? "实时通话连接异常"
        : muted
          ? "麦克风已静音"
          : state === "speaking"
            ? "AI 说话中…"
            : "正在聆听…";

  return (
    <div className="duo-rise mb-3 rounded-3xl border border-[var(--color-duo-blue)]/40 bg-[var(--color-duo-blue-mist)]/70 px-4 py-3" data-testid="live-dock">
      <div className="flex flex-wrap items-center gap-2">
        <span aria-hidden className="flex items-end gap-1">
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              style={{ animationDelay: `${i * 160}ms` }}
              className={`inline-block w-1.5 rounded-full bg-[var(--color-duo-green)] ${muted ? "h-1.5 opacity-40" : "h-3 animate-bounce"}`}
            />
          ))}
        </span>
        <span className="text-sm font-medium text-[var(--color-duo-eel)]" aria-live="polite">
          {statusText}
        </span>
        <span className="ml-auto flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={onToggleMute}
            aria-pressed={muted}
            className={`${btnBase} border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)] hover:bg-[var(--color-duo-polar)]`}
          >
            {muted ? "🎙️ 开麦" : "🔇 静音"}
          </button>
          <button
            type="button"
            onClick={onInterrupt}
            className={`${btnBase} border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)] hover:bg-[var(--color-duo-polar)]`}
          >
            ✋ 打断 AI
          </button>
          <button
            type="button"
            onClick={onHangup}
            className={`${btnBase} bg-red-600 text-white hover:bg-red-700`}
          >
            📴 挂断通话
          </button>
        </span>
      </div>

      {lastLine && <p className="mt-1 line-clamp-2 text-xs leading-5 text-[var(--color-duo-wolf)]">{lastLine}</p>}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      <p className="mt-1 text-[11px] text-[var(--color-duo-hare)]">
        小提示：佩戴耳机体验最佳，说话时 AI 会自动停下听你说，也可以随时点【打断 AI】。
      </p>

      {showCamera && (
        <div className="mt-2">
          {cameraSuggestReason && !cameraOpen && (
            <p className="mb-2 rounded-2xl bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800">
              AI 建议看一眼现场：{cameraSuggestReason}
            </p>
          )}
          {!cameraOpen ? (
            <button
              type="button"
              onClick={() => void openCamera()}
              disabled={!liveConnected}
              className={`${btnBase} border border-[var(--color-duo-blue)] bg-white text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)]`}
            >
              📷 给 AI 看一眼现场
            </button>
          ) : (
            <div data-testid="camera-preview">
              <video ref={videoRef} muted playsInline autoPlay className="max-h-44 w-full rounded-2xl bg-black object-cover" />
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-[var(--color-duo-blue-ink)]">
                  镜头省流模式 · 约 {remainSec} 秒后自动关闭
                </span>
                <button
                  type="button"
                  data-testid="camera-freeze-btn"
                  onClick={() => freezeCurrentFrame(false)}
                  disabled={frozenThisSession}
                  className={`${btnBase} bg-[var(--color-duo-green)] text-neutral-900 hover:brightness-110 disabled:opacity-50`}
                >
                  📸 定格这一帧给师傅看
                </button>
                <button
                  type="button"
                  onClick={stopCamera}
                  className={`${btnBase} bg-[var(--color-duo-eel)] text-white hover:brightness-110`}
                >
                  看清了，关闭镜头
                </button>
              </div>
            </div>
          )}
          {cameraError && <p className="mt-1 text-xs text-red-600">{cameraError}</p>}
        </div>
      )}
    </div>
  );
}
