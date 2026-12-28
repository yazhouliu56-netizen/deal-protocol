"use client";

/**
 * Gemini Live 实时双向会话 Hook（7A Layer-1）。
 * - 连接：向 /api/live/token 取一次性令牌（真实 Key 永不下发），以令牌建 ai.live.connect；
 * - 采集：AudioWorklet（public/worklets/pcm-processor.js）16kHz PCM16 流 → sendRealtimeInput；
 * - 播放：24kHz PCM 帧经 LiveAudioQueue 按时长无缝排程；
 * - Barge-in：serverContent.interrupted 或本地 interrupt() 立刻清空播放队列「闭嘴倾听」；
 * - 工具桥：toolCall 经纯核白名单校验后分发回调（STATE_DELTA 体感），并以 SILENT 调度回响应——
 *   后台改契约不打断说话流；未知/非法调用静默回错误响应；
 * - 韧性：GoAway 预告后于关闭时自动重连（新令牌 + 当前草案快照上下文注入）；
 *   真静音自动挂断防烧额度（AnalyserNode 振幅判定，仅真人声刷新 idleTimeoutMs）；
 *   单次通话累计 600s 硬上限（重连不归零，提前 30s 提示后平滑收口转文字）。
 * 水合铁律：AudioContext/MediaDevices 只在 connect()（用户手势后）内部创建，绝不进首帧渲染。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { GoogleGenAI, Modality } from "@google/genai";
import type { LiveConnectConfig, LiveServerMessage } from "@google/genai";
import {
  LIVE_TOOL_DECLARATIONS,
  buildLiveToolResponse,
  buildReconnectContextMessage,
  sanitizeLiveToolCall,
  type CameraSuggest,
  type GuidedWidgetPush,
  type LiveDraftSnapshotLike,
  type NegotiatePatchDelta,
  type PatchContractDraftDelta,
} from "@/base/live/tools";
import { LiveAudioQueue, createWebAudioPlaybackBackend } from "./audio-queue";
import { pcm16Base64ToFloat32 } from "./pcm";
import { scrubPiiForModel } from "@/base/risk/pii-scrub";
import {
  LIVE_SESSION_HARD_CAP_MS,
  LIVE_SESSION_WARN_BEFORE_MS,
  classifyMicAccessError,
  isAudibleSamples,
  isHardCapReached,
  shouldWarnHardCap,
} from "@/base/live/session-guards";

export type LiveSessionState =
  | "idle"
  | "connecting"
  | "connected"
  | "listening"
  | "speaking"
  | "closed"
  | "error";

export interface GeminiLiveSessionHandlers {
  onPatch?: (patch: PatchContractDraftDelta) => void;
  onWidgets?: (widgets: GuidedWidgetPush[]) => void;
  onCameraSuggest?: (suggestion: CameraSuggest) => void;
  /** 7B 微调模式：口述意见解析增量（回填微调表单）。 */
  onNegotiate?: (patch: NegotiatePatchDelta) => void;
  /** 一轮生成结束（输出转写收尾冲刷用）。 */
  onTurnComplete?: () => void;
  onInputTranscript?: (text: string, final: boolean) => void;
  onOutputTranscript?: (text: string) => void;
  onError?: (message: string) => void;
  onIdleTimeout?: () => void;
  /** 单次通话满 10 分钟硬上限自动收口（界面据此落气泡提示转文字）。 */
  onSessionLimitReached?: () => void;
}

export interface GeminiLiveSessionOptions extends GeminiLiveSessionHandlers {
  mode?: "demander" | "provider" | "negotiate";
  /** 重连/首连时取当前权威草案概要（由界面持有，Hook 不自持业务状态）。 */
  getDraftSnapshot?: () => LiveDraftSnapshotLike | undefined;
  /** 无任何往来自动挂断毫秒数（默认 180s；≤0 不启用）。 */
  idleTimeoutMs?: number;
  /** GoAway/意外关闭后自动重连（默认 true）。 */
  autoReconnect?: boolean;
}

export interface GeminiLiveSession {
  state: LiveSessionState;
  muted: boolean;
  connect: () => Promise<void>;
  disconnect: () => void;
  /** 本地 Barge-in：立刻停止全部排队播报。 */
  interrupt: () => void;
  setMuted: (muted: boolean) => void;
  /** 7B 按需相机接入：单帧低频图像（base64，不含 data: 前缀亦可）。 */
  sendImageFrame: (dataBase64: string, mimeType?: string) => void;
  sendText: (text: string) => void;
}

interface LiveSessionLike {
  sendRealtimeInput: (params: {
    audio?: { data: string; mimeType: string };
    media?: { data: string; mimeType: string };
  }) => void;
  sendToolResponse: (params: { functionResponses: unknown[] }) => void;
  sendClientContent: (params: {
    turns: Array<{ role: string; parts: Array<{ text: string }> }>;
    turnComplete: boolean;
  }) => void;
  close: () => void;
}

function audioCtxCtor(): typeof AudioContext {
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  if (!Ctor) throw new Error("当前浏览器不支持 Web Audio，无法开启实时语音");
  return Ctor;
}

export function useGeminiLiveSession(options: GeminiLiveSessionOptions): GeminiLiveSession {
  const [state, setState] = useState<LiveSessionState>("idle");
  const [muted, setMutedState] = useState(false);

  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const sessionRef = useRef<LiveSessionLike | null>(null);
  const queueRef = useRef<LiveAudioQueue | null>(null);
  const outCtxRef = useRef<AudioContext | null>(null);
  const inCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const workletRef = useRef<AudioWorkletNode | null>(null);
  const mutedRef = useRef(false);
  const manualCloseRef = useRef(false);
  const reconnectOnCloseRef = useRef(false);
  const isReconnectRef = useRef(false);
  const openedRef = useRef(false);
  const connectingRef = useRef(false);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionStartedAtRef = useRef<number | null>(null);
  const hardCapWarnedRef = useRef(false);
  const hardCapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hardCapWarnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const voicePollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stateRef = useRef<LiveSessionState>("idle");

  const setStatus = useCallback((s: LiveSessionState) => {
    stateRef.current = s;
    setState(s);
  }, []);

  const touchActivity = useCallback(() => {
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    const ms = optionsRef.current.idleTimeoutMs ?? 180_000;
    if (ms <= 0) return;
    idleTimerRef.current = setTimeout(() => {
      optionsRef.current.onIdleTimeout?.();
      optionsRef.current.onError?.("长时间没有语音往来，已自动挂断以保护额度");
      manualCloseRef.current = true;
      try {
        sessionRef.current?.close();
      } catch {
        /* ignore */
      }
      sessionRef.current = null;
      openedRef.current = false;
      setStatus("closed");
    }, ms);
  }, [setStatus]);

  const ensureQueue = useCallback((): LiveAudioQueue => {
    if (!queueRef.current) {
      const Ctor = audioCtxCtor();
      const ctx = outCtxRef.current ?? new Ctor({ sampleRate: 24000 });
      outCtxRef.current = ctx;
      queueRef.current = new LiveAudioQueue(createWebAudioPlaybackBackend(ctx));
    }
    return queueRef.current;
  }, []);

  const cleanupCapture = useCallback(() => {
    if (voicePollTimerRef.current) {
      clearInterval(voicePollTimerRef.current);
      voicePollTimerRef.current = null;
    }
    try {
      analyserRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    analyserRef.current = null;
    try {
      workletRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    workletRef.current = null;
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    } catch {
      /* ignore */
    }
    streamRef.current = null;
    const inCtx = inCtxRef.current;
    inCtxRef.current = null;
    if (inCtx) void inCtx.close().catch(() => {});
  }, []);

  const clearHardCapTimers = useCallback(() => {
    if (hardCapTimerRef.current) clearTimeout(hardCapTimerRef.current);
    if (hardCapWarnTimerRef.current) clearTimeout(hardCapWarnTimerRef.current);
    hardCapTimerRef.current = null;
    hardCapWarnTimerRef.current = null;
  }, []);

  const resetSessionClock = useCallback(() => {
    clearHardCapTimers();
    sessionStartedAtRef.current = null;
    hardCapWarnedRef.current = false;
  }, [clearHardCapTimers]);

  const triggerHardCap = useCallback(() => {
    resetSessionClock();
    manualCloseRef.current = true;
    optionsRef.current.onSessionLimitReached?.();
    optionsRef.current.onError?.("本次实时通话已满10分钟，已自动挂断保护额度；你的草案都保留着，直接在下方文字框继续告诉我就行。");
    try {
      sessionRef.current?.close();
    } catch {
      /* ignore */
    }
    sessionRef.current = null;
    openedRef.current = false;
    cleanupCapture();
    queueRef.current?.interrupt();
    setStatus("closed");
  }, [cleanupCapture, resetSessionClock, setStatus]);

  const armHardCapTimers = useCallback(() => {
    clearHardCapTimers();
    const started = sessionStartedAtRef.current;
    if (started == null) return;
    const now = Date.now();
    if (isHardCapReached(started, now)) {
      triggerHardCap();
      return;
    }
    if (shouldWarnHardCap(started, now) && !hardCapWarnedRef.current) {
      hardCapWarnedRef.current = true;
      optionsRef.current.onError?.("温馨提示：本次实时通话还剩约半分钟，到时间后会自动挂断，你的草案已保留，可继续用文字输入。");
    }
    const elapsed = now - started;
    const warnIn = LIVE_SESSION_HARD_CAP_MS - LIVE_SESSION_WARN_BEFORE_MS - elapsed;
    if (warnIn > 0 && !hardCapWarnedRef.current) {
      hardCapWarnTimerRef.current = setTimeout(() => {
        hardCapWarnedRef.current = true;
        optionsRef.current.onError?.("温馨提示：本次实时通话还剩约半分钟，到时间后会自动挂断，你的草案已保留，可继续用文字输入。");
      }, warnIn);
    }
    const capIn = LIVE_SESSION_HARD_CAP_MS - elapsed;
    if (capIn > 0) hardCapTimerRef.current = setTimeout(triggerHardCap, capIn);
  }, [clearHardCapTimers, triggerHardCap]);

  /** 累计通话钟：首连启动、GoAway 重连不归零（重连只重 arm 同一个起点）。 */
  const startSessionClock = useCallback(() => {
    if (sessionStartedAtRef.current == null) {
      sessionStartedAtRef.current = Date.now();
      hardCapWarnedRef.current = false;
    }
    armHardCapTimers();
  }, [armHardCapTimers]);

  const startCapture = useCallback(async () => {
    if (typeof window === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      optionsRef.current.onError?.(
        classifyMicAccessError({ name: "NotSupportedError", message: "getUserMedia unsupported" }),
      );
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    streamRef.current = stream;
    stream.getTracks().forEach((t) => {
      t.enabled = !mutedRef.current;
    });
    const Ctor = audioCtxCtor();
    const ctx = inCtxRef.current ?? new Ctor();
    inCtxRef.current = ctx;
    await ctx.audioWorklet.addModule("/worklets/pcm-processor.js");
    const src = ctx.createMediaStreamSource(stream);
    // 真静音检测：AnalyserNode 轮询振幅 RMS，仅真人声才刷新 idle（空帧不再续命）。
    // 辅助感知不可用（无 createAnalyser 的老 WebView/打桩环境）时降级继续采集，绝不阻断通话。
    try {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyserRef.current = analyser;
      src.connect(analyser);
      const voiceBuf = new Float32Array(analyser.fftSize);
      if (voicePollTimerRef.current) clearInterval(voicePollTimerRef.current);
      voicePollTimerRef.current = setInterval(() => {
        if (mutedRef.current) return;
        try {
          analyser.getFloatTimeDomainData(voiceBuf);
        } catch {
          return;
        }
        if (isAudibleSamples(voiceBuf)) touchActivity();
      }, 250);
    } catch {
      analyserRef.current = null;
    }
    const node = new AudioWorkletNode(ctx, "pcm-16k");
    node.port.onmessage = (e: MessageEvent) => {
      const data = (e.data as { data?: string } | null)?.data;
      if (!data || mutedRef.current) return;
      const sess = sessionRef.current;
      if (!sess) return;
      sess.sendRealtimeInput({ audio: { data, mimeType: "audio/pcm;rate=16000" } });
    };
    const silence = ctx.createGain();
    silence.gain.value = 0;
    src.connect(node);
    node.connect(silence);
    silence.connect(ctx.destination);
    workletRef.current = node;
    if (stateRef.current === "connected") setStatus("listening");
  }, [setStatus, touchActivity]);

  const flushReconnectContext = useCallback(() => {
    isReconnectRef.current = false;
    const text = buildReconnectContextMessage(optionsRef.current.getDraftSnapshot?.());
    if (text && sessionRef.current) {
      sessionRef.current.sendClientContent({
        turns: [{ role: "user", parts: [{ text }] }],
        turnComplete: false,
      });
    }
  }, []);

  const handleMessage = useCallback(
    (msg: LiveServerMessage) => {
      const handlers = optionsRef.current;
      if (msg.setupComplete) {
        openedRef.current = true;
        setStatus("connected");
        void startCapture().catch((err) =>
          handlers.onError?.(
            classifyMicAccessError(err, {
              isWeChat: typeof navigator !== "undefined" && /MicroMessenger/i.test(navigator.userAgent ?? ""),
            }),
          ),
        );
        if (isReconnectRef.current) flushReconnectContext();
        return;
      }

      const sc = msg.serverContent;
      if (sc?.interrupted) {
        queueRef.current?.interrupt();
        if (stateRef.current === "speaking") setStatus("listening");
      }
      const interim = sc?.interimInputTranscription?.text;
      if (interim) handlers.onInputTranscript?.(interim, false);
      const inText = sc?.inputTranscription?.text;
      if (inText) handlers.onInputTranscript?.(inText, true);
      const outText = sc?.outputTranscription?.text;
      if (outText) handlers.onOutputTranscript?.(outText);

      // 仅实质往来（AI 出声/出字）刷新 idle；空消息/纯设置消息不再续命。
      if (outText || (sc?.modelTurn?.parts ?? []).some((part) => part.inlineData?.data)) touchActivity();

      for (const part of sc?.modelTurn?.parts ?? []) {
        const data = part.inlineData?.data;
        if (data) {
          ensureQueue().enqueue(pcm16Base64ToFloat32(data));
          if (stateRef.current !== "speaking") setStatus("speaking");
        }
      }
      if (sc?.turnComplete) {
        handlers.onTurnComplete?.();
        if (stateRef.current === "speaking") setStatus("listening");
      }

      for (const fc of msg.toolCall?.functionCalls ?? []) {
        const delta = sanitizeLiveToolCall(fc.name, fc.args);
        if (delta?.kind === "patch") handlers.onPatch?.(delta.patch);
        else if (delta?.kind === "widgets") handlers.onWidgets?.(delta.widgets);
        else if (delta?.kind === "camera") handlers.onCameraSuggest?.(delta.suggestion);
        else if (delta?.kind === "negotiate") handlers.onNegotiate?.(delta.patch);
        const resp = buildLiveToolResponse(
          fc.id,
          fc.name ?? "",
          delta ? { ok: true } : { ok: false, error: "unsupported-or-invalid-call" },
        );
        try {
          sessionRef.current?.sendToolResponse({ functionResponses: [resp] });
        } catch {
          /* 会话已关则忽略 */
        }
      }

      if (msg.goAway && (optionsRef.current.autoReconnect ?? true)) {
        reconnectOnCloseRef.current = true;
      }
    },
    [ensureQueue, flushReconnectContext, setStatus, startCapture, touchActivity],
  );

  // 自引用重连走 ref 间接层（connectCore 的 onclose 回调在运行时经 ref 取当前核心，避免 TDZ/编译器 lint）。
  const connectRef = useRef<((reconnect: boolean) => Promise<void>) | null>(null);

  const connectCore = useCallback(async (reconnect: boolean) => {
    if (connectingRef.current) return;
    if (sessionRef.current && openedRef.current) return;
    if (
      reconnect &&
      sessionStartedAtRef.current != null &&
      isHardCapReached(sessionStartedAtRef.current, Date.now())
    ) {
      triggerHardCap();
      return;
    }
    connectingRef.current = true;
    manualCloseRef.current = false;
    isReconnectRef.current = reconnect;
    setStatus("connecting");
    try {
      const opts = optionsRef.current;
      const res = await fetch("/api/live/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: opts.mode ?? "demander",
          draftSnapshot: opts.getDraftSnapshot?.(),
          // 模块8 受控重连续接标志：服务端据此免扣每日配额（上限防滥用）
          reconnect,
        }),
      });
      const j = (await res.json().catch(() => ({}))) as {
        token?: string;
        model?: string;
        apiVersion?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok || !j.token || !j.model) {
        throw new Error(j.message || j.error || "实时会话令牌获取失败");
      }
      const ai = new GoogleGenAI({
        apiKey: j.token,
        httpOptions: { apiVersion: j.apiVersion ?? "v1alpha" },
      });
      const config: LiveConnectConfig = {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        tools: LIVE_TOOL_DECLARATIONS as unknown as LiveConnectConfig["tools"],
      };
      const session = await ai.live.connect({
        model: j.model,
        config,
        callbacks: {
          onopen: () => {
            // setupComplete 在 onmessage 中处理（采集启动与重连上下文须等配置就绪）
          },
          onmessage: handleMessage,
          onerror: (e) => {
            optionsRef.current.onError?.(e?.error?.message ?? "实时会话出错");
          },
          onclose: () => {
            openedRef.current = false;
            sessionRef.current = null;
            cleanupCapture();
            if (manualCloseRef.current) {
              resetSessionClock();
              setStatus("idle");
              return;
            }
            if (reconnectOnCloseRef.current && (optionsRef.current.autoReconnect ?? true)) {
              reconnectOnCloseRef.current = false;
              setStatus("connecting");
              void connectRef.current?.(true).catch(() => {
                setStatus("error");
              });
              return;
            }
            resetSessionClock();
            setStatus("closed");
          },
        },
      });
      sessionRef.current = session as unknown as LiveSessionLike;
      touchActivity();
      startSessionClock();
    } catch (err) {
      setStatus("error");
      optionsRef.current.onError?.(err instanceof Error ? err.message : "实时会话连接失败");
      throw err;
    } finally {
      connectingRef.current = false;
    }
  }, [cleanupCapture, handleMessage, resetSessionClock, setStatus, startSessionClock, touchActivity, triggerHardCap]);

  useEffect(() => {
    connectRef.current = connectCore;
  }, [connectCore]);

  const connect = useCallback(() => connectCore(false), [connectCore]);

  const disconnect = useCallback(() => {
    manualCloseRef.current = true;
    reconnectOnCloseRef.current = false;
    resetSessionClock();
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    try {
      sessionRef.current?.close();
    } catch {
      /* ignore */
    }
    sessionRef.current = null;
    openedRef.current = false;
    cleanupCapture();
    queueRef.current?.interrupt();
    setStatus("idle");
  }, [cleanupCapture, resetSessionClock, setStatus]);

  const interrupt = useCallback(() => {
    queueRef.current?.interrupt();
    if (stateRef.current === "speaking") setStatus("listening");
  }, [setStatus]);

  const setMuted = useCallback((m: boolean) => {
    mutedRef.current = m;
    setMutedState(m);
    streamRef.current?.getTracks().forEach((t) => {
      t.enabled = !m;
    });
  }, []);

  const sendImageFrame = useCallback((dataBase64: string, mimeType = "image/jpeg") => {
    const data = dataBase64.includes(",") ? dataBase64.slice(dataBase64.indexOf(",") + 1) : dataBase64;
    sessionRef.current?.sendRealtimeInput({ media: { data, mimeType } });
    touchActivity();
  }, [touchActivity]);

  const sendText = useCallback(
    (text: string) => {
      const t = text.trim();
      if (!t) return;
      sessionRef.current?.sendClientContent({
        turns: [{ role: "user", parts: [{ text: scrubPiiForModel(t) }] }],
        turnComplete: true,
      });
      touchActivity();
    },
    [touchActivity],
  );

  useEffect(() => {
    return () => {
      manualCloseRef.current = true;
      resetSessionClock();
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      try {
        sessionRef.current?.close();
      } catch {
        /* ignore */
      }
      sessionRef.current = null;
      cleanupCapture();
      queueRef.current?.interrupt();
    };
  }, [cleanupCapture, resetSessionClock]);

  return {
    state,
    muted,
    connect,
    disconnect,
    interrupt,
    setMuted,
    sendImageFrame,
    sendText,
  };
}
